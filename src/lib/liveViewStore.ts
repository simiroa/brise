import { useEffect, useState } from "react";
import type { LiveViewResult } from "./commands.gen";
import { callSilent } from "./invoke";
import { browserListen } from "./httpBridge";
import { isBrowser } from "./env";
import { listenShared } from "./tauriListen";
import { isoLocal } from "./dateUtils";
import { useSettingsStore } from "../stores/settings";

/**
 * 살아 있는 보기의 읽기 한 곳(W10) — 같은 노트의 같은 조건은 요청 하나를 나눠 쓰고, 한 번에 `MAX_PARALLEL` 개까지만 읽는다.
 * 다시 읽는 때: 처음 보일 때 · 노트가 바뀌었다는 이벤트(`remote-note-write`, 내 창의 쓰기 포함) · 노트북 전환 · 날이 바뀐 뒤 창으로 돌아올 때.
 * **화면 밖 카드는 읽지 않는다** — 낡았다고만 적어 두고 보일 때 읽는다. 모델을 부르지 않으므로 AI 설정과 무관하다.
 */
export interface LiveViewState {
  result?: LiveViewResult;
  /** 마지막으로 읽은 시각(ISO) — "오늘" 보기의 체크 판정에 쓴다. */
  at?: string;
  /** 마지막 읽기가 실패했다(앞선 값이 있으면 그대로 보인다). */
  failed?: boolean;
}

interface Entry {
  source: string;
  noteId?: string;
  state: LiveViewState;
  stale: boolean;
  running: boolean;
  /** 보이는 구독자 수. */
  visible: number;
  subs: Set<() => void>;
}

export const MAX_PARALLEL = 4;
/** 자동 저장이 잇달아 와도 한 번으로 — 타이핑 중 저장(700ms)마다 다시 읽지 않게 그보다 길게. */
export const REFRESH_DEBOUNCE_MS = 900;

const entries = new Map<string, Entry>();
const queue: string[] = [];
let running = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let stop: (() => void) | null = null;

const keyOf = (source: string, noteId?: string) => `${noteId ?? ""}\n${source}`;

function pump() {
  while (running < MAX_PARALLEL && queue.length) {
    const key = queue.shift() as string;
    const e = entries.get(key);
    if (e && !e.running && e.stale && e.visible) void run(key, e);
  }
}

async function run(key: string, e: Entry) {
  running++;
  e.running = true;
  e.stale = false;
  try {
    const result = await callSilent<LiveViewResult>("live_view_read", { source: e.source, ...(e.noteId ? { note_id: e.noteId } : {}) });
    e.state = { result, at: new Date().toISOString() };
  } catch {
    e.state = { ...e.state, failed: true }; // callSilent 이 진단에 남겼다 — 카드는 앞선 값이나 "읽지 못했어요"로 선다.
  }
  running--;
  e.running = false;
  for (const f of [...e.subs]) f();
  if (e.stale && e.visible) want(key); // 읽는 사이 또 바뀌었다
  else pump();
}

function want(key: string) {
  if (!queue.includes(key)) queue.push(key);
  pump();
}

/** 모든 카드를 낡음으로 — 보이는 것만 다시 읽는다. */
export function refreshLiveViews() {
  for (const [key, e] of entries) {
    e.stale = true;
    if (e.visible) want(key);
  }
}

function refreshSoon() {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    refreshLiveViews();
  }, REFRESH_DEBOUNCE_MS);
}

function start(): () => void {
  let off: () => void;
  if (isBrowser()) {
    let dead = false;
    let un: (() => void) | undefined;
    void browserListen("remote-note-write", refreshSoon)
      .then((f) => {
        if (dead) f();
        else un = f;
      })
      .catch(() => {
        // silent-ok: 이벤트를 못 들어도 카드는 열 때 읽는다.
      });
    off = () => {
      dead = true;
      un?.();
    };
  } else off = listenShared("remote-note-write", refreshSoon);
  const offWs = useSettingsStore.subscribe((s, p) => {
    if (s.activeWorkspaceId !== p.activeWorkspaceId) refreshLiveViews();
  });
  let day = isoLocal();
  const onFocus = () => {
    if (day === isoLocal()) return;
    day = isoLocal();
    refreshLiveViews();
  };
  window.addEventListener("focus", onFocus);
  return () => {
    off();
    offWs();
    window.removeEventListener("focus", onFocus);
    if (timer) clearTimeout(timer);
    timer = null;
  };
}

export function useLiveView(source: string, noteId: string | undefined, visible: boolean): LiveViewState {
  const key = keyOf(source, noteId);
  const [, tick] = useState(0);
  useEffect(() => {
    const entry: Entry = entries.get(key) ?? { source, noteId, state: {}, stale: true, running: false, visible: 0, subs: new Set() };
    entries.set(key, entry);
    const sub = () => tick((n) => n + 1);
    entry.subs.add(sub);
    stop ??= start();
    if (visible) {
      entry.visible++;
      if (entry.stale) want(key);
    }
    sub();
    return () => {
      entry.subs.delete(sub);
      if (visible) entry.visible--;
      // 화면 밖으로 나간 것(visible 만 바뀐 것)과 정말 떠난 것을 가른다 — 같은 커밋에서 다시 붙는 구독이 값을 이어 쓴다.
      queueMicrotask(() => {
        if (entry.subs.size) return;
        if (entries.get(key) === entry) entries.delete(key);
        if (!entries.size) {
          stop?.();
          stop = null;
        }
      });
    };
  }, [key, source, noteId, visible]);
  return entries.get(key)?.state ?? {};
}
