import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { flushAll, call, callSilent, emitNotice } from "../../../lib/invoke";
import type { PetChatHistoryOutput } from "../../../lib/commands.gen";
import { isBrowser } from "../../../lib/env";
import { browserListen } from "../../../lib/httpBridge";
import { reportFallback } from "../../../lib/diag";
import { classifyChatFailure, chatFailureDetail, redactSecrets, type ChatFailureKind } from "../../../lib/chatFailure";
import type { PetChatRewindOutput } from "../../../lib/commands.gen";
import { useNotesStore } from "../../../stores/notes";
import { useSettingsStore } from "../../../stores/settings";
import { t } from "../../../i18n/t";
import {
  excerptFromActiveNote,
  composeChatAttachMessage,
  firstChatImage,
  previewOfAttach,
  type ChatAttach,
  type ChatAttachPreview,
} from "../../../plugins/pet/bridge/petChatContext";
import { applyHistory, type ChatHistoryItem } from "../../../plugins/pet/bridge/petChatHistory";
import { droppedNotice, isVisionKnownNo, noteVisionResult, type ContextChip } from "../../../lib/chatContext";
import { uniqueId } from "../../../lib/ids";
import { useChatInbox, type ChatRefChip } from "../../../lib/chatInbox";
import { runChatPipeline } from "../../../lib/chatPipeline";
import type { ChatStep } from "./chatParts";

type ChatItem = ChatHistoryItem;

/** `/` 로 더한 노트 — 보낼 때 활성인 것만 첨부 발췌로 붙는다(AskAi 컨텍스트 줄과 같은 토글). */
export interface CtxNote {
  id: string;
  title: string;
  excerpt: string;
  active: boolean;
}

/** 마지막 전송 실패 — 입력창 위 한 줄 + 다시 시도. 다음 전송이 시작되면 사라진다. */
export interface SendFailure {
  kind: ChatFailureKind;
  detail: string;
  /** 다시 시도용 — 히스토리에서 마지막 사용자 턴을 못 찾을 때(복구 실패) 이 문구를 그대로 재전송한다. */
  text: string;
  displayText?: string;
  /** 실패한 사용자 행의 서버 created_at — 다시 시도는 "마지막 사용자 턴"이 아니라 이 턴을 다시 만든다. */
  userCreatedAt?: string;
  /** 어느 단계에서 실패했는지(chat-step failed) — 실패 줄에 함께 보인다. */
  failedStep?: string;
  /** 원문 에러(비밀 가림 · 접어서 보인다). */
  raw?: string;
  /** 다시 시도가 원 요청의 첨부·칩을 그대로 보내도록 — 사용자 행을 못 찾을 때만 쓴다. */
  again?: SendAgain;
}

/** 다시 시도·다시 생성 때 원 요청에서 이어 가는 것 — 첨부 발췌는 이미 본문(text)에 들어 있고, 여기엔 칩·썸네일·이미지 바이트가 있다. */
export interface SendAgain {
  context?: ContextChip[];
  attaches?: ChatAttachPreview[];
  imagePreview?: string;
  image?: ChatAttach;
}

/** Rust pet_chat 이 턴 단계마다 내는 이벤트(PLAN-2026-10-30 W3). */
const CHAT_STEP_EVENT = "chat-step";
type ChatStepPayload = ChatStep & { request_id?: string };


/** Tauri 웹뷰는 `listen`, 브라우저(/app, 폰·태블릿)는 SSE 브리지. 브라우저에서 `listen` 을 그대로 부르면
 *  `__TAURI_INTERNALS__` 가 없어 reject 한다(2026-10-06 채팅 원격 개방). */
export function listenEvent<T>(name: string, handler: (e: { payload: T }) => void): Promise<() => void> {
  return isBrowser() ? browserListen<T>(name, handler) : listen<T>(name, handler);
}


export function lastUserIndexOf(items: ChatItem[]): number {
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i].role === "user" && items[i].text.trim()) return i;
  }
  return -1;
}


/**
 * 한 턴의 수명 — 전송·멈추기·chat-step 단계·실패 줄·다시 시도·다시 생성. 대화 목록(items)은 호스트가 소유하고 여기서 바꾼다.
 * 훅 순서: 이 훅의 호출은 호스트 컴포넌트의 조기 반환 위에 있어야 한다(함정 1).
 */
export function useChatTurn({
  items,
  setItems,
  ctxNotes,
  setCtxNotes,
  attaches,
  setAttaches,
  noteCtxOff,
  chatPresets,
  modelKey,
  recentAttachRef,
}: {
  items: ChatItem[];
  setItems: React.Dispatch<React.SetStateAction<ChatItem[]>>;
  ctxNotes: CtxNote[];
  setCtxNotes: React.Dispatch<React.SetStateAction<CtxNote[]>>;
  attaches: ChatAttach[];
  setAttaches: React.Dispatch<React.SetStateAction<ChatAttach[]>>;
  noteCtxOff: boolean;
  chatPresets: Array<{ name: string; prompt: string }>;
  modelKey: string;
  recentAttachRef: React.MutableRefObject<ChatAttach[]>;
}) {
  const [pending, setPending] = useState(false);
  const [, bumpVision] = useState(0);
  const pendingRef = useRef(false);
  // 지금 기다리는 턴의 id 와 그 턴의 단계(이벤트가 다른 턴·다른 창 것이면 버린다).
  const requestRef = useRef<string | null>(null);
  const stepsRef = useRef<ChatStep[]>([]);
  const [steps, setSteps] = useState<ChatStep[]>([]);
  const sendGenRef = useRef(0);
  /** 최근 이미지 턴(본문 → 이미지 바이트) — 다시 시도·다시 생성이 같은 이미지를 보내도록. 영속하지 않는다. */
  const imageMemoRef = useRef<Array<[string, ChatAttach]>>([]);
  const [failure, setFailure] = useState<SendFailure | null>(null);
  // [중단]한 턴 — 대화 줄에 "멈췄어요" 한 줄(세션 한정). 실패가 아니라서 실패 행은 남기지 않는다(Rust).
  const [stopped, setStopped] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void listenEvent<ChatStepPayload>(CHAT_STEP_EVENT, (e) => {
      const p = e.payload;
      if (!p || !requestRef.current || p.request_id !== requestRef.current) return;
      stepsRef.current = [...stepsRef.current, { step: p.step, n: p.n, failed_step: p.failed_step, detail: p.detail }];
      setSteps(stepsRef.current);
    })
      .then((un) => {
        if (cancelled) un();
        else unlisten = un;
      })
      .catch(() => {
        // silent-ok: Tauri IPC 없는 환경(vite/vitest) — 단계 줄 없이 "대기 중"만 보인다.
      });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);


  /** 기다리던 턴을 이 화면에서 떼어 낸다 — 취소하지 않는다(답은 Rust 가 시작 세션에 저장한다). */
  const detach = useCallback(() => {
    requestRef.current = null;
    sendGenRef.current += 1;
    pendingRef.current = false;
    setPending(false);
  }, []);

  /** 세션이 바뀌었다(열기·새 세션·라이브 삭제·다른 창의 전환) — 이전 세션의 실패 줄·멈춤 줄은 새 세션의 것이 아니다. */
  const clearTurnUi = useCallback(() => {
    setFailure(null);
    setStopped(false);
  }, []);

  // [중단]한 턴의 gen — 그 턴의 pet_chat 이 끝나면(= Rust 가 사용자 행 저장을 마쳤다) 기록을 다시 읽는다.
  const stoppedGenRef = useRef(0);
  const stopWait = useCallback(() => {
    // [중단] = 진행 중 호출과 도구 사이를 모두 실제로 끊는다(Rust call_log, W4). 이후 단계 이벤트는 오지 않는다.
    const rid = requestRef.current;
    if (rid) {
      stoppedGenRef.current = sendGenRef.current;
      void callSilent("ai_cancel_call", { request_id: rid }).catch(() => {
        // silent-ok: callSilent 가 진단을 남겼다 — 끊기지 않은 답은 시작 세션에 저장될 뿐 화면에 붙지 않는다.
      });
    }
    detach();
    if (rid) setStopped(true);
  }, [detach]);

  const send = useCallback(async (text: string, opts?: { skipAttaches?: boolean; displayText?: string; presetLabel?: string; again?: SendAgain; allowModelKnowledge?: boolean; allowWeb?: boolean; profileId?: string }) => {
    // 턴은 한 번에 하나 — 렌더 시점 `pending` 만 보는 입구(메뉴·칩)도 여기서 동기로 막는다. regenAt 은 잠금을 풀고 부른다.
    if (pendingRef.current) return;
    const noteAttaches: ChatAttach[] = opts?.skipAttaches
      ? []
      : ctxNotes
          .filter((n) => n.active)
          .map((n) => ({ id: `note:${n.id}`, name: n.title, kind: "file", excerpt: n.excerpt }));
    const inbox = opts?.skipAttaches ? [] : useChatInbox.getState().refs.filter((r) => r.active);
    // 들어갈 수 없는 칩은 빼고 보낸다 — 조용히 무시하지 않고 칩 상태·대화 줄·진단에 남긴다(함정 11).
    const readOff = !useSettingsStore.getState().chatReadFiles;
    const imageBlocked = isVisionKnownNo(modelKey);
    const sendNotes = readOff ? [] : noteAttaches;
    const sendFiles = attaches.filter((a) => !(imageBlocked && a.kind === "image"));
    const refOff = (r: ChatRefChip) => readOff && r.ref.t !== "text";
    // 참조 칩의 내용은 서버가 보내는 순간 읽는다(context_refs). 글 없이 칩만 보낼 때만 이름을 본문으로 — 빈 메시지는 보낼 수 없다.
    const sendRefs: ChatAttach[] = text.trim() ? [] : inbox.filter((r) => !refOff(r)).map((r) => ({ id: `ref:${r.label}`, name: r.label, kind: "file" }));
    const pendingAttaches = opts?.skipAttaches ? [] : [...sendNotes, ...sendRefs, ...sendFiles];
    // 다시 시도는 원래 보낸 이미지를 그대로 — 비전을 쓸 수 없는 모델이면 첫 전송과 같이 뺀다(칩은 "제외"로 남는다).
    const firstImage = firstChatImage(pendingAttaches) ?? (opts?.again?.image && !imageBlocked ? opts.again.image : undefined);
    const chips: ContextChip[] = opts?.skipAttaches
      ? (opts.again?.context ?? [])
      : [
          ...(opts?.presetLabel ? [{ kind: "preset" as const, label: opts.presetLabel }] : []),
          ...ctxNotes
            .filter((n) => n.active)
            .map((n) => ({ kind: "note" as const, label: n.title, ...(readOff ? { state: "dropped" as const } : {}) })),
          ...inbox.map((r) => ({ kind: "data" as const, label: r.label, ref: r.ref, ...(refOff(r) ? { state: "dropped" as const } : {}) })),
          ...attaches.map((a) => ({
            kind: a.kind === "image" ? ("image" as const) : ("file" as const),
            label: a.name,
            ...(imageBlocked && a.kind === "image" ? { state: "dropped" as const } : {}),
          })),
        ];
    const droppedMsg = droppedNotice(chips);
    if (droppedMsg) {
      const nImg = chips.filter((c) => c.state === "dropped" && c.kind === "image").length;
      const nNote = chips.filter((c) => c.state === "dropped" && c.kind === "note").length;
      reportFallback("chat", "context_dropped", `images=${nImg},notes=${nNote}`);
    }
    for (const a of attaches) recentAttachRef.current = [a, ...recentAttachRef.current.filter((r) => r.name !== a.name)].slice(0, 5);
    const composed = composeChatAttachMessage(text, pendingAttaches);
    if (firstImage?.base64) imageMemoRef.current = [[composed, firstImage] as [string, ChatAttach], ...imageMemoRef.current.filter(([k]) => k !== composed)].slice(0, 5);
    if (!composed) {
      if (droppedMsg) emitNotice(droppedMsg);
      return;
    }
    const shown =
      opts?.displayText ||
      chatPresets.find((p) => p.prompt && p.prompt === composed)?.name;
    const userItem: ChatItem = {
      localId: uniqueId("msg"),
      role: "user",
      text: composed,
      createdAt: new Date().toISOString(),
      imagePreview: firstImage?.previewUrl ?? opts?.again?.imagePreview,
      attaches: opts?.again?.attaches ?? pendingAttaches.map(previewOfAttach),
      displayText: shown,
      context: chips.length ? chips : undefined,
    };
    const gen = ++sendGenRef.current;
    const requestId = uniqueId("chat");
    requestRef.current = requestId;
    stepsRef.current = [];
    setSteps([]);
    const startedAt = Date.now();
    pendingRef.current = true;
    setFailure(null);
    setStopped(false);
    setItems((prev) => [...prev, userItem]);
    setPending(true);
    if (!opts?.skipAttaches) {
      setAttaches([]);
      setCtxNotes([]);
      useChatInbox.setState({ refs: [] });
    }
    const failText = t("search.chat_failed");
    try {
      const active = useNotesStore.getState().activeNote;
      if (chips.some((c) => c.ref)) await flushAll(); // 시트·관계도의 저장 안 된 편집까지 — 서버가 DB 에서 읽는다.
      const result = await runChatPipeline({
        composed,
        allowWrite: useSettingsStore.getState().chatWriteEnabled,
        shown,
        // 다시 생성·다시 시도의 text 는 저장된 본문(첨부 발췌 포함)이다 — 사용자가 친 부분만(composeChatAttachMessage 의 첫 첨부 머리 앞).
        typed: opts?.skipAttaches ? text.split("\n\n[첨부: ")[0] : text,
        ctx: noteCtxOff ? undefined : excerptFromActiveNote(active),
        firstImage: firstImage?.base64 ? { base64: firstImage.base64, mime: firstImage.mime || "" } : undefined,
        userItem,
        activeNoteId: active?.note.id,
        activeNoteTitle: active?.note.title,
        failText,
        savedText: t("search.chat_saved"),
        isAborted: () => gen !== sendGenRef.current,
        onNotice: emitNotice,
        requestId,
        context: chips,
        allowModelKnowledge: opts?.allowModelKnowledge,
        allowWeb: opts?.allowWeb,
        profileId: opts?.profileId,
        // 배경 추출이 끝나면 그 턴 말풍선에 "맥락에 추가" 칩(세션 한정, L4·R2).
        onMemoryCandidates: (a, texts) =>
          setItems((prev) => prev.map((r) => (r.role === a.role && r.createdAt === a.createdAt ? { ...r, memoryDraft: texts } : r))),
      });

      if (result.type === "aborted") {
        // [중단]한 턴: 사용자 행은 Rust 가 이미 저장했다 — 로컬(persisted=false) 항목을 서버 행으로 바꿔야
        // 되감기·삭제·다시 생성이 DB 와 어긋나지 않는다. 새 턴이 시작됐으면 그 턴이 화면을 소유한다.
        if (stoppedGenRef.current === gen && !pendingRef.current) {
          await callSilent<PetChatHistoryOutput>("pet_chat_history", {})
            .then((res) => {
              if (!pendingRef.current) setItems((prev) => applyHistory(res.messages, prev));
            })
            .catch(() => {
              // silent-ok: callSilent 가 진단을 남겼다 — 다음 미러 이벤트·재마운트가 다시 읽는다.
            });
        }
        return;
      }
      if (firstImage) {
        noteVisionResult(modelKey, result.type === "success" ? result.assistantItem.visionStatus : undefined);
        bumpVision((n) => n + 1); // 다시 그려 이미지 칩 경고를 갱신
      }

      if (result.type === "success") {
        setItems((prev) => {
          const next = [...prev];
          for (let i = next.length - 1; i >= 0; i--) {
            if (next[i].role === "user" && !next[i].persisted && next[i].text === userItem.text) {
              next[i] = result.stampedUser;
              break;
            }
          }
          const turnSteps = stepsRef.current;
          const withSteps = turnSteps.length
            ? { ...result.assistantItem, parts: [{ kind: "step" as const, steps: turnSteps, seconds: Math.max(1, Math.round((Date.now() - startedAt) / 1000)) }] }
            : result.assistantItem;
          return [...next, withSteps];
        });
      } else if (result.type === "recovered") {
        setItems((prev) => applyHistory(result.messages, prev));
      } else if (result.type === "failed") {
        setItems((prev) => [...prev, result.failedItem]);
      }
      if (result.type === "recovered" || result.type === "failed") {
        // call() 이 실패 자체(logError)는 이미 남겼다 — 여기선 사유 범주를 검색 가능한 한 줄로 더 남기고
        // 화면에 보인다. 메시지에는 프로바이더 상태 문구만 있고 노트 본문은 없다(서버 쪽 마스킹·캡).
        const detail = chatFailureDetail(result.errorMessage ?? "");
        const kind = classifyChatFailure(detail);
        reportFallback("chat", `send_failed_${kind}`, detail);
        const failedStep = stepsRef.current.find((s) => s.step === "failed")?.failed_step;
        const userCreatedAt =
          result.type === "recovered"
            ? // Rust 는 본문을 PET_MESSAGE_CHAR_CAP 로 잘라 저장한다 — 같은 글을 못 찾으면 마지막 사용자 행(방금 저장된 이 턴).
              ([...result.messages].reverse().find((m) => m.role === "user" && m.text === composed) ??
                [...result.messages].reverse().find((m) => m.role === "user"))?.created_at
            : undefined;
        setFailure({
          kind, detail, text: composed, displayText: shown, failedStep, userCreatedAt, raw: redactSecrets(result.errorMessage ?? ""),
          again: { context: chips, attaches: userItem.attaches, imagePreview: userItem.imagePreview, image: firstImage },
        });
      }
    } finally {
      if (gen === sendGenRef.current) {
        pendingRef.current = false;
        setPending(false);
      }
    }
  }, [attaches, ctxNotes, noteCtxOff, chatPresets, modelKey]);

  /** index 부터 끝까지 지운다(그 메시지 포함) — 잠금 없이. 실패면 false — call() 이 이미 남겼고 토스트를 더한다. */
  const rewindTo = async (index: number): Promise<boolean> => {
    const anchor = items[index];
    if (!anchor) return false;
    if (anchor.persisted && anchor.createdAt) {
      try {
        const res = await call<PetChatRewindOutput>("pet_chat_rewind", {
          created_at: anchor.createdAt,
        });
        setItems((prev) => applyHistory(res.messages, prev));
      } catch {
        emitNotice(t("search.chat_failed"));
        return false;
      }
    } else {
      setItems((prev) => prev.slice(0, index));
    }
    return true;
  };

  /** 되감기·다시 생성은 pendingRef 를 **동기로** 잡는다 — 렌더 시점 `pending` 만 보면 더블클릭 둘이 다 통과해
   *  두 번째 되감기가 첫 턴의 사용자 행을 지웠다. */
  const truncateFrom = async (index: number): Promise<boolean> => {
    if (pendingRef.current) return false;
    pendingRef.current = true;
    try {
      return await rewindTo(index);
    } finally {
      pendingRef.current = false;
    }
  };

  /** 이 사용자 턴부터 지우고 같은 문장을 다시 보낸다. */
  const regenAt = async (userIdx: number, suffix = "", opts?: { allowModelKnowledge?: boolean; allowWeb?: boolean; profileId?: string }) => {
    const anchor = items[userIdx];
    if (!anchor || anchor.role !== "user" || pendingRef.current) return;
    pendingRef.current = true;
    // 교정 신호(W7): 잘 나온 답을 다시 만들게 한 것만 센다(실패 줄 재시도·기능 안내의 [일단 응답하기]는 제외). 근거 노트 id 만, 본문 없음.
    const prevAnswer = items[userIdx + 1];
    if (prevAnswer?.role === "assistant" && !prevAnswer.failed && !prevAnswer.capability) {
      void callSilent("chat_signal_log", { kind: "chat_regen", note_ids: prevAnswer.hits?.map((h) => h.note_id) ?? [] }).catch(() => {
        // silent-ok: callSilent 가 진단을 남겼다 — 신호가 빠질 뿐이다.
      });
    }
    let ok = false;
    try {
      ok = await rewindTo(userIdx);
    } finally {
      // 잠금을 send 에 넘긴다 — 같은 틱에 send 가 다시 잡으므로 사이에 끼어들 틈이 없다(early return 해도 풀려 있다).
      pendingRef.current = false;
    }
    if (!ok) return;
    // 원 요청의 칩·첨부 썸네일·이미지를 그대로 — skipAttaches 만 주면 다시 만든 답이 이미지·칩 없이 나간다.
    await send(anchor.text + suffix, {
      skipAttaches: true,
      allowModelKnowledge: opts?.allowModelKnowledge,
      allowWeb: opts?.allowWeb,
      profileId: opts?.profileId,
      displayText: anchor.displayText,
      again: {
        context: anchor.context,
        attaches: anchor.attaches,
        imagePreview: anchor.imagePreview,
        image: imageMemoRef.current.find(([k]) => k === anchor.text)?.[1],
      },
    });
  };

  const regenLast = (suffix = "") => regenAt(lastUserIndexOf(items), suffix);

  /** 실패한 그 턴을 다시 — 서버 행(userCreatedAt)을 찾으면 그 턴부터 다시 만들고, 못 찾으면 같은 문장을 새로 보낸다. */
  const retryFailed = (f: SendFailure, shorter = false, profileId?: string) => {
    if (pendingRef.current) return;
    const suffix = shorter ? t("search.chat_retry_shorter_hint") : "";
    const idx = f.userCreatedAt ? items.findIndex((it) => it.role === "user" && it.createdAt === f.userCreatedAt) : -1;
    if (idx >= 0) {
      void regenAt(idx, suffix, { profileId });
      return;
    }
    setFailure(null);
    void send(f.text + suffix, { skipAttaches: true, displayText: f.displayText, again: f.again, profileId });
  };


  return { pending, pendingRef, steps, failure, setFailure, stopped, stopWait, detach, clearTurnUi, send, truncateFrom, regenAt, regenLast, retryFailed };
}
