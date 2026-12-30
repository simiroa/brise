import { reportDiag } from "../lib/diag";

export type MobileLogKind = "nav" | "tap" | "viewport" | "toast" | "error" | "net" | "state" | "mark";

export interface MobileLogRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface MobileLayoutDialog {
  label: string;
  classes: string;
  rect: MobileLogRect;
}

export interface MobileLayoutScroll {
  cls: string;
  top: number;
  max: number;
  h: number;
}

export interface MobileLayoutSnapshot {
  at: string;
  screen: string;
  viewport: { w: number; h: number; dpr: number };
  vv: { w: number; h: number; top: number; scale: number } | null;
  kbdOpen: boolean;
  theme: string | null;
  fontScale: string | null;
  scroll: MobileLayoutScroll | null;
  dialogs: MobileLayoutDialog[];
  anchors: Record<string, MobileLogRect>;
}

export interface MobileLogEntry {
  id: number;
  ts: number;
  screen: string;
  kind: MobileLogKind;
  action: string;
  target?: string;
  rect?: MobileLogRect;
  data?: Record<string, unknown>;
  layout?: MobileLayoutSnapshot;
}

export interface MobileReportMeta {
  appVersion?: string | null;
  hasShell?: boolean;
  queue?: {
    pending: number;
    stuck: number;
    reachable: boolean | null;
    lastError: string | null;
  } | null;
}

const LOG_STORAGE_KEY = "brise_mobile_action_log_v1";
const QA_MODE_KEY = "brise_mobile_qa_mode";
const MAX_ENTRIES = 300;
const FLUSH_DEBOUNCE_MS = 800;

let entries: MobileLogEntry[] = [];
let loaded = false;
let seq = 1;
let currentScreen = "boot";
let flushTimer: ReturnType<typeof setTimeout> | null = null;
const logListeners = new Set<() => void>();
const qaListeners = new Set<() => void>();

export function scrubLogText(s: string): string {
  const clean = s
    .replace(/https?:\/\/[^/\s]+\/app\?[^\s]+/gi, "[app-url]")
    .replace(/([?&]token=)[^&\s]+/gi, "$1[redacted]")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/\s+/g, " ")
    .trim();
  return clean.length > 180 ? `${clean.slice(0, 177)}...` : clean;
}

function roundRect(el: Element | null): MobileLogRect | undefined {
  if (!el) return undefined;
  try {
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) return undefined;
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  } catch {
    return undefined; // silent-ok: 비DOM 환경·분리된 노드
  }
}

function ensureLoaded(): void {
  if (loaded) return;
  loaded = true;
  try {
    const raw = localStorage.getItem(LOG_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    entries = parsed.slice(-MAX_ENTRIES).filter((x): x is MobileLogEntry => !!x && typeof x.ts === "number" && typeof x.kind === "string");
    const maxId = entries.reduce((m, e) => (e.id > m ? e.id : m), 0);
    seq = maxId + 1;
  } catch {
    entries = []; // silent-ok: 손상된 저장소 로그는 비우고 새로 시작
  }
}

function flushNow(): void {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  try {
    localStorage.setItem(LOG_STORAGE_KEY, JSON.stringify(entries.slice(-MAX_ENTRIES)));
  } catch {
    // silent-ok: 저장 한도 초과·사생활 보호 모드
  }
}

function scheduleFlush(immediate = false): void {
  if (immediate) {
    flushNow();
    return;
  }
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushNow();
  }, FLUSH_DEBOUNCE_MS);
}

function notifyLogs(): void {
  for (const fn of logListeners) {
    try {
      fn();
    } catch {
      // silent-ok: 구독자 예외가 로거를 깨뜨리면 안 된다
    }
  }
}

function pushEntry(entry: Omit<MobileLogEntry, "id" | "ts" | "screen">, immediate = false): MobileLogEntry {
  ensureLoaded();
  const full: MobileLogEntry = {
    id: seq++,
    ts: Date.now(),
    screen: currentScreen,
    ...entry,
  };
  entries = entries.length >= MAX_ENTRIES ? [...entries.slice(-(MAX_ENTRIES - 1)), full] : [...entries, full];
  scheduleFlush(immediate || full.kind === "error" || full.kind === "mark");
  notifyLogs();
  return full;
}

export function describeTarget(el: Element | null): { target: string; rect?: MobileLogRect } | null {
  if (!el || typeof el.closest !== "function") return null;
  if (el.closest("[data-qa-ui]")) return null;
  const hit =
    el.closest("button, a, [role], input, select, textarea, [data-testid], .mobile-tree-row, .mobile-row") ?? el;
  if (hit.closest("[data-qa-ui]")) return null;

  const tag = hit.tagName.toLowerCase();
  const testId = hit.getAttribute("data-testid");
  const classes = Array.from(hit.classList)
    .filter((c) => c.startsWith("mobile-"))
    .slice(0, 2);
  const role = hit.getAttribute("role");
  const isSensitive =
    tag === "input" ||
    tag === "textarea" ||
    hit.classList.contains("ProseMirror") ||
    hit.classList.contains("mobile-tree-row--note") ||
    !!hit.closest(".ProseMirror");

  let label = "";
  if (tag === "input" || tag === "textarea") label = "[input]";
  else if (hit.classList.contains("ProseMirror") || hit.closest(".ProseMirror")) label = "[editor]";
  else if (hit.classList.contains("mobile-tree-row--note")) label = "[note-row]";
  else {
    const aria = hit.getAttribute("aria-label");
    if (aria && !isSensitive) label = scrubLogText(aria).slice(0, 40);
  }

  const flags: string[] = [];
  if (role) flags.push(`role=${role}`);
  const exp = hit.getAttribute("aria-expanded");
  if (exp !== null) flags.push(`exp=${exp}`);
  const chk = hit.getAttribute("aria-checked");
  if (chk !== null) flags.push(`chk=${chk}`);
  if ((hit as HTMLButtonElement).disabled) flags.push("disabled");

  const base = `${tag}${testId ? `#${testId}` : ""}${classes.length ? `.${classes.join(".")}` : ""}`;
  const tail = [label ? `"${label}"` : "", flags.length ? `[${flags.join(",")}]` : ""].filter(Boolean).join(" ");
  return {
    target: tail ? `${base} ${tail}` : base,
    rect: roundRect(hit),
  };
}

const ANCHOR_SELECTORS: ReadonlyArray<readonly [string, string]> = [
  ["head", ".mobile-head"],
  ["tabs", ".mobile-tabs"],
  ["notesFab", ".mobile-fab"],
  ["noteFab", ".mobile-note-fab"],
  ["nudgeBubble", '[data-testid="mobile-nudge-bubble"]'],
  ["actionBar", ".mobile-note-action-bar"],
  ["resumeDock", ".mobile-resume-dock"],
  ["habitMonth", ".mobile-habit-month"],
];

export function captureLayoutSnapshot(): MobileLayoutSnapshot {
  const vvRaw = typeof window !== "undefined" ? window.visualViewport : null;
  const app = typeof document !== "undefined" ? document.querySelector<HTMLElement>(".mobile-app") : null;
  const scrollEl =
    typeof document !== "undefined"
      ? document.querySelector<HTMLElement>(".mobile-scroll, .mobile-note-body-wrap, .mobile-pane")
      : null;

  const dialogs: MobileLayoutDialog[] = [];
  if (typeof document !== "undefined") {
    for (const d of document.querySelectorAll('[role="dialog"]')) {
      if (d.closest("[data-qa-ui]") || d.querySelector("[data-qa-ui]")) continue;
      const rect = roundRect(d);
      if (!rect) continue;
      dialogs.push({
        label: scrubLogText(d.getAttribute("aria-label") || "dialog").slice(0, 40),
        classes: Array.from(d.classList).slice(0, 3).join("."),
        rect,
      });
    }
  }

  const anchors: Record<string, MobileLogRect> = {};
  if (typeof document !== "undefined") {
    for (const [key, sel] of ANCHOR_SELECTORS) {
      const r = roundRect(document.querySelector(sel));
      if (r) anchors[key] = r;
    }
  }

  return {
    at: new Date().toISOString(),
    screen: currentScreen,
    viewport: {
      w: typeof window !== "undefined" ? window.innerWidth : 0,
      h: typeof window !== "undefined" ? window.innerHeight : 0,
      dpr: typeof window !== "undefined" ? Math.round((window.devicePixelRatio || 1) * 100) / 100 : 1,
    },
    vv: vvRaw
      ? {
          w: Math.round(vvRaw.width),
          h: Math.round(vvRaw.height),
          top: Math.round(vvRaw.offsetTop),
          scale: Math.round((vvRaw.scale || 1) * 100) / 100,
        }
      : null,
    kbdOpen: app?.getAttribute("data-kbd") === "open",
    theme: typeof document !== "undefined" ? (document.documentElement.dataset.theme ?? null) : null,
    fontScale: app?.style.getPropertyValue("--fs") || null,
    scroll: scrollEl
      ? {
          cls: Array.from(scrollEl.classList).slice(0, 2).join("."),
          top: Math.round(scrollEl.scrollTop),
          max: Math.max(0, Math.round(scrollEl.scrollHeight - scrollEl.clientHeight)),
          h: Math.round(scrollEl.clientHeight),
        }
      : null,
    dialogs,
    anchors,
  };
}

export function getMobileQaMode(): boolean {
  try {
    return localStorage.getItem(QA_MODE_KEY) === "1";
  } catch {
    return false; // silent-ok: 저장소 접근 불가 시 기본 끔
  }
}

export function setMobileQaMode(on: boolean): void {
  try {
    if (on) localStorage.setItem(QA_MODE_KEY, "1");
    else localStorage.removeItem(QA_MODE_KEY);
  } catch {
    // silent-ok: 저장소 쓰기 불가 환경
  }
  logMobileAction("state", "qa_mode", { on });
  for (const fn of qaListeners) {
    try {
      fn();
    } catch {
      // silent-ok: 구독자 예외 무시
    }
  }
}

export function subscribeMobileQaMode(fn: () => void): () => void {
  qaListeners.add(fn);
  return () => qaListeners.delete(fn);
}

export function setMobileLogScreen(screen: string): void {
  if (!screen || screen === currentScreen) return;
  const from = currentScreen;
  currentScreen = screen;
  pushEntry({ kind: "nav", action: "screen", data: { from, to: screen } });
}

export function logMobileAction(
  kind: MobileLogKind,
  action: string,
  data?: Record<string, unknown>,
  target?: string,
  rect?: MobileLogRect,
): MobileLogEntry {
  return pushEntry({ kind, action, ...(target ? { target } : {}), ...(rect ? { rect } : {}), ...(data ? { data } : {}) });
}

export function addMobileBugMark(memo: string, tag = "bug", layoutOverride?: MobileLayoutSnapshot): MobileLogEntry {
  const cleanMemo = scrubLogText(memo || tag || "mark");
  const layout = layoutOverride ?? captureLayoutSnapshot();
  const entry = pushEntry(
    {
      kind: "mark",
      action: tag || "mark",
      data: { memo: cleanMemo },
      layout,
    },
    true,
  );
  reportDiag("info", "mobile-qa", tag || "mark", `[${currentScreen}] ${cleanMemo}`);
  return entry;
}

export function getMobileActionLogs(): readonly MobileLogEntry[] {
  ensureLoaded();
  return entries;
}

export function clearMobileActionLogs(): void {
  ensureLoaded();
  entries = [];
  flushNow();
  notifyLogs();
}

export function subscribeMobileActionLogs(fn: () => void): () => void {
  ensureLoaded();
  logListeners.add(fn);
  return () => logListeners.delete(fn);
}

function fmtTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

/**
 * 화면별 흐름 요약 — 기록을 연속된 같은 화면 구간(방문)으로 묶어 이동 경로와 화면별 집계를 만든다.
 * 머문 시간 = 다음 방문 시작까지(마지막 방문은 `now` 까지). 행동 수에서 화면 이동(nav) 자체는 뺀다.
 * ponytail: 링 버퍼(MAX_ENTRIES) 안의 기록만 본다 — 오래된 방문은 잘려 나간다.
 */
export function summarizeScreenFlow(list: readonly MobileLogEntry[], now = Date.now()): string[] {
  if (!list.length) return ["- (none)"];
  const visits: { screen: string; start: number }[] = [];
  const stats = new Map<string, { visits: number; ms: number; actions: number; errors: number; marks: number }>();
  for (const e of list) {
    if (visits[visits.length - 1]?.screen !== e.screen) visits.push({ screen: e.screen, start: e.ts });
    const s = stats.get(e.screen) ?? { visits: 0, ms: 0, actions: 0, errors: 0, marks: 0 };
    if (e.kind !== "nav") s.actions++;
    if (isErrorLogEntry(e)) s.errors++;
    if (e.kind === "mark") s.marks++;
    stats.set(e.screen, s);
  }
  visits.forEach((v, i) => {
    const s = stats.get(v.screen)!;
    s.visits++;
    s.ms += Math.max(0, (visits[i + 1]?.start ?? now) - v.start);
  });
  const path = visits.map((v) => v.screen);
  const out = [`- path: ${path.length > 30 ? "… → " : ""}${path.slice(-30).join(" → ")}`, "", "| screen | visits | time | actions | errors | marks |", "|---|---|---|---|---|---|"];
  for (const [screen, s] of stats) {
    out.push(`| ${screen} | ${s.visits} | ${(s.ms / 1000).toFixed(1)}s | ${s.actions} | ${s.errors} | ${s.marks} |`);
  }
  return out;
}

export function formatMobileActionReport(meta?: MobileReportMeta): string {
  const list = getMobileActionLogs();
  const marks = list.filter((e) => e.kind === "mark");
  const errs = list.filter((e) => isErrorLogEntry(e));
  const nowLayout = captureLayoutSnapshot();
  const out: string[] = [
    "# Brise Mobile QA Log",
    "",
    "## Environment",
    `- exportedAt: ${new Date().toISOString()}`,
    `- appVersion: ${meta?.appVersion ?? "unknown"}`,
    `- shellBridge: ${meta?.hasShell ? "yes" : "no"}`,
    `- queue: ${meta?.queue ? `pending=${meta.queue.pending}, stuck=${meta.queue.stuck}, reachable=${String(meta.queue.reachable)}${meta.queue.lastError ? `, err=${scrubLogText(meta.queue.lastError)}` : ""}` : "none"}`,
    `- screen: ${currentScreen} · viewport=${nowLayout.viewport.w}x${nowLayout.viewport.h}@${nowLayout.viewport.dpr} · theme=${nowLayout.theme ?? "?"} · fs=${nowLayout.fontScale || "1"} · kbd=${nowLayout.kbdOpen}`,
    `- counts: total=${list.length}, marks=${marks.length}, errors=${errs.length}`,
    "",
    "## Screen Flow",
    ...summarizeScreenFlow(list),
    "",
    "## Bug Markers",
  ];

  if (!marks.length) {
    out.push("- (none)");
  } else {
    for (const m of marks) {
      const memo = typeof m.data?.memo === "string" ? m.data.memo : "";
      out.push(`### [${fmtTime(m.ts)}] (${m.action}) @ ${m.screen} — ${memo}`);
      if (m.layout) out.push("```json", JSON.stringify(m.layout), "```");
    }
  }

  out.push("", "## Errors & Failed Calls");
  if (!errs.length) {
    out.push("- (none)");
  } else {
    for (const e of errs.slice(-30)) {
      out.push(`- ${fmtTime(e.ts)} [${e.screen}] ${e.kind}.${e.action} ${e.data ? JSON.stringify(e.data) : ""}`.trim());
    }
  }

  out.push("", "## Current Layout Snapshot", "```json", JSON.stringify(nowLayout), "```", "", "## Action Timeline");
  for (const e of list.slice(-160)) {
    const parts = [fmtTime(e.ts), `[${e.screen}]`, `${e.kind}.${e.action}`];
    if (e.target) parts.push(`-> ${e.target}`);
    if (e.rect) parts.push(`@${e.rect.x},${e.rect.y} ${e.rect.w}x${e.rect.h}`);
    if (e.data) parts.push(JSON.stringify(e.data));
    out.push(`- ${parts.join(" ")}`);
  }
  return out.join("\n");
}

export function isErrorLogEntry(e: MobileLogEntry): boolean {
  return e.kind === "error" || (e.kind === "net" && (e.action === "invoke_err" || e.action === "attach_err"));
}

export function sendMobileLogDigestToPc(): number {
  const list = getMobileActionLogs();
  const highlights = list.filter((e) => e.kind === "mark" || isErrorLogEntry(e)).slice(-6);
  const recentNav = list.filter((e) => e.kind === "nav" || e.kind === "tap").slice(-5).map((e) => `${e.action}:${e.target ?? e.data?.to ?? ""}`).join(" > ");
  let sent = 0;
  for (const item of highlights) {
    const detail = item.data ? JSON.stringify(item.data) : item.action;
    reportDiag("info", "mobile-qa", `${item.kind}_${item.action}`, `[${item.screen}] ${scrubLogText(detail)}`);
    sent++;
  }
  if (recentNav) {
    reportDiag("info", "mobile-qa", "trail", `[${currentScreen}] ${scrubLogText(recentNav)}`);
    sent++;
  }
  return sent;
}

let activeInstallCount = 0;
let uninstallFn: (() => void) | null = null;

function argMsg(args: unknown[]): string {
  return scrubLogText(
    args
      .map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : typeof a === "string" ? a : String(a)))
      .join(" "),
  );
}

function firstStackFrame(err: unknown): string | undefined {
  if (!(err instanceof Error) || !err.stack) return undefined;
  const line = err.stack.split("\n")[1]?.trim();
  return line ? scrubLogText(line).slice(0, 120) : undefined;
}

function isQaNode(node: Node): boolean {
  if (!(node instanceof Element)) return false;
  return !!node.closest("[data-qa-ui]") || !!node.querySelector("[data-qa-ui]");
}

function dialogLabelOf(el: Element): string {
  return scrubLogText(el.getAttribute("aria-label") || el.className || "dialog").slice(0, 40);
}

export function installMobileActionLog(): () => void {
  activeInstallCount++;
  if (uninstallFn) return release;

  ensureLoaded();
  if (typeof window === "undefined" || typeof document === "undefined") {
    uninstallFn = () => {};
    return release;
  }

  const onClick = (ev: MouseEvent) => {
    const desc = describeTarget(ev.target instanceof Element ? ev.target : null);
    if (desc) pushEntry({ kind: "tap", action: "click", target: desc.target, rect: desc.rect });
  };
  document.addEventListener("click", onClick, true);

  const onError = (ev: ErrorEvent) => {
    const frame = firstStackFrame(ev.error);
    pushEntry(
      {
        kind: "error",
        action: "window_error",
        data: {
          msg: scrubLogText(ev.message || "Script error"),
          ...(ev.filename ? { src: `${scrubLogText(ev.filename).slice(-40)}:${ev.lineno}` } : {}),
          ...(frame ? { frame } : {}),
        },
      },
      true,
    );
  };
  const onRejection = (ev: PromiseRejectionEvent) => {
    const msg =
      ev.reason instanceof Error
        ? `${ev.reason.name}: ${ev.reason.message}`
        : typeof ev.reason === "object" && ev.reason && "message" in ev.reason
          ? String((ev.reason as { message: unknown }).message)
          : String(ev.reason);
    const frame = firstStackFrame(ev.reason);
    pushEntry(
      {
        kind: "error",
        action: "unhandled_rejection",
        data: { msg: scrubLogText(msg), ...(frame ? { frame } : {}) },
      },
      true,
    );
  };
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);

  const onOnline = () => pushEntry({ kind: "state", action: "network", data: { online: true } });
  const onOffline = () => pushEntry({ kind: "state", action: "network", data: { online: false } });
  window.addEventListener("online", onOnline);
  window.addEventListener("offline", onOffline);

  const onFileChange = (ev: Event) => {
    const t = ev.target;
    if (!(t instanceof HTMLInputElement) || t.type !== "file" || isQaNode(t)) return;
    const files = t.files;
    pushEntry({
      kind: "tap",
      action: "file_pick",
      target: describeTarget(t)?.target,
      data: {
        accept: t.accept || "*",
        count: files ? files.length : 0,
        ...(files?.length ? { sizes: Array.from(files).slice(0, 5).map((f) => f.size).join(",") } : {}),
      },
    });
  };
  document.addEventListener("change", onFileChange, true);

  const onPageHide = () => flushNow();
  const onVis = () => {
    if (document.visibilityState === "hidden") flushNow();
  };
  window.addEventListener("pagehide", onPageHide);
  document.addEventListener("visibilitychange", onVis);

  const vv = window.visualViewport;
  let lastVvW = vv ? Math.round(vv.width) : 0;
  let lastVvH = vv ? Math.round(vv.height) : 0;
  const onVvResize = () => {
    if (!vv) return;
    const w = Math.round(vv.width);
    const h = Math.round(vv.height);
    if (Math.abs(w - lastVvW) < 24 && Math.abs(h - lastVvH) < 24) return;
    lastVvW = w;
    lastVvH = h;
    pushEntry({ kind: "viewport", action: "vv_resize", data: { w, h, top: Math.round(vv.offsetTop) } });
  };
  vv?.addEventListener("resize", onVvResize);

  const observer = new MutationObserver((muts) => {
    for (const m of muts) {
      for (const n of m.addedNodes) {
        if (!(n instanceof Element) || isQaNode(n)) continue;
        const dlg = n.matches('[role="dialog"]') ? n : n.querySelector('[role="dialog"]');
        if (dlg && !isQaNode(dlg)) {
          pushEntry({ kind: "nav", action: "dialog_open", target: dialogLabelOf(dlg), rect: roundRect(dlg) });
        }
        const toast = n.matches('.toast, [role="alert"]') ? n : n.querySelector('.toast, [role="alert"]');
        if (toast && !isQaNode(toast)) {
          const text = scrubLogText(toast.textContent || "");
          if (text) pushEntry({ kind: "toast", action: "show", data: { msg: text } });
        }
      }
      for (const n of m.removedNodes) {
        if (!(n instanceof Element) || isQaNode(n)) continue;
        const dlg = n.matches('[role="dialog"]') ? n : n.querySelector('[role="dialog"]');
        if (dlg && !isQaNode(dlg)) {
          pushEntry({ kind: "nav", action: "dialog_close", target: dialogLabelOf(dlg) });
        }
      }
    }
  });
  if (document.body) observer.observe(document.body, { childList: true, subtree: true });

  const origErr = console.error;
  const origWarn = console.warn;
  let inConsole = false;
  console.error = (...args: unknown[]) => {
    if (!inConsole) {
      inConsole = true;
      try {
        pushEntry({ kind: "error", action: "console_error", data: { msg: argMsg(args) } }, true);
      } finally {
        inConsole = false;
      }
    }
    origErr.apply(console, args);
  };
  console.warn = (...args: unknown[]) => {
    if (!inConsole) {
      inConsole = true;
      try {
        pushEntry({ kind: "error", action: "console_warn", data: { msg: argMsg(args) } });
      } finally {
        inConsole = false;
      }
    }
    origWarn.apply(console, args);
  };

  const origFetch = typeof window.fetch === "function" ? window.fetch.bind(window) : null;
  if (origFetch) {
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const isInvoke = url.includes("/api/v1/invoke");
      const isAttach = !isInvoke && url.includes("/api/v1/notes/") && url.includes("/attachments");
      if (!isInvoke && !isAttach) return origFetch(input, init);

      if (isAttach) {
        const t0 = Date.now();
        try {
          const res = await origFetch(input, init);
          const ms = Date.now() - t0;
          if (!res.ok) pushEntry({ kind: "net", action: "attach_err", data: { status: res.status, ms } });
          else pushEntry({ kind: "net", action: "attach_upload", data: { status: res.status, ms } });
          return res;
        } catch (e) {
          const ms = Date.now() - t0;
          pushEntry({
            kind: "net",
            action: "attach_err",
            data: { ms, err: scrubLogText(e instanceof Error ? e.message : String(e)) },
          });
          throw e;
        }
      }

      const bodyStr = typeof init?.body === "string" ? init.body : "";
      const cmdMatch = bodyStr.match(/"cmd"\s*:\s*"([^"]+)"/);
      const cmd = cmdMatch?.[1] ?? "unknown";
      if (cmd === "diag_record") return origFetch(input, init);

      const t0 = Date.now();
      try {
        const res = await origFetch(input, init);
        const ms = Date.now() - t0;
        if (!res.ok) pushEntry({ kind: "net", action: "invoke_err", data: { cmd, status: res.status, ms } });
        else if (ms >= 1500) pushEntry({ kind: "net", action: "invoke_slow", data: { cmd, status: res.status, ms } });
        else if (getMobileQaMode()) pushEntry({ kind: "net", action: "invoke", data: { cmd, status: res.status, ms } });
        return res;
      } catch (e) {
        const ms = Date.now() - t0;
        pushEntry({
          kind: "net",
          action: "invoke_err",
          data: { cmd, ms, err: scrubLogText(e instanceof Error ? e.message : String(e)) },
        });
        throw e;
      }
    }) as typeof window.fetch;
  }

  uninstallFn = () => {
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("change", onFileChange, true);
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
    window.removeEventListener("online", onOnline);
    window.removeEventListener("offline", onOffline);
    window.removeEventListener("pagehide", onPageHide);
    document.removeEventListener("visibilitychange", onVis);
    vv?.removeEventListener("resize", onVvResize);
    observer.disconnect();
    console.error = origErr;
    console.warn = origWarn;
    if (origFetch) window.fetch = origFetch;
    flushNow();
    uninstallFn = null;
  };

  return release;
}

function release(): void {
  activeInstallCount = Math.max(0, activeInstallCount - 1);
  if (activeInstallCount === 0 && uninstallFn) uninstallFn();
}
