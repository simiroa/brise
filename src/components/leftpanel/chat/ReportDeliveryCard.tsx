import { useState, type HTMLAttributes } from "react";
import { BrainSummaryChips } from "../../brain/BrainSummaryChips";
import { t } from "../../../i18n/t";
import type { ChatReportMeta } from "../../../plugins/pet/bridge/petChatHistory";

/** 넘긴 보고서 — 다시 펼쳐도 같은 칸이 보이도록 브라우저에 기억한다(없어도 화면은 정상). 저장 형식 = run_id 목록. */
const KEY = "chat.reportsSkipped";
const readSkipped = (): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return []; // silent-ok: 저장소를 못 읽으면 펼친 채로 보인다
  }
};
const writeSkipped = (ids: string[]) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(ids.slice(-200)));
  } catch {
    // silent-ok: 기억을 못 해도 이번 화면에서는 접힌다
  }
};

/**
 * 매일 보고서가 챗 타임라인에 답변처럼 뜨는 카드(PLAN-2026-11-09 S3) — 변경 검토 머리·보고서 모달과 같은 칩(`BrainSummaryChips`)
 * + [열기] + [넘기기]. 넘기면 한 줄로 접히고 [펼치기]로 되돌린다. 숫자는 Rust 가 배달한 `counts`(= BrainSummary) 그대로다.
 */
export function ReportDeliveryCard({ report, onOpen, intent }: { report: ChatReportMeta; onOpen: () => void; intent?: HTMLAttributes<HTMLElement> }) {
  const [skipped, setSkipped] = useState(() => readSkipped().includes(report.run_id));
  const set = (next: boolean) => {
    setSkipped(next);
    const rest = readSkipped().filter((id) => id !== report.run_id);
    writeSkipped(next ? [...rest, report.run_id] : rest);
  };
  const title = t("search.chat_report_card_title", { date: report.date });
  if (skipped) {
    return (
      <div className="chat-report-deliv is-skipped" data-testid="chat-report-card" data-skipped="true">
        <span className="chat-report-deliv__title">{title}</span>
        <button type="button" className="btn btn--sm" data-testid="chat-report-unskip" onClick={() => set(false)}>
          {t("search.chat_report_card_unskip")}
        </button>
      </div>
    );
  }
  return (
    <div className="chat-report-deliv" data-testid="chat-report-card">
      <strong className="chat-report-deliv__title">{title}</strong>
      <BrainSummaryChips summary={report.counts} testId="chat-report-chips" />
      <div className="chat-report-deliv__actions">
        <button type="button" className="btn btn--sm" data-testid="chat-report-skip" onClick={() => set(true)}>
          {t("search.chat_report_card_skip")}
        </button>
        <button type="button" className="btn btn--sm brf-deck-primary" data-testid="chat-report-open" {...intent} onClick={onOpen}>
          {t("search.chat_report_card_open")}
        </button>
      </div>
    </div>
  );
}
