// 포인트(= 북마크, 내부 kind='bookmark') — 노트 안 한 지점에 이름을 붙인 첨부. url = "<section_id>#<anchor>".
// 앵커(PLAN-2026-12-07-points P1): 글·시트·관계도는 `pt-<안정 id>` — 위치는 **섹션 본문 안**에 산다(글 data-point 마크 ·
// SheetDoc.points · DiagramV2.points)라 undo·동기화·가져오기·구조 편집을 따라 움직이고, 지워지면 "끊어짐"(+ 마지막 값)이다.
// 페이지는 옛 그대로 "b-<bid>~N"·"h-N"(라이브 데이터 종류가 아니라 여기선 투자하지 않는다).
// 이 파일이 포인트의 **단일 관문**이다: 만들기(createPoint) · 풀기(resolvePoint, 종류별 순수 함수) · 열기(openBookmark).
import type { Attachment, NoteDetail } from "./commands.gen";
import { call, emitNotice, flushAll } from "./invoke";
import { navigateToSection } from "./presetBridge";
import { requestAnchorGoto } from "../components/html/htmlSectionEvents";
import { dropDiagramPoint } from "../components/diagram/model";
import { t } from "../i18n/t";
import { randomId } from "./ids";
import { isSectionGated } from "./sectionTokens";
import { madePointsOf } from "./notePoints";
import { unwrapPointSpan } from "./mdSerialize";
import { pinHighlightInBody } from "./mdHighlights";
import { dropSheetPoint } from "./sheet/points";
import { pointIdOf, resolvePoint } from "./pointResolve";
import { loadDbSections } from "./noteDbSections";
import { isNoteContentLocked, useNotesStore } from "../stores/notes";

/** 페이지 제목 앵커 "h-N" — 페이지만 쓴다(글의 h-N 은 폐기). */
export const headingAnchor = (i: number) => `h-${i}`;

export { pointIdOf } from "./pointResolve";
export const pointAnchor = (id: string) => `pt-${id}`;
/** 짧은 안정 id(8자) — repo 의 randomId 꼬리(UUID 끝 8자리, 폴백도 난수 꼬리). */
export const newPointId = (): string => randomId().replace(/-/g, "").slice(-8);

export function parseBookmark(a: Pick<Attachment, "kind" | "url">): { sectionId: string; anchor: string } | null {
  if (a.kind !== "bookmark" || !a.url) return null;
  const k = a.url.indexOf("#");
  return k > 0 ? { sectionId: a.url.slice(0, k), anchor: a.url.slice(k + 1) } : null;
}

export const findBookmark = (attachments: readonly Attachment[] | undefined, sectionId: string, anchor: string) =>
  madePointsOf(attachments).find((a) => a.url === `${sectionId}#${anchor}`);

/** 페이지 앵커(b-/h-) 북마크 추가 — 포인트가 아닌 종류. call() 은 토스트 뒤 다시 throw 한다 — 호출자가 잡는다(함정 8). */
export async function addBookmark(noteId: string, sectionId: string, anchor: string, name: string): Promise<void> {
  await flushAll();
  await call("attachment_add_bookmark", { note_id: noteId, section_id: sectionId, anchor, name });
  await useNotesStore.getState().reloadActive();
}

/**
 * 포인트 만들기 — 모든 진입점(글 선택·시트 셀·관계도 노드)이 지나는 한 곳.
 * ① 새 안정 id 를 만들고 ② `write(id)` 가 **그 섹션 자신의 관문**으로 본문에 위치를 적는다(글: 마크, 시트: points, 관계도: points) —
 * 쓴 id 를 돌려준다(같은 셀·노드에 이미 포인트가 있으면 그 id 를 이어 써 중복을 안 만든다), 못 썼으면 false —
 * ③ 본문을 저장한 뒤 첨부 행을 만든다(url "<section_id>#pt-<id>", name = 라벨). 쓰기가 막히면(내용 잠금 등) 첨부를 만들지 않는다.
 * ponytail: ③ 이 실패하면 본문에 위치 기록만 남는다(해로운 건 없다 — 첨부 행이 없어 목록엔 안 나온다). 정리는 목록 웨이브에서.
 */
export async function createPoint(
  noteId: string,
  sectionId: string,
  label: string,
  write: (id: string) => false | string | Promise<false | string>,
): Promise<boolean> {
  const id = await write(newPointId());
  if (!id) return false;
  await flushAll(); // write 가 적은 위치가 충돌에 걸렸으면 첨부 행을 만들지 않는다
  if (saveBlocked(sectionId)) return false;
  await addBookmark(noteId, sectionId, pointAnchor(id), label.trim().slice(0, 80) || t("points.default_label"));
  return true;
}

export { resolvePoint } from "./pointResolve";

/** 충돌·사라짐으로 저장이 막힌 섹션이면 알리고 true. 게이트에 쓰면 내 충돌 본문이 DB 본문 기반의 것으로 바뀌므로 아예 보내지 않는다. */
function saveBlocked(sectionId: string): boolean {
  if (!isSectionGated(sectionId)) return false;
  emitNotice(t("points.save_blocked"));
  return true;
}

/**
 * 섹션 본문을 문자열로 고쳐 쓴다(열려 있지 않은 섹션도) — 포인트 정리·형광펜 고정이 지나는 한 곳.
 * flushAll 로 타이핑 중인 본문을 먼저 올리고, 스토어 사본은 낡을 수 있어(함정 4) note_get 으로 DB 본문을 읽는다.
 * 쓰기는 스토어의 updateSectionBody(토큰·충돌 게이트) → reloadActive({rewritten}) 가 열린 에디터를 다시 칠한다.
 * fn 이 null 이거나 같은 본문이면 쓰지 않고 "unchanged". 내용 잠금·충돌 게이트·저장 실패는 알리고 "failed" — 호출자는 첨부 행을 건드리지 않는다.
 */
async function patchSectionBody(noteId: string, sectionId: string, fn: (body: string, kind: string) => string | null): Promise<"written" | "unchanged" | "failed"> {
  await flushAll();
  const detail = await call<NoteDetail>("note_get", { id: noteId });
  const sec = detail.sections.find((s) => s.id === sectionId);
  const next = sec ? fn(sec.body_md, sec.kind) : null;
  if (!sec || next === null || next === sec.body_md) return "unchanged";
  if (isNoteContentLocked(noteId)) {
    emitNotice(t("editor.content_locked_tooltip"));
    return "failed";
  }
  if (saveBlocked(sectionId)) return "failed";
  if ((await useNotesStore.getState().updateSectionBody(sectionId, next)) !== "saved") {
    emitNotice(t("points.save_blocked"));
    return "failed";
  }
  await useNotesStore.getState().reloadActive({ rewritten: [sectionId] });
  return "written";
}

/** 종류별로 본문의 위치 기록만 지운다 — 글: span 을 벗겨 글은 남김 · 시트·관계도: points 항목 삭제. 그 밖(페이지)은 본문에 기록이 없다. */
const dropLocator = (kind: string, body: string, id: string): string | null =>
  kind === "text" ? unwrapPointSpan(body, id) : kind === "sheet" ? dropSheetPoint(body, id) : kind === "diagram" ? dropDiagramPoint(body, id) : null;

/** 포인트·북마크 첨부 지우기. 포인트면 본문의 위치 기록도 같이 정리한다(끊어진 것·섹션이 없는 것은 첨부 행만). call() 은 던진다 — 호출자가 잡는다. */
export async function removeBookmark(a: Pick<Attachment, "id" | "kind" | "url">): Promise<void> {
  const p = parseBookmark(a);
  const pid = p && pointIdOf(p.anchor);
  const noteId = useNotesStore.getState().activeNote?.note.id;
  if (p && pid && noteId && (await patchSectionBody(noteId, p.sectionId, (body, kind) => dropLocator(kind, body, pid))) === "failed") return;
  await call("attachment_remove", { id: a.id });
  await useNotesStore.getState().reloadActive();
}

/** 형광펜(index 번째)을 포인트로 고정 — 본문에서 data-point span 으로 감싸 id 를 주고 첨부 행을 만든다(createPoint 한 길). */
export const pinHighlight = (noteId: string, sectionId: string, index: number, label: string): Promise<boolean> =>
  createPoint(noteId, sectionId, label, async (id) => ((await patchSectionBody(noteId, sectionId, (body) => pinHighlightInBody(body, index, id))) === "written" ? id : false));

/** 형광펜(그 섹션 안 index 번째)으로 — 앵커 "hl-<N>" 은 목록이 모은 순서와 같은 문서 순서다(pointMark.gotoMdAnchor). 목록 파생값이라 끊어짐이 없다. */
export async function jumpHighlight(sectionId: string, index: number): Promise<void> {
  requestAnchorGoto(sectionId, `hl-${index}`);
  await navigateToSection(sectionId);
}

/** 그 섹션으로 가서(탭 전환) 지점으로 — 섹션이 뜨면 대기 값을 받아 간다. 끊어진 포인트는 가지 않고 알린다. */
export async function openBookmark(a: Pick<Attachment, "kind" | "url" | "name">): Promise<void> {
  const p = parseBookmark(a);
  if (!p) return;
  const note = useNotesStore.getState().activeNote;
  if (pointIdOf(p.anchor) && note) {
    // 판정은 DB 본문으로 — 스토어 사본은 낡을 수 있다(함정 4). flush 뒤 읽고, 못 읽으면 사본으로.
    const sections = (await loadDbSections(note.note.id, { flush: true })) ?? note.sections;
    const r = resolvePoint(sections.find((s) => s.id === p.sectionId), p.anchor, a.name ?? "");
    if (r.status === "broken") {
      emitNotice(t("points.broken", { value: r.value }));
      return;
    }
  }
  requestAnchorGoto(p.sectionId, p.anchor);
  await navigateToSection(p.sectionId);
}
