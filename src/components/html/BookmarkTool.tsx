import { useEffect } from "react";
import { t } from "../../i18n/t";
import type { Attachment } from "../../lib/commands.gen";
import { addBookmark, headingAnchor, removeBookmark } from "../../lib/bookmarks";
import { parseHtmlAnchor } from "../../lib/htmlAnchors";
import { useNotesStore } from "../../stores/notes";
import { ToolbarButton } from "../common/toolbar";
import { IconPin } from "../icons";
import { onAnchorGoto } from "./htmlSectionEvents";

/** 이동한 곳을 잠깐 노랗게 — 어디로 왔는지 보이게(iframe 안이라 앱 토큰을 못 쓴다). */
export function flash(el: Element): void {
  (el as HTMLElement).animate?.([{ backgroundColor: "Mark" }, { backgroundColor: "transparent" }], { duration: 1800 });
}

/** 페이지 — "b-<bid>~N"(data-bid 우선, 없으면 N번째 제목)·"h-N" 앵커로 스크롤. iframe 이 아직 안 그려졌을 수 있어 몇 번 다시 시도한다. */
export function useHeadingAnchor(sectionId: string, getDoc: () => Document | null): void {
  useEffect(() => {
    let timer = 0;
    const off = onAnchorGoto(sectionId, (anchor) => {
      const p = parseHtmlAnchor(anchor);
      if (!p) return;
      let tries = 0;
      const go = () => {
        const doc = getDoc();
        let found = false;
        if (doc) {
          const el = (p.bid ? doc.querySelector(`[data-bid="${p.bid}"]`) : null) ?? doc.querySelectorAll("h1,h2,h3")[p.index];
          if (el) {
            el.scrollIntoView({ block: "start", behavior: "smooth" });
            flash(el);
            found = true;
          }
        }
        if (!found && ++tries < 8) timer = window.setTimeout(go, 150);
      };
      go();
    });
    return () => {
      off();
      window.clearTimeout(timer);
    };
  }, [sectionId, getDoc]);
}

/** 지금 화면 맨 위에 걸린 제목 — 맨 위 근처의 마지막 h1~h3(없으면 첫 제목). 부모 스크롤 칸 기준이라 iframe 자체 위치를 더한다. */
function currentHeading(frame: HTMLIFrameElement | null | undefined, scroller: HTMLElement | null): { anchor: string; name: string; index: number } | null {
  const doc = frame?.contentDocument;
  const heads = doc ? [...doc.querySelectorAll("h1,h2,h3")] : [];
  if (!frame || !scroller || !heads.length) return null;
  const top = scroller.getBoundingClientRect().top + 8;
  const fTop = frame.getBoundingClientRect().top;
  let at = 0;
  heads.forEach((h, i) => {
    if (fTop + h.getBoundingClientRect().top <= top) at = i;
  });
  return { anchor: headingAnchor(at), name: (heads[at].textContent ?? "").trim().slice(0, 80) || `#${at + 1}`, index: at };
}

/** 페이지의 북마크 지점 — 화면 맨 위에 걸린 제목. plant 가 있으면 제목에 data-bid 를 심고 안정 앵커를 쓴다. */
export function frameBookmarkTarget(
  frame: HTMLIFrameElement | null | undefined,
  scroller: HTMLElement | null,
  plant?: (headingIndex: number) => string | null,
): { anchor: string; name: string } | null {
  const h = currentHeading(frame, scroller);
  return h ? { anchor: plant?.(h.index) ?? h.anchor, name: h.name } : null;
}

/** 페이지 북마크 추가 — 포인트가 아닌 종류(b-/h-)라 lib/bookmarks.ts 의 addBookmark 를 그대로 쓴다. call() 의 거절은 던진다. */
export async function addFrameBookmark(sectionId: string, ...args: Parameters<typeof frameBookmarkTarget>): Promise<void> {
  const noteId = useNotesStore.getState().activeNote?.note.id;
  const p = frameBookmarkTarget(...args);
  if (noteId && p) await addBookmark(noteId, sectionId, p.anchor, p.name);
}

/** 도구줄 북마크 버튼 — 이미 찍힌 게 있으면(here) 켜 두고 누르면 지운다, 없으면 onAdd 가 만든다. 무엇을 어떻게 만드는지는 부르는 쪽(종류별 관문)이 안다. */
export function BookmarkTool({ here, onAdd }: { here?: Attachment; onAdd: () => Promise<unknown> | unknown }) {
  const onClick = async () => {
    try {
      if (here) await removeBookmark(here);
      else await onAdd();
    } catch {
      // silent-ok: call() 이 실패 토스트를 이미 띄웠고 서버 상태는 그대로다.
    }
  };
  const label = here ? t("points.remove") : t("points.add");
  return (
    <ToolbarButton active={!!here} data-testid="html-tool-bookmark" title={label} aria-label={label} onClick={() => void onClick()}>
      <IconPin size={14} />
    </ToolbarButton>
  );
}
