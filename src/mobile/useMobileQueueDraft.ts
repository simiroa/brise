/**
 * MobileNote 의 셸 대기열 초안 모드(P0: 오프라인 새 노트·첨부·초안 복구·공유 가져오기 통합).
 *
 * - 온라인 새 노트는 기존 서버 저장 경로를 그대로 탄다(첫 저장 실패 시 셸 브리지가 있으면 자동으로 이 모드로 전환).
 * - 오프라인 새 노트 / 재개한 초안(resume) / 공유 가져오기(seed)는 여기서 putDraft → editDraftNote → addDraftAtt → sealDraft 로 처리한다.
 * - 이 훅은 지연 로드되는 MobileNote 청크 안에서만 쓰인다(boot_mobile_js 증가 0).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { NoteDetail, Section } from "../lib/commands.gen";
import type { SectionKind } from "../lib/sectionKind";
import { emitNotice } from "../lib/invoke";
import { reportFallback } from "../lib/diag";
import { mdSerializeEditor } from "../lib/mdSerialize";
import { storedTitleOrEmpty, UNTITLED_NOTE_SENTINEL } from "../lib/noteTitle";
import { t } from "../i18n/t";
import { useNotesStore } from "../stores/notes";
import { useSettingsStore } from "../stores/settings";
import { useWorkspacesStore } from "../stores/workspaces";
import { getLocMode } from "./mobilePrefs";
import { isLocationDenied, resolveCurrentLocation } from "./useCurrentLocationApply";
import type { ImportPlan } from "./mobileImport";
import { canonicalImportBody } from "./mobileImportBody";
import { ackImport, fetchImportFile } from "./mobileImportBridge";
import type { AttachKind } from "./MobileAttachSheet";
import type { PendingAttachment } from "./MobileAttachmentList";
import type { MobileBodyEditor } from "./useMobileBodyEditor";
import { ATTACHMENT_MAX_BYTES, normalizeUploadFilename, type UploadMeta } from "./mobileApi";
import {
  addDraftAtt,
  dropDraftAtt,
  editDraftNote,
  hasQueueBridge,
  newUuid,
  putDraft,
  queueRemove,
  sealDraft,
  type QueueAttMeta,
  type QueueItemV1,
} from "./syncQueue";
import { buildNote, isEmptyDraft, newDraftItem, newSection, sectionsFromNote, type WSection } from "./writeDraft";

const SAVE_DEBOUNCE_MS = 700;
export type QueueSaveState = "idle" | "saving" | "saved" | "failed";

function sectionsBodyEmpty(secs: { body_md: string }[]): boolean {
  return secs.every((s) => s.body_md.replace(/<[^>]*>/g, "").trim().length === 0);
}

function attachKindFromMime(mime: string): AttachKind {
  if (mime.startsWith("image/")) return "photo";
  if (mime.startsWith("audio/")) return "audio";
  return "file";
}

function isDefaultSoleTextName(sec: Section, soleText: boolean, initialDraftSecName: string | null): boolean {
  if (!soleText) return false;
  const trimmed = sec.name.trim();
  if (!trimmed) return true;
  if (sec.id === "draft_sec" && initialDraftSecName !== null && trimmed === initialDraftSecName) return true;
  const defName = useSettingsStore.getState().newNoteSectionName?.trim() || t("note.default_section_name");
  return trimmed === defName || trimmed === t("mobile.write_tab_body") || trimmed === t("note.default_section_name");
}

function normalizeQueuedKind(kind: unknown): SectionKind {
  if (kind === "diagram" || kind === "sheet" || kind === "text") return kind;
  if (kind === "page" || kind === "slide" || kind === "document") return "page";
  return "text";
}

function defaultQueuedSectionName(kind: SectionKind): string {
  if (kind === "diagram") return t("mobile.write_kind_diagram");
  if (kind === "sheet") return t("mobile.write_kind_sheet");
  if (kind === "page" || kind === "slide") return t("editor.new_section_page");
  return t("mobile.write_kind_text");
}

function hydrateNoteFromQueue(item: QueueItemV1): { detail: NoteDetail; atts: PendingAttachment[] } {
  const wSections = sectionsFromNote(item.note);
  const soleText = wSections.length === 1 && normalizeQueuedKind(wSections[0].kind) === "text";
  const defTextName = useSettingsStore.getState().newNoteSectionName?.trim() || t("note.default_section_name");
  const sections: Section[] = wSections.map((s, i) => {
    const kind = normalizeQueuedKind(s.kind);
    return {
      id: `qsec-${item.id}-${i}`,
      name: s.title.trim() || (soleText ? defTextName : defaultQueuedSectionName(kind)),
      body_md: s.body,
      position: i,
      kind,
    };
  });
  const now = new Date();
  const detail: NoteDetail = {
    note: {
      id: "__draft__",
      folder_id: item.note.folderId ?? useNotesStore.getState().inboxId ?? "",
      title: item.note.title?.trim() ? item.note.title : UNTITLED_NOTE_SENTINEL,
      year: item.note.year ?? now.getFullYear(),
      month: item.note.month ?? null,
      day: item.note.day ?? null,
      is_favorite: false,
      content_locked: false,
      exported_at: null,
      has_image: item.atts.some((a) => a.mime.startsWith("image/")),
      tag_names: [],
      region: item.note.region?.name ?? null,
      lat: item.note.region?.lat ?? null,
      lng: item.note.region?.lng ?? null,
      icon: null,
      status: null,
      created_at: item.createdAt,
      updated_at: item.createdAt,
    },
    sections,
    sources: [],
    attachments: [],
  };
  const atts: PendingAttachment[] = item.atts.map((a) => ({
    key: a.id,
    name: a.name,
    kind: attachKindFromMime(a.mime),
    status: "queued",
    sizeBytes: a.size,
  }));
  return { detail, atts };
}

export interface UseMobileQueueDraftOpts {
  ed: MobileBodyEditor;
  capture: boolean;
  offline: boolean;
  resume?: QueueItemV1 | null;
  seed?: ImportPlan | null;
}

export function useMobileQueueDraft({ ed, capture, offline, resume = null, seed = null }: UseMobileQueueDraftOpts) {
  const { editor, sectionRef, readOnlyRef } = ed;
  const shouldStartActive = Boolean(resume || (seed && hasQueueBridge()) || (capture && offline && hasQueueBridge()));
  const [active, setActive] = useState(shouldStartActive);
  const activeRef = useRef(shouldStartActive);
  activeRef.current = active;

  const draftIdRef = useRef(resume?.id ?? newUuid());
  const createdAtRef = useRef(resume ? new Date(resume.createdAt) : new Date());
  const existsRef = useRef(!!resume);
  const chainRef = useRef<Promise<unknown>>(Promise.resolve());
  const mountedRef = useRef(true);
  const leavingRef = useRef(false);
  const promotedRef = useRef(false); // 저장 실패로 승격한 초안 — 나갈 때 "대기열에 넣었다"고 알린다
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [saveState, setSaveState] = useState<QueueSaveState>(resume ? "saved" : "idle");
  const [initialAtts, setInitialAtts] = useState<PendingAttachment[]>([]);
  const attCountRef = useRef(resume?.atts.length ?? 0);
  const objectUrlsRef = useRef(new Map<string, string>());
  const offlineRef = useRef(offline);
  offlineRef.current = offline;
  const initialDraftSecNameRef = useRef<string | null>(
    (() => {
      const first = useNotesStore.getState().activeNote?.sections[0];
      return first?.id === "draft_sec" ? first.name.trim() : null;
    })(),
  );

  // 취소/언마운트 시 ObjectURL 메모리 해제
  useEffect(() => {
    mountedRef.current = true;
    const urls = objectUrlsRef.current;
    return () => {
      mountedRef.current = false;
      for (const u of urls.values()) {
        if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(u);
      }
      urls.clear();
    };
  }, []);

  const enqueueChain = useCallback(<T,>(fn: () => Promise<T>): Promise<T> => {
    const next = chainRef.current.then(fn);
    // silent-ok: 직렬 체인 포이즈닝 방지 — 개별 오류는 반환된 next를 await 하는 호출자가 처리한다
    chainRef.current = next.catch(() => {});
    return next;
  }, []);

  // 재연결 없이 온라인 초안 진입 후 오프라인으로 전환됐거나 첫 저장이 실패하면 자동으로 큐 모드로 승격한다.
  useEffect(() => {
    if (!activeRef.current && capture && offline && hasQueueBridge() && useNotesStore.getState().activeDraft) {
      activeRef.current = true;
      setActive(true);
    }
  }, [capture, offline]);

  /** 현재 스토어 + 살아 있는 에디터 본문을 QueueItemV1["note"] 로 직렬화. */
  const buildCurrentNote = useCallback((): {
    title: string;
    sections: WSection[];
    note: QueueItemV1["note"];
  } => {
    const detail = useNotesStore.getState().activeNote;
    const rawSections = detail?.sections ?? [];
    const curSec = sectionRef.current;
    const liveBody =
      curSec?.kind === "text" && !readOnlyRef.current && editor && !editor.isDestroyed ? mdSerializeEditor(editor) : null;

    const soleText = rawSections.length === 1 && rawSections[0].kind === "text";
    const wSections: WSection[] = rawSections.length
      ? rawSections.map((s) => {
          const body = liveBody !== null && curSec?.id === s.id ? liveBody : s.body_md;
          const kind: SectionKind = normalizeQueuedKind(s.kind);
          const title = isDefaultSoleTextName(s, soleText, initialDraftSecNameRef.current) ? "" : s.name;
          return newSection(kind, body, title);
        })
      : [newSection("text", liveBody ?? "")];

    const title = detail ? storedTitleOrEmpty(detail.note.title) : "";
    const workspaceId = useWorkspacesStore.getState().activeId;
    const region =
      detail?.note.region && detail.note.lat != null && detail.note.lng != null
        ? { name: detail.note.region, lat: detail.note.lat, lng: detail.note.lng }
        : null;
    const date = detail?.note.year ? { year: detail.note.year, month: detail.note.month, day: detail.note.day } : null;
    const note = buildNote({
      workspaceId,
      folderId: detail?.note.folder_id || undefined,
      title,
      sections: wSections,
      createdAt: createdAtRef.current,
      date,
      region,
    });
    return { title, sections: wSections, note };
  }, [editor, readOnlyRef, sectionRef]);

  /** 지금 에디터의 live 본문을 스토어 `activeNote.sections` 에 동기화(섹션 전환·로컬 메타 패치 전에 호출). */
  const syncLiveEditorToStore = useCallback(() => {
    const cur = sectionRef.current;
    if (!cur || cur.kind !== "text" || readOnlyRef.current || !editor || editor.isDestroyed) return;
    const body = mdSerializeEditor(editor);
    cur.body = body;
    const st = useNotesStore.getState();
    const n = st.activeNote;
    if (!n) return;
    const nextSections = n.sections.map((s) => (s.id === cur.id ? { ...s, body_md: body } : s));
    useNotesStore.setState({ activeNote: { ...n, sections: nextSections }, activeBodyEmpty: sectionsBodyEmpty(nextSections) });
  }, [editor, readOnlyRef, sectionRef]);

  const persist = useCallback(
    (force = false): Promise<boolean> => {
      const run = async (): Promise<boolean> => {
        try {
          const { title, sections, note } = buildCurrentNote();
          const empty = isEmptyDraft(title, sections, attCountRef.current);
          if (empty && !existsRef.current && !force) return true;
          setSaveState("saving");
          const r = existsRef.current
            ? await editDraftNote(draftIdRef.current, note)
            : await putDraft(newDraftItem(draftIdRef.current, note, createdAtRef.current));
          if (r.ok) {
            existsRef.current = true;
            setSaveState("saved");
          } else {
            setSaveState("failed");
          }
          return r.ok;
        } catch (e) {
          reportFallback("mobile-queue-draft", "persist_threw", e instanceof Error ? e.message.slice(0, 60) : "error");
          setSaveState("failed");
          return false;
        }
      };
      return enqueueChain(run);
    },
    [buildCurrentNote, enqueueChain],
  );

  const scheduleSave = useCallback(() => {
    if (!activeRef.current) return;
    if (timerRef.current) clearTimeout(timerRef.current);
    setSaveState("saving");
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      void persist().then((ok) => {
        if (!ok && hasQueueBridge()) reportFallback("mobile-queue-draft", "draft_save_failed", "");
      });
    }, SAVE_DEBOUNCE_MS);
  }, [persist]);

  // 디바운스를 기다리던 저장은 화면이 사라질 때 한 번 내보낸다. leaveAndSeal 은 타이머를 먼저 지우므로 겹치지 않고,
  // 초안을 버렸거나 다른 노트가 올라와 있으면 보내지 않는다(그 내용이 이 초안 id 에 적히면 안 된다).
  useEffect(
    () => () => {
      if (!timerRef.current) return;
      clearTimeout(timerRef.current);
      timerRef.current = null;
      const st = useNotesStore.getState();
      if (st.activeDraft && st.activeNote?.note.id === "__draft__") void persist(); // persist 는 reject 하지 않는다
    },
    [persist],
  );

  const addAttachment = useCallback(
    async (
      file: File,
      kind: AttachKind,
      meta?: UploadMeta,
      attId = newUuid(),
    ): Promise<{ ok: true; attId: string; previewUrl?: string } | { ok: false; error: string }> => {
      if (file.size > ATTACHMENT_MAX_BYTES) {
        emitNotice(t("mobile.attach_too_large"));
        return { ok: false, error: "too_large" };
      }
      if (!hasQueueBridge()) {
        emitNotice(t("mobile.write_att_needs_shell"));
        return { ok: false, error: "no_shell" };
      }
      const ok = await persist(true);
      if (!ok) return { ok: false, error: "persist_failed" };
      const mime = file.type || (kind === "photo" ? "image/jpeg" : "application/octet-stream");
      const att: QueueAttMeta = {
        id: attId,
        name: normalizeUploadFilename(file, kind),
        mime,
        size: file.size,
        ...(meta?.recordedAt
          ? { recordedAt: meta.recordedAt }
          : file.lastModified
            ? { recordedAt: new Date(file.lastModified).toISOString() }
            : {}),
        ...(meta?.lat != null && meta?.lng != null ? { lat: meta.lat, lng: meta.lng } : {}),
      };
      const r = await enqueueChain(async () => {
        try {
          return await addDraftAtt(draftIdRef.current, att, file);
        } catch (e) {
          return { ok: false as const, error: e instanceof Error ? e.message : "error" };
        }
      });
      if (!r.ok) {
        reportFallback("mobile-queue-draft", "att_add_failed", r.error);
        return { ok: false, error: r.error };
      }
      attCountRef.current += 1;
      const previewUrl =
        mountedRef.current &&
        file.type.startsWith("image/") &&
        typeof URL !== "undefined" &&
        typeof URL.createObjectURL === "function"
          ? URL.createObjectURL(file)
          : undefined;
      if (previewUrl) objectUrlsRef.current.set(attId, previewUrl);
      return { ok: true, attId, previewUrl };
    },
    [enqueueChain, persist],
  );

  const removeAttachment = useCallback(
    async (attId: string) => {
      const r = await enqueueChain(async () => {
        try {
          return await dropDraftAtt(draftIdRef.current, attId);
        } catch (e) {
          reportFallback("mobile-queue-draft", "att_drop_failed", e instanceof Error ? e.message.slice(0, 60) : "error");
          return { ok: false as const };
        }
      });
      if (!r?.ok) return false;
      const preview = objectUrlsRef.current.get(attId);
      if (preview) {
        if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(preview);
        objectUrlsRef.current.delete(attId);
      }
      attCountRef.current = Math.max(0, attCountRef.current - 1);
      return true;
    },
    [enqueueChain],
  );

  // 1) 재개(resume) 초안 복원
  const resumedIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!resume || !editor || editor.isDestroyed || resumedIdRef.current === resume.id) return;
    resumedIdRef.current = resume.id;
    activeRef.current = true;
    setActive(true);
    draftIdRef.current = resume.id;
    createdAtRef.current = new Date(resume.createdAt);
    existsRef.current = true;
    attCountRef.current = resume.atts.length;
    const { detail, atts } = hydrateNoteFromQueue(resume);
    setInitialAtts(atts);
    setSaveState("saved");
    useNotesStore.setState({
      activeNote: detail,
      activeDraft: true,
      activeBodyEmpty: sectionsBodyEmpty(detail.sections),
      savedState: "saved",
    });
    if (detail.sections[0]) ed.showSection(detail.sections[0]);
  }, [resume, editor, ed]);

  // 2) 외부 앱에서 공유 가져오기(seed) 시드 적용
  const seededIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!seed || !editor || editor.isDestroyed || seededIdRef.current === seed.importId) return;
    const st = useNotesStore.getState();
    const curDetail = st.activeNote;
    if (!curDetail) return;
    seededIdRef.current = seed.importId;
    const body = seed.text ? (seed.markdown ? seed.text : canonicalImportBody(seed.text).bodyMd) : "";
    const first = curDetail.sections[0];
    const patchedSections: Section[] = first
      ? curDetail.sections.map((s, idx) =>
          idx === 0 ? { ...s, id: hasQueueBridge() ? `qsec-seed-0` : s.id, body_md: body } : s,
        )
      : [
          {
            id: hasQueueBridge() ? "qsec-seed-0" : "draft_sec",
            name: useSettingsStore.getState().newNoteSectionName?.trim() || t("note.default_section_name"),
            body_md: body,
            position: 0,
            kind: "text",
          },
        ];
    const nextDetail: NoteDetail = {
      ...curDetail,
      note: {
        ...curDetail.note,
        title: seed.title?.trim() ? seed.title : curDetail.note.title,
      },
      sections: patchedSections,
    };
    useNotesStore.setState({
      activeNote: nextDetail,
      activeDraft: true,
      activeBodyEmpty: sectionsBodyEmpty(patchedSections),
      savedState: "saved",
    });
    if (patchedSections[0]) ed.showSection(patchedSections[0]);

    if (!hasQueueBridge()) {
      void ackImport(seed.importId);
      return;
    }

    activeRef.current = true;
    setActive(true);
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    void (async () => {
      const saved = await persist(true);
      if (!saved || !mountedRef.current) {
        if (!saved) reportFallback("mobile-queue-draft", "import_persist_failed", "");
        return; // 실패 또는 화면 이탈 — ack 하지 않아 다음 진입 시 재시도 가능
      }
      let failed = seed.skipped;
      const added: PendingAttachment[] = [];
      for (const fMeta of seed.files) {
        if (!mountedRef.current) return;
        try {
          const file = await fetchImportFile(fMeta);
          if (!mountedRef.current) return;
          const kind = attachKindFromMime(file.type || fMeta.mime);
          const res = await addAttachment(file, kind);
          if (!mountedRef.current) {
            if (res.ok && res.previewUrl && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
              URL.revokeObjectURL(res.previewUrl);
            }
            return;
          }
          if (res.ok) {
            added.push({
              key: res.attId,
              name: file.name,
              kind,
              status: "queued",
              previewUrl: res.previewUrl,
              sizeBytes: file.size,
            });
          } else {
            failed++;
          }
        } catch {
          failed++;
        }
      }
      if (!mountedRef.current) return;
      if (added.length) setInitialAtts((prev) => [...prev, ...added]);
      if (failed > 0) emitNotice(t("mobileImport.filled_skipped", { count: failed }));
      await ackImport(seed.importId);
    })();
  }, [seed, editor, ed, persist, addAttachment]);

  // 3) 적을 때의 위치(auto) — 오프라인 초안에서 위치가 비어 있으면 1회 채운다.
  const locTriedRef = useRef(false);
  useEffect(() => {
    if (!active || !capture || resume?.note.region || locTriedRef.current) return;
    if (getLocMode() !== "auto" || isLocationDenied()) return;
    locTriedRef.current = true;
    let dead = false;
    void (async () => {
      try {
        const loc = await resolveCurrentLocation(useSettingsStore.getState().uiLang);
        if (dead) return;
        const st = useNotesStore.getState();
        if (!st.activeNote || !st.activeDraft) return;
        useNotesStore.setState({
          activeNote: {
            ...st.activeNote,
            note: { ...st.activeNote.note, region: loc.region, lat: loc.lat, lng: loc.lng },
          },
        });
        if (existsRef.current) scheduleSave();
      } catch {
        // silent-ok: resolveCurrentLocation 이 진단을 남겼다
      }
    })();
    return () => {
      dead = true;
    };
  }, [active, capture, resume, scheduleSave]);

  const canFallbackToQueue = useCallback(() => {
    return hasQueueBridge() && useNotesStore.getState().activeDraft;
  }, []);

  const activateFromCurrentDraft = useCallback(() => {
    if (activeRef.current) return;
    activeRef.current = true;
    promotedRef.current = true;
    setActive(true);
    useNotesStore.getState().setSavedState("saved");
  }, []);

  const leaveAndSeal = useCallback(
    async (livePendingAttCount: number): Promise<"not_queue" | "closed" | "blocked"> => {
      if (!activeRef.current) return "not_queue";
      if (leavingRef.current) return "blocked";
      // 이미 seal/정리해 초안을 버렸다 — 다시 돌면 남은 에디터 본문을 한 번 더 seal 하거나, "빈 초안"으로 보고 seal 한 항목을 지운다.
      if (!useNotesStore.getState().activeNote) return "closed";
      leavingRef.current = true;
      try {
        if (timerRef.current) {
          clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        syncLiveEditorToStore();
        const totalAtts = Math.max(attCountRef.current, livePendingAttCount);
        const { title, sections } = buildCurrentNote();
        if (isEmptyDraft(title, sections, totalAtts)) {
          await chainRef.current;
          if (existsRef.current) {
            const removed = await enqueueChain(async () => {
              try {
                return await queueRemove(draftIdRef.current);
              } catch {
                return false; // 아래에서 기록한다
              }
            });
            if (removed) existsRef.current = false;
            else reportFallback("mobile-queue-draft", "empty_remove_failed", "");
          }
          useNotesStore.getState().discardDraft();
          return "closed";
        }
        const ok = await persist(true);
        const sealed = ok
          ? await enqueueChain(async () => {
              try {
                return await sealDraft(draftIdRef.current);
              } catch {
                return { ok: false as const };
              }
            })
          : { ok: false as const };
        if (sealed.ok) {
          useNotesStore.getState().discardDraft();
          if (offlineRef.current || promotedRef.current) emitNotice(t("mobile.offline_draft_queued"));
          return "closed";
        }
        reportFallback("mobile-queue-draft", "seal_failed", "");
        emitNotice(t("mobile.write_leave_failed"));
        return "blocked";
      } finally {
        leavingRef.current = false;
      }
    },
    [buildCurrentNote, enqueueChain, persist, syncLiveEditorToStore],
  );

  return {
    active,
    isActive: () => activeRef.current,
    saveState,
    initialAtts,
    canFallbackToQueue,
    activateFromCurrentDraft,
    syncLiveEditorToStore,
    persist,
    scheduleSave,
    addAttachment,
    removeAttachment,
    leaveAndSeal,
    setAttCount: (count: number) => {
      attCountRef.current = count;
    },
  };
}

export type MobileQueueDraftHandle = ReturnType<typeof useMobileQueueDraft>;
