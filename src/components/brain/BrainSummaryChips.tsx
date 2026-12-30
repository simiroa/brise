/**
 * 세컨드 브레인이 한 일의 숫자 칩 — **이 숫자를 그리는 유일한 컴포넌트**(PLAN-2026-11-09 S3).
 * 변경 검토 카드 머리·보고서 모달 머리·챗 보고 카드·챗 상태 줄이 모두 이것을 쓴다. 데이터는 Rust `BrainSummary` 한 구조
 * (`brain_digest` 응답 = 보고서 `report.counts`). 0 인 칸은 그리지 않고, 툴팁에 그 숫자의 정의를 적는다.
 */
import { t } from "../../i18n/t";
import type { BrainSummary } from "../../lib/commands.gen";
import { IconBook, IconBookmark, IconCheck, IconClock, IconHelp, IconLink, IconNote } from "../icons";
import "./brainSummaryChips.css";

type Key = keyof BrainSummary;
type Def = { key: Key; icon: (p: { size?: number; strokeWidth?: number; "aria-hidden"?: boolean }) => React.ReactNode; label: string; tip: string };

/** 표시 순서 = 정돈이 한 일(앞 넷) → 사람이 볼 것(뒤 셋). 키를 리터럴로 쓴다(i18n 미사용 키 검사가 동적 키를 못 본다). */
const defs = (): Def[] => [
  { key: "material", icon: IconNote, label: t("brain.chip_material"), tip: t("brain.chip_material_tip") },
  { key: "record", icon: IconBookmark, label: t("brain.chip_record"), tip: t("brain.chip_record_tip") },
  { key: "topics", icon: IconBook, label: t("brain.chip_topics"), tip: t("brain.chip_topics_tip") },
  { key: "links", icon: IconLink, label: t("brain.chip_links"), tip: t("brain.chip_links_tip") },
  { key: "pending", icon: IconClock, label: t("brain.chip_pending"), tip: t("brain.chip_pending_tip") },
  { key: "needs_review", icon: IconCheck, label: t("brain.chip_needs_review"), tip: t("brain.chip_needs_review_tip") },
  { key: "unverified", icon: IconHelp, label: t("brain.chip_unverified"), tip: t("brain.chip_unverified_tip") },
];

export type BrainSummaryLike = Partial<Record<Key, number | null | undefined>>;

/** 그릴 칩이 하나라도 있나 — 호출자가 빈 줄 자체를 접을 때 쓴다. */
export function hasBrainSummary(s: BrainSummaryLike | null | undefined, omit: readonly Key[] = []): boolean {
  return !!s && defs().some((d) => !omit.includes(d.key) && (s[d.key] ?? 0) > 0);
}

export function BrainSummaryChips({
  summary,
  omit = [],
  compact = false,
  testId = "brain-summary-chips",
}: {
  summary: BrainSummaryLike | null | undefined;
  /** 이 화면이 이미 다른 방식으로 보여 주는 칸(예: 변경 검토 머리의 "남은 N" = 확인 필요). */
  omit?: readonly Key[];
  /** 축약형 — 라벨 없이 아이콘 + 숫자(라벨은 툴팁). 챗 상태 줄. */
  compact?: boolean;
  testId?: string;
}) {
  if (!summary) return null;
  const shown = defs().filter((d) => !omit.includes(d.key) && (summary[d.key] ?? 0) > 0);
  if (!shown.length) return null;
  return (
    <span className={`bsc${compact ? " bsc--compact" : ""}`} data-testid={testId}>
      {shown.map((d) => {
        const n = summary[d.key] ?? 0;
        const tip = `${d.label} ${n} — ${d.tip}`;
        return (
          <span key={d.key} className="bsc__chip chip chip--muted" data-key={d.key} title={tip} aria-label={tip}>
            <d.icon size={12} strokeWidth={1.8} aria-hidden />
            <b>{n}</b>
            {compact ? null : <span>{d.label}</span>}
          </span>
        );
      })}
    </span>
  );
}
