import type { Folder, PetChatView } from "./commands.gen";
import { isBuiltInStatus, statusLabel } from "./status";
import { LIVE_VIEW_LANG } from "./liveViewLang";

/**
 * 살아 있는 보기(chat-answer-ui W10) — 본문의 ```brise-view 펜스 하나가 조건 몇 줄이다. 값은 저장하지 않고 열 때마다 다시 읽는다.
 * 파서는 Rust 하나뿐이다(`repo/live_view.rs` — 카드와 내보내기가 같은 판정). 여기는 챗 보기 카드 → 펜스 글만 만든다.
 * 형식 표본은 `liveView.fixtures.json` 을 양쪽 테스트가 같이 본다.
 */
type Folders = readonly Pick<Folder, "id" | "name">[];
type Statuses = Parameters<typeof statusLabel>[1];

const strings = (x: unknown) => (Array.isArray(x) ? x.filter((v): v is string => typeof v === "string") : []);
/** 한 줄 값으로 쓸 수 있는가 — 줄바꿈·길이(파서 상한 200자). */
const line = (s: string) => {
  const one = s.replace(/\s+/g, " ").trim();
  return one && one.length <= 120 ? one : null;
};
const pad = (n: number, w = 2) => String(n).padStart(w, "0");

function notesSource(q: Record<string, unknown>, folders: Folders, statuses: Statuses): string | null {
  const out: string[] = [];
  const name: string[] = [];
  for (const id of strings(q.folder_ids)) {
    const label = line(folders.find((f) => f.id === id)?.name ?? "");
    if (!label) return null; // 지금 노트북에 없는 폴더 — 붙이자마자 "찾지 못했어요"가 될 것을 만들지 않는다.
    out.push(`folder: ${label} (${id})`);
    name.push(label);
  }
  if (typeof q.status === "string") {
    const builtIn = isBuiltInStatus(q.status);
    const label = line(statusLabel(q.status, statuses));
    if (!label || (!builtIn && !statuses.some((s) => s.id === q.status))) return null;
    out.push(`status: ${builtIn ? q.status : `${label} (${q.status})`}`);
    name.push(label);
  }
  const tags = strings(q.tags).map(line);
  if (tags.length) {
    if (tags.length > 10 || tags.some((x) => !x || x.includes(","))) return null;
    const joined = tags.join(", ");
    if (joined.length > 180) return null;
    out.push(`tags: ${joined}`);
    name.push(...tags.map((x) => `#${x}`));
  }
  if (q.favorite === true) out.push("favorite: yes");
  const [a, b] = [q.year_from, q.year_to].map((y) => (typeof y === "number" ? String(y) : ""));
  if (a || b) {
    const y = a && a === b ? a : `${a}~${b}`;
    out.push(`year: ${y}`);
    name.push(y);
  }
  if (typeof q.limit === "number" && q.limit >= 1 && q.limit <= 50) out.push(`limit: ${q.limit}`);
  const title = line(name.join(" · "));
  return [...(title ? [`title: ${title}`] : []), "view: notes", ...out].join("\n");
}

/** 챗 보기 → 펜스 안쪽 글. 조건으로 다시 읽을 수 없는 보기(관련 노트·수집·폴더/노트북 통계, 조건이 깎인 목록)는 null — 버튼을 내지 않는다. */
export function liveViewSource(view: PetChatView, folders: Folders, statuses: Statuses): string | null {
  const d = (view.data ?? {}) as Record<string, unknown>;
  switch (view.tool) {
    case "note_query":
      return d.query && typeof d.query === "object" ? notesSource(d.query as Record<string, unknown>, folders, statuses) : null;
    case "dashboard_calendar": {
      const { year: y, month: m } = d;
      if (typeof y !== "number" || typeof m !== "number" || y < 1 || y > 9999) return null;
      const last = new Date(Date.UTC(2000, 0, 1));
      last.setUTCFullYear(y, m, 0); // 그 달의 마지막 날(두 자리 연도도 그대로)
      const ym = `${pad(y, 4)}-${pad(m)}`;
      return `view: schedule\nrange: ${ym}-01~${ym}-${pad(last.getUTCDate())}`;
    }
    case "dashboard_board":
      return "view: board";
    case "tag_counts":
      return "view: tags";
    case "habit_today":
      return "view: habits";
    case "routine_today":
      return "view: routines";
    default:
      return null;
  }
}

/** 본문에 넣을 마크다운. */
export const liveViewFence = (source: string) => `\`\`\`${LIVE_VIEW_LANG}\n${source}\n\`\`\``;
