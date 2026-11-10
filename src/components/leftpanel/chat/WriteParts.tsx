import { Suspense, useState } from "react";
import { IconCheck, IconUndo } from "../../icons";
import { AiAgentReviewModal } from "../../../lazySurfaces";
import { preloadIntentProps } from "../../../lib/lazyPreload";
import { isBrowser } from "../../../lib/env";
import { showUndoToast } from "../../../lib/undo";
import { chatWriteLabel, chatWritesDone, type ChatWritesApplied } from "../../../lib/chatWrites";
import type { AiPlan } from "../../../lib/aiAgentBridge";
import type { PlannedWrite } from "../../../lib/commands.gen";
import { t } from "../../../i18n/t";

const reviewIntent = preloadIntentProps(AiAgentReviewModal);
/** 적용·되돌리기 코드는 누를 때 받는다 — 부팅 번들 밖(lib/chatWrites.ts 머리말). */
const applyLib = () => import("../../../lib/chatWritesApply");

/**
 * 쓰기 제안 파트(PLAN-2026-11-02 W9, GRILL Q2) — 1건 = [적용] 칩, 2건 이상 = [쓰기 N건 검토] → 묶음 모달(체크한 것만).
 * 적용·되돌리기는 lib/chatWritesApply 한 관문. 결과는 세션 한정(RunChip 과 같다) — 다시 그려져도 같은 제안을 두 번 적용하지 않게
 * 첫 항목 id 로 기억한다.
 * ponytail: 단건도 일반 칩 — 섹션·일정 전용 칩(출처 줄·받은편지함 메모 분기)과 합치려면 도구별로 그 칩에 넘긴다.
 */
export function WriteChips({ writes, stale }: { writes: PlannedWrite[]; stale: boolean }) {
  const key = writes[0]?.id ?? "";
  const [done, setDone] = useState<ChatWritesApplied | undefined>(() => chatWritesDone.get(key));
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<AiPlan | null>(null);

  const undo = async (d: ChatWritesApplied) => {
    setBusy(true);
    if (await (await applyLib()).undoChatWrites(key, d.undoToken)) setDone(undefined);
    setBusy(false);
  };
  const applied = (d: ChatWritesApplied) => {
    setDone(d);
    showUndoToast(t("search.chat_writes_done", { n: d.applied }), () => void undo(d));
  };
  const applyOne = async () => {
    setBusy(true);
    const d = await (await applyLib()).applyChatWrites(key, writes);
    setBusy(false);
    if (d) applied(d);
  };
  const openReview = async () => setReview((await applyLib()).writeBundlePlan(writes));

  // chat_plan_apply 는 http:false — 원격(브라우저)은 적용할 수 없으니 그리지 않는다(RunChip 과 같다).
  if (isBrowser()) return null;
  if (stale) {
    return <span className="chat-msg__sched" data-testid="chat-writes-stale">{t("search.chat_writes_stale")}</span>;
  }
  if (done) {
    return (
      <span className="chat-msg__done" data-testid="chat-writes-done">
        <span className="chat-msg__done-ok">
          <IconCheck size={13} strokeWidth={2} aria-hidden /> {t("search.chat_writes_done", { n: done.applied })}
        </span>
        <button type="button" className="pet-chat__icon-btn" data-testid="chat-writes-undo" disabled={busy} aria-label={t("search.chat_section_undo")} title={t("search.chat_section_undo")} onClick={() => void undo(done)}>
          <IconUndo size={13} strokeWidth={2} />
        </button>
      </span>
    );
  }
  if (writes.length === 1) {
    return (
      <div className="chat-msg__chips" data-testid="chat-writes">
        <span className="chat-msg__sched" data-testid="chat-writes-summary" title={writes[0].note_title}>{chatWriteLabel(writes[0])}</span>
        {/* 웹·수집 글을 읽은 턴의 제안 — 모달처럼 표시한다(인젝션이 고른 쓰기일 수 있다). */}
        {writes[0].from_web ? <span className="badge" data-tone="warn" data-testid="chat-writes-web">{t("search.chat_writes_from_web")}</span> : null}
        <button type="button" className="pet-chip pet-chip--plan" data-testid="chat-writes-apply" disabled={busy} onClick={() => void applyOne()}>
          {t("search.chat_writes_apply")}
        </button>
      </div>
    );
  }
  return (
    <div className="chat-msg__chips" data-testid="chat-writes">
      <button type="button" className="pet-chip pet-chip--plan" data-testid="chat-writes-review" {...reviewIntent} onClick={() => void openReview()}>
        {t("search.chat_writes_review", { n: writes.length })}
      </button>
      {review ? (
        <Suspense fallback={null}>
          <AiAgentReviewModal plan={review} onClose={() => setReview(null)} onBundleApplied={applied} />
        </Suspense>
      ) : null}
    </div>
  );
}
