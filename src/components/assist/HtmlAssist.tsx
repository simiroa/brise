import type { AskAiTarget } from "../AskAiModal";
import { t } from "../../i18n/t";
import { IconCode, IconLayoutDashboard, IconSparkles } from "../icons";
import "../../i18n/lazyNamespaces";
import { HTML_TEMPLATES } from "../html/templates";
import { applyHtmlTemplate } from "../html/templates/apply";
import { AssistRow } from "../presets/AssistRow";
import { requestHtmlCodeMode, useActiveHtmlId } from "../html/htmlSectionEvents";
import { buildSectionAskAiTarget, getActiveSectionContext } from "./rows";
import { MutedFormatHeader } from "./AssistPanel";
import { useNotesStore } from "../../stores/notes";
import { onePageReport, sheetFacts } from "./blockTemplates";
import { PageThumbList } from "./PageThumbs";
import { pageModeOf } from "../../lib/pageOps";
import { PointList } from "./PointList";
import { replaceSectionBody } from "../../lib/sectionWrite";
import "./htmlAssist.css";

async function writePage(sectionId: string, body: string): Promise<void> {
  try {
    await replaceSectionBody(sectionId, body);
  } catch {
    // silent-ok: call() 이 실패 토스트를 이미 띄웠고 DB 는 그대로라 되돌릴 것이 없다.
  }
}

const EXAMPLE_KEYS = ["presets.html_example_report", "presets.html_example_todo", "presets.html_example_intro"] as const;

/**
 * HTML 계열 섹션(페이지) 어시스트 — 시작 모드(빈 섹션)는 "무엇을 만들까요?" + 예시 + 코드 붙여넣기,
 * 작업 모드는 수정 요청 한 행. 입력창을 패널에 따로 두지 않고 기존 AI 모달(AskAiModal)을 연다 — 호출 관문·결과 검토(diff)·되돌리기가
 * 한 길이다(PLAN-2026-12-04-section-kinds-split §4.8). 쪽 그림 섹션(예전 가져오기)은 쪽 목록을 더 보인다.
 */
export function HtmlAssist({ blank, setAskAiTarget }: { blank: boolean; setAskAiTarget: (target: AskAiTarget) => void }) {
  const open = (prompt?: string) => setAskAiTarget(buildSectionAskAiTarget(getActiveSectionContext(), "page", prompt));
  const sections = useNotesStore((s) => s.activeNote?.sections);
  const attachments = useNotesStore((s) => s.activeNote?.attachments) ?? [];
  const noteId = useNotesStore((s) => s.activeNote?.note.id);
  const activeId = useActiveHtmlId((s) => s.id);
  // K6 프리셋(AI 없이) — 이 노트의 시트마다 "한 장 보고서" 한 줄. 값은 데이터 블록이라 시트가 바뀌면 열 때마다 따라온다.
  const sheets = (blank ? (sections ?? []).filter((s) => s.kind === "sheet") : [])
    .map((s) => ({ s, facts: sheetFacts(s.body_md) }))
    .filter((x) => x.facts)
    .slice(0, 3);
  const icon = <IconSparkles size={15} strokeWidth={1.8} style={{ color: "var(--accent)", flex: "none" }} />;

  if (!blank) {
    const sec = (activeId ? sections?.find((s) => s.id === activeId) : undefined) ?? getActiveSectionContext().sec;
    return (
      <div className="assist-list" style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }} data-testid="html-assist-work">
        <AssistRow testid="html-assist-edit" icon={icon} label={t("presets.html_work_ai")} onClick={() => open()} />
        <PointList />
        {sec && pageModeOf(sec.kind, sec.body_md) && (
          <>
            <hr className="assist-divider" />
            <PageThumbList sectionId={sec.id} mode={pageModeOf(sec.kind, sec.body_md)!} body={sec.body_md} attachments={attachments} noteId={noteId} />
          </>
        )}
      </div>
    );
  }
  return (
    <div className="assist-list" style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }} data-testid="html-assist-start">
      <MutedFormatHeader label={t("presets.html_start_title")} />
      <AssistRow testid="html-assist-create" icon={icon} label={t("presets.html_start_ai")} onClick={() => open()} />
      {EXAMPLE_KEYS.map((key) => (
        <AssistRow key={key} testid={`html-assist-${key.split("_").pop()}`} icon={icon} label={t(key)} indent onClick={() => open(t(key))} />
      ))}
      {sheets.map(({ s, facts }) => (
        <AssistRow
          key={s.id}
          testid={`html-assist-report-${s.id}`}
          icon={icon}
          label={t("presets.html_report_from_sheet", { name: s.name })}
          indent
          onClick={() => {
            const secId = getActiveSectionContext().sec?.id;
            if (secId && facts) void writePage(secId, onePageReport(s, facts));
          }}
        />
      ))}
      <MutedFormatHeader label={t("htmlTools.start_templates")} />
      {HTML_TEMPLATES.map((tpl) => (
        <AssistRow
          key={tpl.id}
          testid={`html-assist-tpl-${tpl.id}`}
          icon={<IconLayoutDashboard size={15} strokeWidth={1.8} style={{ color: "var(--accent)", flex: "none" }} />}
          label={t(tpl.nameKey)}
          onClick={() => {
            const secId = getActiveSectionContext().sec?.id;
            if (secId) void applyHtmlTemplate(secId, tpl);
          }}
        />
      ))}
      <AssistRow
        testid="html-assist-paste"
        icon={<IconCode size={15} strokeWidth={1.8} style={{ color: "var(--accent)", flex: "none" }} />}
        label={t("presets.html_paste_code")}
        onClick={() => requestHtmlCodeMode(getActiveSectionContext().sec?.id ?? "")}
      />
    </div>
  );
}
