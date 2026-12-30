/**
 * 검사 "고칠 것" 목록(시안 alt-j) — 카드 아래와 ✎ 모달의 검사 칸이 같이 쓴다.
 * 한 목록을 줄 순서로: ● = 고쳐야 저장 · ○ = 알아만 두기. 등급 이름표·색 알약은 없고, 개수는 머리줄 알약에만.
 * `collapsed` = AI 제안·질문 패널이 열려 있는 동안 목록은 한 줄로 접고 [목록 보기] 로 펼친다.
 */
import { useState } from "react";
import { t } from "../../i18n/t";
import type { CheckIssue } from "../../lib/commands.gen";
import type { CheckRow } from "./checkModel";
import "./checkList.css";

export function CheckList({
  rows,
  collapsed = false,
  okText,
  onFix,
  fixable = [],
  onGo,
  testId = "check-list",
}: {
  rows: CheckRow[];
  collapsed?: boolean;
  /** 문제가 없고 통과했을 때 한 줄. */
  okText?: string;
  onFix?: (i: CheckIssue) => void;
  /** 줄 번호를 누르면 그 줄로(1 = 언제 줄). */
  onGo?: (line: number) => void;
  /** [고치기] 를 다는 코드. */
  fixable?: readonly string[];
  testId?: string;
}) {
  const [showAll, setShowAll] = useState(false);
  if (rows.length === 0) return okText ? <div className="ckl__ok" data-testid={`${testId}-ok`}>{okText}</div> : null;
  if (collapsed && !showAll) {
    return (
      <div className="ckl__fold" data-testid={`${testId}-fold`}>
        {t("roles.ckl_folded", { n: rows.length })}
        <button type="button" className="btn btn--sm" onClick={() => setShowAll(true)}>
          {t("roles.ckl_show")}
        </button>
      </div>
    );
  }
  return (
    <>
      <ul className="ckl" data-testid={testId}>
        {rows.map((r) => (
          <li key={r.key} data-code={r.issue?.code} data-blocking={r.blocking || undefined}>
            {onGo && r.line ? (
              <button type="button" className={`ckl__n ckl__go${r.blocking ? " ckl__n--bad" : ""}`} data-testid="ckl-go" onClick={() => onGo(Number(r.line))}>
                {r.line}
              </button>
            ) : (
              <span className={`ckl__n${r.blocking ? " ckl__n--bad" : ""}`}>{r.line || ""}</span>
            )}
            <span className={`ckl__dot${r.blocking ? "" : " ckl__dot--note"}`} title={t(r.blocking ? "roles.ckl_blocks" : "roles.ckl_note")} aria-label={t(r.blocking ? "roles.ckl_blocks" : "roles.ckl_note")} role="img">
              {r.blocking ? "●" : "○"}
            </span>
            <span className="ckl__tx">{r.text}</span>
            {onFix && r.issue?.step_id && fixable.includes(r.issue.code) && (
              <button type="button" className="ckl__fix" data-testid="detail-fix" onClick={() => onFix(r.issue!)}>
                {t("roles.ck_fix_input")}
              </button>
            )}
          </li>
        ))}
      </ul>
      {collapsed && (
        <button type="button" className="btn btn--sm" onClick={() => setShowAll(false)}>
          {t("roles.ckl_hide")}
        </button>
      )}
    </>
  );
}
