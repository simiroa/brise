/**
 * 폰 노트 화면의 첨부 업로드 줄 — 파일 선택·녹음 결과를 한 줄(uploadChainRef)로 직렬 업로드하고, 진행/실패 항목
 * (pending)과 재시도를 쥔다.
 *
 * Attachment upload (owner brief: images/audio/files, independent of the editor entirely — must
 * work even on a read-only/unsupported-body note). ensureMaterialized() mirrors insertSection
 * (useMobileSectionOps): a fresh capture draft has no note id server-side yet, so the first attachment
 * (like the first AI insert) is what actually creates the row.
 *
 * 오디오가 올라가면 받아쓰기 쪽(useMobileVoiceTranscript)에 `onAudioUploaded` 로 넘긴다. 의존은 업로드 → 음성
 * 콜백 한 방향이다 — 음성 훅은 이 줄을 부르지 않으므로(녹음 결과는 onVoiceFinished 가 여기서 바로 올린다) 순환이 없다.
 */
import { useEffect, useRef, useState } from "react";
import type { Attachment } from "../lib/commands.gen";
import { t } from "../i18n/t";
import { emitNotice } from "../lib/invoke";
import { newUuid } from "./syncQueue";
import { useNotesStore } from "../stores/notes";
import { ATTACHMENT_MAX_BYTES, AttachmentTooLargeError, normalizeUploadFilename, uploadAttachment, type UploadMeta } from "./mobileApi";
import type { AttachKind } from "./MobileAttachSheet";
import type { PendingAttachment } from "./MobileAttachmentList";
import type { VoiceInfo } from "./mobileInputFlows";
import { rememberVoiceDuration } from "./voiceDurations";
import { isRecorderSheetOpen } from "./voiceHandOff";
import { useSettingsStore } from "../stores/settings";
import { reportFallback } from "../lib/diag";

/** Where one finished recording's upload stands — what the recorder sheet's result stage reads (voiceUploadOf). */
export type VoiceUpload =
  | { status: "uploading" }
  | { status: "error"; retry(): void }
  | { status: "done"; attachmentId: string };

export interface QueueAttachHandle {
  isActive: () => boolean;
  canFallbackToQueue: () => boolean;
  activateFromCurrentDraft: () => void;
  addAttachment: (
    file: File,
    kind: AttachKind,
    meta?: UploadMeta,
    attId?: string,
  ) => Promise<{ ok: true; attId: string; previewUrl?: string } | { ok: false; error: string }>;
  removeAttachment: (attId: string) => Promise<boolean>;
  initialAtts: PendingAttachment[];
  setAttCount: (count: number) => void;
}

/** Android WebView content:// URI 는 input 초기화나 비동기 대기(ensureMaterialized) 뒤 무효화될 수 있으므로 선택 직후 메모리 File 로 복제하고 확장자를 보정한다. */
async function snapshotFile(file: File, kind: AttachKind): Promise<File> {
  if (file.size > ATTACHMENT_MAX_BYTES || typeof file.arrayBuffer !== "function") return file;
  const name = normalizeUploadFilename(file, kind);
  const type = file.type || (kind === "photo" ? "image/jpeg" : kind === "audio" ? "audio/mp4" : "");
  try {
    const buf = await file.arrayBuffer();
    if (buf.byteLength > ATTACHMENT_MAX_BYTES) return file;
    return new File([buf], name, { type, lastModified: file.lastModified });
  } catch {
    return file; // silent-ok: 바이트 복제 불가(모크·제한 환경) 시 원본 File 로 계속 시도
  }
}

export function useMobileAttachUpload({
  onAudioUploaded,
  onImageUploaded,
  queueDraft,
}: {
  /** 활성 노트에 오디오 첨부가 올라간 직후(useMobileVoiceTranscript::onAudioUploaded). */
  onAudioUploaded: (attachment: Attachment, noteId: string, voice?: VoiceInfo) => void;
  /** 활성 노트에 이미지 첨부가 올라간 직후(본문 에디터에 이미지 노드 삽입). */
  onImageUploaded?: (attachment: Attachment, noteId: string) => void;
  /** 셸 대기열 초안 모드 핸들(오프라인 새 노트·초안 재개 시 첨부를 addDraftAtt 로 직행). */
  queueDraft?: QueueAttachHandle;
}) {
  // Files still filed elsewhere (e.g. camera capture, or the picker takes a while) — attachments
  // are independent of the editor/body entirely, so this never gates on readOnly/isCapture.
  const [pendingFiles, setPendingFiles] = useState<Map<string, File>>(new Map());
  const pendingFilesRef = useRef(pendingFiles);
  pendingFilesRef.current = pendingFiles;
  const [pending, setPending] = useState<PendingAttachment[]>([]);
  const pendingRef = useRef<PendingAttachment[]>([]);
  pendingRef.current = pending;
  const queueRef = useRef(queueDraft);
  queueRef.current = queueDraft;
  const onAudioRef = useRef(onAudioUploaded);
  onAudioRef.current = onAudioUploaded;
  const onImageRef = useRef(onImageUploaded);
  onImageRef.current = onImageUploaded;

  const seenInitialRef = useRef(new Set<string>());
  useEffect(() => {
    const init = queueDraft?.initialAtts;
    if (!init?.length) return;
    const fresh = init.filter((a) => !seenInitialRef.current.has(a.key));
    if (!fresh.length) return;
    for (const a of fresh) seenInitialRef.current.add(a.key);
    setPending((p) => {
      const existing = new Set(p.map((x) => x.key));
      return [...p, ...fresh.filter((a) => !existing.has(a.key))];
    });
  }, [queueDraft?.initialAtts]);

  useEffect(() => {
    queueRef.current?.setAttCount(pending.length);
  }, [pending.length]);

  // S2: 업로드 메타(촬영/녹음 시각·좌표)는 key 로 따로 보관한다 — 재시도가 같은 메타로 다시 올린다.
  // 업로드는 전부 uploadChainRef 한 줄로 직렬화한다(녹음기 자동 분할이 선택 업로드와 겹쳐도 순차).
  const uploadMetaRef = useRef(new Map<string, UploadMeta & { voice?: VoiceInfo; confirmSession?: () => Promise<void> }>());
  const uploadChainRef = useRef<Promise<void>>(Promise.resolve());

  // 큐 항목은 enqueue 시점의 노트 id 를 들고 간다 — 줄이 길어 업로드가 노트를 옮긴 뒤에 돌아도
  // (녹음기 자동 분할·재시도) 엉뚱한 노트에 붙지 않는다. 초안이면 그 시점에 ensureMaterialized 가 만든다.
  const uploadNoteRef = useRef(new Map<string, Promise<string | null>>());

  // 녹음 시트의 결과 단계가 "이 녹음" 을 따라가는 손잡이 — 녹음기가 넘긴 File → 업로드 key → 올라간 첨부 id.
  // 상태가 아니라 ref 다: 쓰는 순간마다 setPending 이 같이 일어나 화면이 다시 그려진다(아래 순서 주석).
  const voiceKeyByFileRef = useRef(new WeakMap<File, string>());
  const voiceUploadedRef = useRef(new Map<string, string>());

  /** 업로드 줄에 세운다 — 줄에는 거부를 흡수한 promise 만 남기고(한 번의 실패가 뒤를 막지 않게), 호출자에게는 원래 결과를 준다. */
  const enqueue = <T,>(job: () => Promise<T>): Promise<T> => {
    const done = uploadChainRef.current.then(job);
    uploadChainRef.current = done.then(
      () => {},
      (e) => reportFallback("mobile-attach", "upload_chain_failed", e instanceof Error ? e.message.slice(0, 60) : "error"),
    );
    return done;
  };

  /** 셸 대기열 초안에 첨부 바이트를 청크 저장한다(오프라인·폴백 공용). */
  const storeInQueue = async (origKey: string, file: File, kind: AttachKind): Promise<boolean> => {
    const q = queueRef.current;
    if (!q) return false;
    const m = uploadMetaRef.current.get(origKey);
    const res = await q.addAttachment(
      file,
      kind,
      m ? { recordedAt: m.recordedAt, lat: m.lat, lng: m.lng } : undefined,
      origKey,
    );
    if (!res.ok) {
      reportFallback("mobile-attach", "queue_attach_failed", res.error);
      setPending((p) => p.map((u) => (u.key === origKey ? { ...u, status: "error" } : u)));
      const sheetShowsIt = !!m?.voice && isRecorderSheetOpen() && useSettingsStore.getState().voiceTranscribeMode !== "off";
      if (!sheetShowsIt && res.error !== "too_large") emitNotice(t("mobile.attach_failed"));
      return false;
    }
    uploadNoteRef.current.delete(origKey);
    if (m?.voice) voiceUploadedRef.current.set(origKey, res.attId);
    setPending((p) =>
      p.map((u) =>
        u.key === origKey
          ? { ...u, key: res.attId, status: "queued" as const, previewUrl: res.previewUrl, sizeBytes: file.size }
          : u,
      ),
    );
    setPendingFiles((pm) => {
      const next = new Map(pm);
      next.delete(origKey);
      return next;
    });
    uploadMetaRef.current.delete(origKey);
    if (m?.confirmSession) {
      try {
        await m.confirmSession();
      } catch (e) {
        reportFallback("voice", "session_confirm_failed", e instanceof Error ? e.message : "confirm failed");
      }
    }
    return true;
  };

  /** @returns true when the file was uploaded (the recorder drops its crash copy on that). */
  const runUpload = async (key: string, file: File, isRetry = false): Promise<boolean> => {
    setPending((p) => p.map((u) => (u.key === key ? { ...u, status: "uploading" } : u)));
    const itemKind: AttachKind =
      pendingRef.current.find((u) => u.key === key)?.kind ??
      (file.type.startsWith("image/") ? "photo" : file.type.startsWith("audio/") ? "audio" : "file");
    if (queueRef.current?.isActive()) {
      return storeInQueue(key, file, itemKind);
    }
    try {
      let id = await uploadNoteRef.current.get(key);
      if (!id && isRetry) {
        // 재시도 시 이전 시도의 초안 확정이 실패했거나 없었다면 다시 한 번 시도한다.
        const p = (async () => {
          try {
            return await useNotesStore.getState().ensureMaterialized();
          } catch {
            return null;
          }
        })();
        uploadNoteRef.current.set(key, p);
        id = await p;
      }
      if (!id) {
        if (queueRef.current?.canFallbackToQueue()) {
          queueRef.current.activateFromCurrentDraft();
          return storeInQueue(key, file, itemKind);
        }
        throw new Error("no active note");
      }
      const m = uploadMetaRef.current.get(key);
      const attachment = await uploadAttachment(
        id,
        file,
        m ? { recordedAt: m.recordedAt, lat: m.lat, lng: m.lng } : undefined,
        key,
      );
      // 녹음의 진짜 길이(조각난 MP4 는 <audio> 가 0:05 로 잘못 읽는다)를 첨부 id 로 적는다. 목록을 다시 그리는 스토어
      // 패치보다 먼저여야 첫 렌더부터 맞는 길이가 나온다. 활성 노트가 바뀌었어도 적는다(나중에 그 노트를 열 때 쓴다).
      if (attachment.kind === "audio" && m?.voice?.durationMs != null) rememberVoiceDuration(attachment.id, m.voice.durationMs);
      // 활성 노트가 그새 바뀌었으면 화면 상태(낙관 반영·전사·본문 삽입)는 건드리지 않는다 — 업로드만 그 노트에 됐다.
      const n = useNotesStore.getState().activeNote;
      const stillActive = !!n && n.note.id === id;
      if (n && stillActive) {
        useNotesStore.setState({ activeNote: { ...n, attachments: [...n.attachments, attachment] } });
      }
      uploadNoteRef.current.delete(key);
      // pending 에서 빠지기 전에 적는다 — 그 렌더가 "올리는 중" 도 "올라감" 도 못 보는 틈이 없게.
      if (m?.voice) voiceUploadedRef.current.set(key, attachment.id);
      setPending((p) => p.filter((u) => u.key !== key));
      setPendingFiles((pm) => {
        const next = new Map(pm);
        next.delete(key);
        return next;
      });
      uploadMetaRef.current.delete(key);
      // 첫 시도가 실패했다면 handOff 는 이미 보호본을 남기고 끝났다 — 재시도가 성공한 지금 지운다(복구 목록 이중 업로드 방지).
      if (m?.confirmSession) {
        try { await m.confirmSession(); } catch (e) {
          reportFallback("voice", "session_confirm_failed", e instanceof Error ? e.message : "confirm failed");
        }
      }
      if (attachment.kind === "audio" && stillActive) onAudioRef.current(attachment, id, m?.voice);
      if (attachment.kind === "image" && stillActive && attachment.rel_path) onImageRef.current?.(attachment, id);
      return true;
    } catch (e) {
      reportFallback(
        "mobile-attach",
        e instanceof AttachmentTooLargeError ? "too_large" : "upload_failed",
        e instanceof Error ? e.message.slice(0, 100) : String(e),
      );
      setPending((p) => p.map((u) => (u.key === key ? { ...u, status: "error" } : u)));
      // 녹음 시트가 열려 있고 받아쓰기가 켜져 있으면 시트의 결과 단계가 이미 실패를 말한다 — 토스트는 이중이다(X-8).
      const m = uploadMetaRef.current.get(key);
      const sheetShowsIt = !!m?.voice && isRecorderSheetOpen() && useSettingsStore.getState().voiceTranscribeMode !== "off";
      if (!sheetShowsIt) emitNotice(e instanceof AttachmentTooLargeError ? t("mobile.attach_too_large") : t("mobile.attach_failed"));
      return false;
    }
  };

  // Sequential (not concurrent) upload for a multi-pick — a phone's uplink is the bottleneck, not
  // the server, so racing several 25MB-capped uploads at once just contends with itself.
  const enqueueUploads = (
    picked: { file: File; kind: AttachKind; meta?: UploadMeta & { voice?: VoiceInfo; confirmSession?: () => Promise<void> } }[],
    onKey?: (key: string) => void,
  ): Promise<boolean[]> => {
    // 큐 모드가 이미 켜져 있으면 ensureMaterialized 를 부르지 않는다(오프라인 토스트 방지).
    const noteIdP = queueRef.current?.isActive()
      ? Promise.resolve(null)
      : (async () => {
          try {
            return await useNotesStore.getState().ensureMaterialized();
          } catch {
            return null; // silent-ok: call() 이 토스트 + 진단 로그
          }
        })();
    const items = picked.map(({ file, kind, meta }) => {
      const key = newUuid();
      const name = normalizeUploadFilename(file, kind);
      const snapP = snapshotFile(file, kind);
      uploadNoteRef.current.set(key, noteIdP);
      if (meta) uploadMetaRef.current.set(key, meta);
      onKey?.(key);
      return { key, name, kind, status: "uploading" as const, file, snapP };
    });
    setPending((p) => [...p, ...items.map(({ file: _f, snapP: _s, ...rest }) => rest)]);
    setPendingFiles((m) => {
      const next = new Map(m);
      for (const it of items) next.set(it.key, it.file);
      return next;
    });
    return enqueue(async () => {
      const oks: boolean[] = [];
      for (const it of items) {
        const readyFile = await it.snapP;
        if (readyFile !== it.file && pendingFilesRef.current.has(it.key)) {
          pendingFilesRef.current.set(it.key, readyFile);
          setPendingFiles((m) => {
            if (!m.has(it.key)) return m;
            const next = new Map(m);
            next.set(it.key, readyFile);
            return next;
          });
        }
        oks.push(await runUpload(it.key, readyFile));
      }
      return oks;
    });
  };

  const onFilesPicked = (kind: AttachKind, fileList: FileList) => {
    void enqueueUploads(Array.from(fileList).map((file) => ({ file, kind })));
  };

  const retryUpload = (key: string) => {
    void enqueue(async () => {
      if (pendingRef.current.find((u) => u.key === key)?.status !== "error") return;
      const file = pendingFilesRef.current.get(key);
      if (file) await runUpload(key, file, true);
    });
  };

  // 삭제 결과가 불확실하면 첨부를 그대로 보여 주고, 재시도 전까지 자동 전송을 막는다.
  const unconfirmedDeletes = useRef(new Set<string>());
  const removePending = (key: string) => enqueue(async () => {
    if (queueRef.current?.isActive()) {
      unconfirmedDeletes.current.add(key);
      if (!(await queueRef.current.removeAttachment(key))) {
        emitNotice(t("mobile.queue_remove_failed"));
        return;
      }
      unconfirmedDeletes.current.delete(key);
    }
    setPending((p) => p.filter((u) => u.key !== key));
    setPendingFiles((pm) => {
      const next = new Map(pm);
      next.delete(key);
      return next;
    });
    uploadMetaRef.current.delete(key);
    uploadNoteRef.current.delete(key);
  });

  /** error 로 남은 첨부를 대기열에 담는다. 하나라도 못 담으면 false. */
  const flushFailedToQueue = (): Promise<boolean> =>
    enqueue(async () => {
      if (!queueRef.current?.isActive()) return true;
      if (unconfirmedDeletes.current.size) {
        emitNotice(t("mobile.queue_remove_failed"));
        return false;
      }
      let all = true;
      const errored = pendingRef.current.filter((u) => u.status === "error");
      for (const it of errored) {
        const file = pendingFilesRef.current.get(it.key);
        if (file && !(await storeInQueue(it.key, file, it.kind))) all = false;
      }
      return all;
    });

  // true = 업로드까지 끝났다 → 녹음기가 IndexedDB 보호본을 지운다. 실패하면 false 라 보호본이 남아
  // 다음 시트 열림에 복구 안내로 이어진다.
  const onVoiceFinished = async (r: { file: File; recordedAt: string; durationMs: number; lat?: number; lng?: number; confirmSession?: () => Promise<void> }) => {
    const done = enqueueUploads([
        {
          file: r.file,
          kind: "audio",
          meta: {
            recordedAt: r.recordedAt,
            lat: r.lat,
            lng: r.lng,
            voice: { recordedAt: r.recordedAt, durationMs: r.durationMs },
            confirmSession: r.confirmSession,
          },
        },
      ],
      (key) => voiceKeyByFileRef.current.set(r.file, key),
    );
    return (await done)[0] === true;
  };

  /** 녹음기가 넘긴 그 File 의 업로드가 어디까지 왔나 — 모르는 File(녹음 시트 밖) 이면 null. */
  const voiceUploadOf = (file: File): VoiceUpload | null => {
    const key = voiceKeyByFileRef.current.get(file);
    if (!key) return null;
    const attachmentId = voiceUploadedRef.current.get(key);
    if (attachmentId) return { status: "done", attachmentId };
    const p = pending.find((u) => u.key === key);
    if (!p) return null;
    return p.status === "error" ? { status: "error", retry: () => retryUpload(key) } : { status: "uploading" };
  };

  const queuedCount = pending.filter((u) => u.status === "queued").length;

  return {
    pending,
    pendingRef,
    queuedCount,
    retryUpload,
    removePending,
    flushFailedToQueue,
    onFilesPicked,
    onVoiceFinished,
    voiceUploadOf,
  };
}
