import { useEffect, useMemo, useRef, useState } from "react";
import type { Attachment, Section } from "../../lib/commands.gen";
import { call, flushAll } from "../../lib/invoke";
import { t } from "../../i18n/t";
import { movePage, removePage, splitPages, type PageMode } from "../../lib/pageOps";
import { showUndoToast } from "../../lib/undo";
import { replaceSectionBody } from "../../lib/sectionWrite";
import { useNotesStore } from "../../stores/notes";
import { HtmlSandboxFrame } from "../html/HtmlSandboxFrame";
import { IconScissors, IconTrash } from "../icons";
import "./htmlAssist.css";

const THUMB_W = 96;
const A4 = { w: 794, h: 1123 };

/** 목록 한 칸 — 쪽 그림 한 쪽. html 은 그 칸만 그리는 조각. */
interface Item {
  html: string;
  title: string;
}
interface Model {
  items: Item[];
  style: string;
  w: number;
  h: number;
}

function modelOf(body: string): Model {
  const doc = new DOMParser().parseFromString(body, "text/html");
  const imgs = [...doc.querySelectorAll(".doc-pages > img, .hwp-pages > img")];
  return {
    items: imgs.map((im, i) => ({ html: `<img src="${im.getAttribute("src") ?? ""}" style="display:block;width:100%">`, title: t("htmlTools.page_n", { n: i + 1 }) })),
    style: "",
    w: A4.w,
    h: A4.h,
  };
}

/** 보일 때만 true — 한 번 보이면 유지(스크롤마다 iframe 을 다시 만들지 않는다). IntersectionObserver 가 없으면(jsdom) 끝내 false. */
function useSeen<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || seen || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && setSeen(true), { rootMargin: "120px" });
    io.observe(el);
    return () => io.disconnect();
  }, [seen]);
  return [ref, seen] as const;
}

function Thumb({ model, index, attachments, noteId }: { model: Model; index: number; attachments: readonly Attachment[]; noteId?: string }) {
  const [ref, seen] = useSeen<HTMLSpanElement>();
  const scale = THUMB_W / model.w;
  return (
    <span ref={ref} className="slide-thumb__img" style={{ width: THUMB_W, height: Math.round(model.h * scale) }} aria-hidden>
      {seen && (
        <span style={{ display: "block", width: model.w, height: model.h, transform: `scale(${scale})`, transformOrigin: "top left" }}>
          <HtmlSandboxFrame html={model.style + model.items[index].html} attachments={attachments} noteId={noteId} designSize={{ w: model.w, h: model.h }} />
        </span>
      )}
    </span>
  );
}

/**
 * 쪽 목록 — 쪽 그림 섹션의 쪽을 썸네일 + 번호 + 제목으로. 끌어서 순서 바꾸기,
 * 행 오른쪽의 가위(여기서부터 새 섹션으로 분리)와 휴지통(삭제). 바꾼 뒤엔 되돌리기 토스트. 마지막 하나는 지우지 않는다.
 * 썸네일은 보일 때만 그린다.
 */
export function PageThumbList({ sectionId, mode, body, attachments, noteId }: { sectionId: string; mode: PageMode; body: string; attachments: readonly Attachment[]; noteId?: string }) {
  const model = useMemo(() => modelOf(body), [body]);
  const [drag, setDrag] = useState<{ from: number; over: number | null } | null>(null);
  if (model.items.length === 0) return null;
  const total = model.items.length;

  const run = async (label: string, next: string | null, afterUndo?: () => Promise<void>) => {
    if (next === null || next === body) return;
    try {
      await flushAll();
      await replaceSectionBody(sectionId, next);
      showUndoToast(label, () => {
        void (async () => {
          try {
            await replaceSectionBody(sectionId, body);
            await afterUndo?.();
          } catch {
            // silent-ok: call() 이 실패 토스트를 이미 띄웠다.
          }
        })();
      });
    } catch {
      // silent-ok: call() 이 실패 토스트를 이미 띄웠다.
    }
  };
  const onSplit = async (at: number) => {
    const r = splitPages(body, mode, at);
    const sec = useNotesStore.getState().activeNote?.sections.find((s) => s.id === sectionId);
    if (!r || !sec || !noteId) return;
    let created: Section | null = null;
    try {
      await flushAll();
      created = await call<Section>("section_create_with_body", { note_id: noteId, name: `${sec.name} (2)`, body_md: r.tail, kind: "page" });
      await replaceSectionBody(sectionId, r.head);
    } catch {
      return; // call() 이 토스트 — 일부만 됐으면(만들고 쓰기 실패) 새 섹션은 남는다(내용이 복사본이라 잃는 것은 없다).
    }
    const made = created;
    showUndoToast(t("htmlTools.pages_split", { n: total - at }), () => {
      void (async () => {
        try {
          await replaceSectionBody(sectionId, body);
          await call("section_delete", { id: made.id });
          await useNotesStore.getState().reloadActive();
        } catch {
          // silent-ok: call() 이 실패 토스트를 이미 띄웠다.
        }
      })();
    });
  };

  return (
    <ol className="slide-thumbs" data-testid="html-assist-slides">
      {model.items.slice(0, 200).map((s, i) => (
        <li
            key={i}
            className="slide-thumb-row"
            data-drop={drag && drag.over === i && drag.from !== i ? "true" : undefined}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("text/plain", String(i));
              setDrag({ from: i, over: null });
            }}
            onDragOver={(e) => {
              if (!drag) return;
              e.preventDefault();
              if (drag.over !== i) setDrag({ ...drag, over: i });
            }}
            onDrop={(e) => {
              e.preventDefault();
              const from = drag?.from;
              setDrag(null);
              if (from != null) void run(t("htmlTools.pages_moved"), movePage(body, mode, from, i));
            }}
            onDragEnd={() => setDrag(null)}
          >
            <button
              type="button"
              className="slide-thumb"
              data-testid={`html-assist-slide-${i}`}
              onKeyDown={(e) => {
                // Alt+↑/↓ — 끌지 않고도 순서를 바꾼다(키보드).
                if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
                e.preventDefault();
                void run(t("htmlTools.pages_moved"), movePage(body, mode, i, i + (e.key === "ArrowUp" ? -1 : 1)));
              }}
            >
              <Thumb model={model} index={i} attachments={attachments} noteId={noteId} />
              <span className="slide-thumb__no">{i + 1}</span>
              <span className="slide-thumb__text">
                <span className="slide-thumb__title">{s.title}</span>
              </span>
            </button>
            <span className="slide-thumb__acts">
              <button type="button" className="slide-thumb__act" data-testid={`page-split-${i}`} title={t("htmlTools.page_split")} aria-label={t("htmlTools.page_split")} disabled={i === 0} onClick={() => void onSplit(i)}>
                <IconScissors size={13} />
              </button>
              <button type="button" className="slide-thumb__act" data-testid={`page-remove-${i}`} title={t("htmlTools.page_remove")} aria-label={t("htmlTools.page_remove")} disabled={total < 2} onClick={() => void run(t("htmlTools.pages_removed"), removePage(body, mode, i))}>
                <IconTrash size={13} />
              </button>
            </span>
          </li>
      ))}
    </ol>
  );
}
