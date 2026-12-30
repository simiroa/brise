import type { ReactNode } from "react";
import { t } from "../../i18n/t";
import "../../i18n/lazyNamespaces";
import { IconCode, IconFileImport, IconSparkles } from "../icons";
import { useNotesStore } from "../../stores/notes";
import { applyHtmlTemplate } from "./templates/apply";
import { HTML_TEMPLATES, type HtmlTemplate } from "./templates";
import { pickAndImportInto } from "./HtmlTools";
import { requestHtmlAskAi } from "./htmlSectionEvents";

/** 템플릿마다 작은 미리 그림 — 앱 색 변수만 쓰는 도형(밝은/어두운 화면 모두). 본문 템플릿의 뼈대를 줄인 모양이다. */
function Thumb({ id }: { id: HtmlTemplate["id"] }) {
  const line = (x: number, y: number, w: number, key: string) => <rect key={key} x={x} y={y} width={w} height="3" rx="1.5" className="html-start__ink" />;
  const box = (x: number, y: number, w: number, h: number, key: string) => <rect key={key} x={x} y={y} width={w} height={h} rx="3" className="html-start__box" />;
  let shapes: ReactNode;
  switch (id) {
    case "compare":
      shapes = [line(6, 7, 30, "t"), box(6, 16, 68, 10, "h"), line(10, 33, 60, "a"), line(10, 41, 60, "b"), line(10, 49, 60, "c")];
      break;
    case "report":
      shapes = [line(6, 7, 34, "t"), box(6, 15, 68, 12, "s"), line(6, 33, 68, "a"), line(6, 40, 60, "b"), line(6, 47, 64, "c")];
      break;
    case "mockup":
      shapes = [box(4, 5, 72, 8, "bar"), box(4, 17, 16, 38, "side"), box(24, 17, 24, 16, "c1"), box(52, 17, 24, 16, "c2"), box(24, 37, 24, 16, "c3"), box(52, 37, 24, 16, "c4")];
      break;
    case "intro":
      shapes = [line(18, 9, 44, "t"), line(26, 17, 28, "l"), box(31, 25, 18, 6, "btn"), box(5, 38, 21, 16, "k1"), box(29, 38, 21, 16, "k2"), box(53, 38, 21, 16, "k3")];
      break;
    case "timeline":
      shapes = [6, 18, 30, 42].map((y, i) => (
        <g key={y}>
          <circle cx="10" cy={y + 2} r="2.6" className="html-start__dot" />
          {line(18, y, 40 - i * 4, `a${y}`)}
          {line(18, y + 6, 26, `b${y}`)}
        </g>
      ));
      break;
    default:
      shapes = [0, 1, 2, 3, 4, 5].map((i) => box(5 + (i % 3) * 25, 8 + Math.floor(i / 3) * 23, 22, 19, `c${i}`));
  }
  return (
    <svg className="html-start__thumb" viewBox="0 0 80 60" aria-hidden="true">
      {shapes}
    </svg>
  );
}

/** 빈 페이지 섹션의 시작 화면 — 템플릿 6개(AI 없이 바로 들어간다) + 다른 시작 방법 3개(폰은 파일 가져오기 없음). */
export function HtmlStartScreen({ sectionId, touch = false, onPaste }: { sectionId: string; touch?: boolean; onPaste: () => void }) {
  const noteId = useNotesStore((s) => s.activeNote?.note.id);
  return (
    <div className="html-start" data-testid="html-section-empty">
      <h2 className="html-start__title">{t("htmlTools.start_title")}</h2>
      <p className="html-start__sub">{t("htmlTools.start_sub")}</p>
      <div className="html-start__grid" role="group" aria-label={t("htmlTools.start_templates")}>
        {HTML_TEMPLATES.map((tpl) => (
          <button key={tpl.id} type="button" className="html-start__tpl" data-testid={`html-start-tpl-${tpl.id}`} onClick={() => void applyHtmlTemplate(sectionId, tpl)}>
            <Thumb id={tpl.id} />
            <span className="html-start__name">{t(tpl.nameKey)}</span>
            <span className="html-start__desc">{t(tpl.descKey)}</span>
          </button>
        ))}
      </div>
      <div className="html-start__others" role="group" aria-label={t("htmlTools.start_others")}>
        {!touch && (
          <button type="button" className="html-start__other" data-testid="html-start-import" onClick={() => noteId && void pickAndImportInto(noteId, sectionId, ["html", "htm"])}>
            <IconFileImport size={14} />
            {t("htmlTools.start_import")}
          </button>
        )}
        <button type="button" className="html-start__other" data-testid="html-start-ai" onClick={() => requestHtmlAskAi(sectionId)}>
          <IconSparkles size={14} />
          {t("htmlTools.start_ai")}
        </button>
        {!touch && (
          <button type="button" className="html-start__other" data-testid="html-start-paste" onClick={onPaste}>
            <IconCode size={14} />
            {t("htmlTools.start_paste")}
          </button>
        )}
      </div>
    </div>
  );
}
