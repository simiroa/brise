/**
 * W6 질문 단계 UI (`brain_card_refine` 의 `questions` 최대 3개, 13종 `Q-*` 프리셋).
 *
 * - 한 번에 하나씩 `n / m` 진행 표시 + 점 + 이전/건너뛰기.
 * - `option.loop_warning === true` 면 `⚠` 경고 표식을 붙인다.
 * - 보기를 누르면 검증된 `option.text` 로 줄을 바꾼 뒤 다음 질문으로 넘어가고, `option.text === null`(빠져나갈 보기)은 원문 유지로 넘긴다.
 * - 키보드: 질문이 뜨면(그리고 넘어갈 때마다) 기본 보기에 포커스 — 숫자 1~9 로 보기, Alt+← 이전 질문, Esc 건너뛰기.
 *   줄 에디터에서 치던 숫자("3줄로")와 섞이지 않게 숫자 키는 이 칸에 포커스가 있을 때만 받는다.
 */
import { useEffect, useRef, type KeyboardEvent } from "react";
import { t } from "../../i18n/t";
import type { BrainRefineOption, BrainRefineQuestion } from "../../lib/commands.gen";

interface Props {
  questions: BrainRefineQuestion[];
  index: number;
  busy?: boolean;
  onIndexChange: (next: number) => void;
  onPickOption: (question: BrainRefineQuestion, option: BrainRefineOption) => void;
  onDismiss: () => void;
  /** 질문의 줄 참조(`t` · 단계 번호 · `n`) → 그 줄 글. 없으면 줄 칸을 숨긴다(참조 코드 "1" 을 그대로 보이지 않는다, 2026-11-17 감사 4d). */
  lineText?: (ref: string) => string;
  /** 보기가 없는 질문 — [그 줄 고치기] 로 그 줄에 커서를 둔다(건너뛰기만 남지 않게). */
  onGoLine?: (ref: string) => void;
}

export function RefineQuestionPanel({
  questions,
  index,
  busy = false,
  onIndexChange,
  onPickOption,
  onDismiss,
  lineText,
  onGoLine,
}: Props) {
  const box = useRef<HTMLElement>(null);
  const clamped = Math.max(0, Math.min(index, questions.length - 1));
  const q = questions[clamped];
  // 질문이 뜨거나 넘어가면 기본 보기(없으면 첫 보기)에 포커스 — 키보드만으로 답한다.
  useEffect(() => {
    if (!q) return;
    const opts = box.current?.querySelectorAll<HTMLButtonElement>('[data-testid="refine-question-option"]');
    (opts?.[q.default ?? 0] ?? opts?.[0])?.focus();
  }, [q, clamped]);
  if (!q) return null;

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (busy || e.nativeEvent.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation(); // 모달까지 닫지 않는다
      onDismiss();
    } else if (e.altKey && e.key === "ArrowLeft" && clamped > 0) {
      e.preventDefault();
      onIndexChange(clamped - 1);
    } else if (!e.altKey && !e.ctrlKey && !e.metaKey && /^[1-9]$/.test(e.key)) {
      const opt = q.options[Number(e.key) - 1];
      if (opt) {
        e.preventDefault();
        onPickOption(q, opt);
      }
    }
  };

  return (
    <section ref={box} className="dm__qbox" data-testid="refine-questions" aria-label={t("roles.q_title")} onKeyDown={onKeyDown}>
      <div className="dm__qhead">
        <span className="dm__qprog" data-testid="refine-question-progress">
          {t("roles.q_progress", { n: clamped + 1, total: questions.length })}
        </span>
        <span className="dm__qdots" aria-hidden="true">
          {questions.map((_, i) => (
            <span key={i} className={`dm__qdot${i === clamped ? " dm__qdot--on" : ""}`} />
          ))}
        </span>
        <span className="dm__sp" />
        {clamped > 0 && (
          <button
            type="button"
            className="btn btn--sm"
            data-testid="refine-question-prev"
            disabled={busy}
            onClick={() => onIndexChange(clamped - 1)}
          >
            {t("roles.q_prev")}
          </button>
        )}
        <button
          type="button"
          className="btn btn--sm"
          data-testid="refine-question-dismiss"
          disabled={busy}
          onClick={onDismiss}
        >
          {t("roles.q_skip")}
        </button>
      </div>
      {q.line && lineText?.(q.line) && (
        <div className="dm__qline" data-testid="refine-question-line">
          {lineText(q.line)}
        </div>
      )}
      <p className="dm__qask" data-testid="refine-question-ask">
        {q.ask}
      </p>
      <div className="dm__qopts">
        {q.options.length === 0 && q.line && onGoLine && (
          <button type="button" className="dm__qopt dm__qopt--def" data-testid="refine-question-go-line" disabled={busy} onClick={() => onGoLine(q.line)}>
            <span className="dm__qopt-lbl">{t("roles.q_go_line")}</span>
          </button>
        )}
        {q.options.map((opt, idx) => (
          <button
            key={`${q.kind}:${idx}`}
            type="button"
            className={`dm__qopt${q.default === idx ? " dm__qopt--def" : ""}`}
            data-testid="refine-question-option"
            disabled={busy}
            onClick={() => onPickOption(q, opt)}
          >
            <span className="dm__qopt-lbl">
              {idx < 9 && (
                <kbd className="dm__qkey" aria-hidden="true">
                  {idx + 1}
                </kbd>
              )}
              {opt.loop_warning && (
                <span className="dm__qwarn" data-testid="question-loop-warning" title={t("roles.q_loop_warn")}>
                  ⚠
                </span>
              )}
              <span>{opt.label}</span>
            </span>
            {opt.text !== null && <span className="dm__qopt-txt">{opt.text}</span>}
          </button>
        ))}
      </div>
    </section>
  );
}
