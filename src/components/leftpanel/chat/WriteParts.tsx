import { Suspense, useState } from "react";
import { AiAgentReviewModal, LazyWritePreviews } from "../../../lazySurfaces";
import { ChatCard, DoneState } from "./ChatCard";
import { askRewrite } from "./AskIcon";
import type { SectionUpdateState } from "./WritePreview";
import { preloadIntentProps } from "../../../lib/lazyPreload";
import { isBrowser } from "../../../lib/env";
import { showUndoToast } from "../../../lib/undo";
import { chatWritesDone, type ChatWritesApplied } from "../../../lib/chatWrites";
import type { AiPlan } from "../../../lib/aiAgentBridge";
import type { PlannedWrite } from "../../../lib/commands.gen";
import { t } from "../../../i18n/t";

const reviewIntent = preloadIntentProps(AiAgentReviewModal);
/** "적용 2건" — 섹션 고치기를 일부만 골랐으면 "3개 중 2개 적용했어요". */
const doneLabel = (d: ChatWritesApplied) =>
  d.hunks ? t("search.chat_writes_done_hunks", { n: d.hunks.filter(Boolean).length, total: d.hunks.length }) : t("search.chat_writes_done", { n: d.applied });

/** 적용·되돌리기 코드는 누를 때 받는다 — 부팅 번들 밖(lib/chatWrites.ts 머리말). */
const applyLib = () => import("../../../lib/chatWritesApply");

/**
 * 쓰기 제안 파트(PLAN-2026-11-02 W9, GRILL Q2) — 한 카드 — 1건 = 미리보기 + [적용], 2건 이상 = 한 줄 목록 + [쓰기 N건 검토] → 묶음 모달(체크한 것만).
 * 적용·되돌리기는 lib/chatWritesApply 한 관문. 결과는 세션 한정(RunChip 과 같다) — 다시 그려져도 같은 제안을 두 번 적용하지 않게
 * 첫 항목 id 로 기억한다.
 * ponytail: 단건도 일반 칩 — 섹션·일정 전용 칩(출처 줄·받은편지함 메모 분기)과 합치려면 도구별로 그 칩에 넘긴다.
 */
export function WriteChips({ writes, stale, applied: persisted }: { writes: PlannedWrite[]; stale: boolean; applied?: ChatWritesApplied }) {
  const key = writes[0]?.id ?? "";
  // C1: 메시지 meta 의 적용 기록(다시 켠 앱)을 세션 기록에 싣는다 — 되돌리기·중복 방지가 같은 Map 을 본다.
  if (persisted && key && !chatWritesDone.has(key)) chatWritesDone.set(key, persisted);
  const [done, setDone] = useState<ChatWritesApplied | undefined>(() => chatWritesDone.get(key));
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<AiPlan | null>(null);
  /** 섹션 고치기 한 건의 미리보기 상태(W9) — 고른 덩어리·그 사이 바뀜. */
  const [sec, setSec] = useState<SectionUpdateState | null>(null);
  /** 적용·되돌리기·거절 뒤 미리보기가 지금 본문을 다시 읽게. */
  const [round, setRound] = useState(0);
  const reread = () => {
    setSec(null);
    setRound((n) => n + 1);
  };

  const undo = async (d: ChatWritesApplied) => {
    setBusy(true);
    if (await (await applyLib()).undoChatWrites(key, d.undoToken)) {
      setDone(undefined);
      reread();
    }
    setBusy(false);
  };
  const applied = (d: ChatWritesApplied) => {
    setDone(d);
    reread();
    const label = doneLabel(d);
    showUndoToast(d.snapshots ? `${label} · ${t("search.chat_writes_snapshot")}` : label, () => void undo(d));
  };
  const applyOne = async () => {
    setBusy(true);
    const pick = sec?.pick?.body != null ? { hunks: sec.pick.hunks, body: sec.pick.body } : undefined; // 전부 골랐으면 제안 그대로
    const d = await (await applyLib()).applyChatWrites(key, writes, pick);
    setBusy(false);
    if (d === "changed") reread();
    else if (d) applied(d);
  };
  const openReview = async () => setReview((await applyLib()).writeBundlePlan(writes));

  // 원격(브라우저)은 한 건만 적용할 수 있다(PLAN-2026-12-02 B1, 원격 가드가 묶음을 400) — 묶음 칩·모달은 그리지 않는다.
  if (isBrowser() && writes.length !== 1) return null;
  const one = writes.length === 1;
  const rewritesSection = one && writes[0].tool === "section_update";
  const picked = sec?.pick?.hunks.filter(Boolean).length ?? 0;
  const left = rewritesSection && !!done?.hunks?.includes(false);
  const foot = stale ? (
    <span className="chat-card__note" data-testid="chat-writes-stale">{t("search.chat_writes_stale")}</span>
  ) : done ? (
    <DoneState id="chat-writes" label={doneLabel(done)} busy={busy} onUndo={() => void undo(done)} />
  ) : sec?.changed ? (
    <>
      <span className="chat-card__note" data-testid="chat-write-changed">{t("search.chat_write_changed_since")}</span>
      <button type="button" className="chip-btn" data-testid="chat-write-reask" onClick={() => askRewrite(writes[0])}>
        {t("search.chat_write_reask")}
      </button>
    </>
  ) : (
    <>
      {/* 웹·수집 글을 읽은 턴의 제안 — 모달처럼 표시한다(인젝션이 고른 쓰기일 수 있다). */}
      {one && writes[0].from_web ? <span className="badge chat-card__lead" data-tone="warn" data-testid="chat-writes-web" title={t("search.chat_writes_from_web_tip")}>{t("search.chat_writes_from_web")}</span> : null}
      {one ? (
        <button type="button" className="btn btn-primary btn--sm" data-testid="chat-writes-apply" disabled={busy || (!!sec?.pick && !picked)} onClick={() => void applyOne()}>
          {sec?.pick ? t("search.chat_writes_apply_hunks", { n: picked, total: sec.pick.hunks.length }) : t("search.chat_writes_apply")}
        </button>
      ) : (
        <button type="button" className="btn btn-primary btn--sm" data-testid="chat-writes-review" {...reviewIntent} onClick={() => void openReview()}>
          {t("search.chat_writes_review", { n: writes.length })}
        </button>
      )}
    </>
  );
  return (
    <>
      <ChatCard testId="chat-writes" foot={foot}>
        <Suspense fallback={null}>
          {/* 끝났거나(지금 본문이 곧 제안이라 견줄 것이 없다) 잘린 제안은 한 줄만. */}
          <LazyWritePreviews
            key={round}
            writes={writes}
            brief={!one || stale || (!!done && !left)}
            askable={!stale && !done}
            applied={left ? done : undefined}
            onState={rewritesSection && !stale && !done ? setSec : undefined}
            busy={busy}
          />
        </Suspense>
      </ChatCard>
      {review ? (
        <Suspense fallback={null}>
          <AiAgentReviewModal plan={review} onClose={() => setReview(null)} onBundleApplied={applied} />
        </Suspense>
      ) : null}
    </>
  );
}
