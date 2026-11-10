// 순수 값·정규화만 — 스토어를 import 하지 않는다(stores/prefs.ts 가 이걸 쓰므로 순환 방지).
// 칸반 열 편집(2026-11-09): 상태 키별 표시 덮어쓰기는 노트북별 설정 `status_style` 하나에 산다
// {name?, color?}. 이름은 내장 전용(커스텀 이름은 workspace_statuses 가 원본), 색은 둘 다.
// 색은 헥스가 아니라 토큰 키 — 라이트/다크가 자동으로 따라온다. 목록은 Rust settings_schema.rs::STATUS_COLORS 와 같다.
export const STATUS_COLORS = ["accent", "ok", "info", "warn", "danger", "muted"] as const;
export type StatusColor = (typeof STATUS_COLORS)[number];
export const STATUS_COLOR_VARS: Record<StatusColor, string> = {
  accent: "var(--accent)",
  ok: "var(--ok)",
  info: "var(--info)",
  warn: "var(--danger-soft)",
  danger: "var(--danger)",
  muted: "var(--text-muted)",
};
export const STATUS_NAME_MAX = 40;
/** 열 종류(GRILL-2026-11-10 Q4) — Rust taxonomy.rs::STATUS_KINDS 와 같은 목록. 완료류는 핀·알림이 면제된다. */
export const STATUS_KINDS = ["active", "waiting", "done", "reference"] as const;
export type StatusKind = (typeof STATUS_KINDS)[number];
const BUILT_IN_KIND: Record<string, StatusKind> = { in_progress: "active", exported: "done", done: "done" };
export interface StatusStyleEntry {
  name?: string;
  color?: StatusColor;
  kind?: StatusKind;
  /** 모르는 필드(새 버전이 더한 것)는 그대로 실어 나른다 — 구버전이 저장하면서 지우지 않게(Rust 검증도 통과시킨다). */
  [extra: string]: unknown;
}
export type StatusStyle = Record<string, StatusStyleEntry>;

/** 저장값 → 안전한 맵. 아는 필드(name·color)만 검사해 손상 값을 버리고, 모르는 필드는 보존한다. */
export function normalizeStatusStyle(raw: unknown): StatusStyle {
  const out: StatusStyle = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!k || !v || typeof v !== "object" || Array.isArray(v)) continue;
    const { name, color, kind, ...rest } = v as Record<string, unknown>;
    const e: StatusStyleEntry = { ...rest };
    if (typeof name === "string" && name.trim()) e.name = name.trim().slice(0, STATUS_NAME_MAX);
    if (typeof color === "string" && (STATUS_COLORS as readonly string[]).includes(color)) e.color = color as StatusColor;
    if (typeof kind === "string" && (STATUS_KINDS as readonly string[]).includes(kind)) e.kind = kind as StatusKind;
    if (Object.keys(e).length) out[k] = e;
  }
  return out;
}

/** 상태 키의 열 종류 — 저장된 kind → 내장 기본(작성중=진행, 내보냄·완료=완료류) → 커스텀·null 은 진행. Rust done_like_status_keys 와 같은 규칙. */
export function statusKind(key: string | null | undefined, style: StatusStyle): StatusKind {
  if (!key) return "active";
  return style[key]?.kind ?? BUILT_IN_KIND[key] ?? "active";
}
