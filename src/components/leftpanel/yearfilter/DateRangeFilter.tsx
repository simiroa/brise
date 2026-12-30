import type { CSSProperties } from "react";
import { useSearchStore, type DateRange, type DateRangeKey } from "../../../stores/search";
import { t } from "../../../i18n/t";
import { draftInputStyle } from "./shared";

export const DATE_RANGE_OPTIONS: { key: DateRangeKey; labelKey: string }[] = [
  { key: "last7", labelKey: "search.date_range_last7" },
  { key: "last30", labelKey: "search.date_range_last30" },
  { key: "thisYear", labelKey: "search.date_range_this_year" },
];

/** 칩 줄·활성 칩 라벨 — 칩이면 그 이름, 직접 지정이면 `시작 ~ 끝`(한쪽만이면 그쪽만). */
export function dateRangeLabel(dr: DateRange): string {
  if (typeof dr === "object") return `${dr.from ?? ""} ~ ${dr.to ?? ""}`.trim();
  const opt = DATE_RANGE_OPTIONS.find((o) => o.key === dr);
  return opt ? t(opt.labelKey) : dr;
}

/**
 * 기간 직접 지정(filter-axes W4) — 날짜 둘, 한쪽만 채워도 된다. 칩을 누르면 여기가 비고(칩이 dateRange 를 바꿔 끼운다),
 * 여기를 채우면 칩이 꺼진다. 시작 > 끝은 받지 않는다(서버도 VALIDATION) — 입력의 min/max 가 고르는 폭도 막는다.
 * 데스크톱 모달과 폰 시트가 같이 쓴다.
 */
export function DateRangeInputs({
  className,
  inputClassName,
  inputStyle,
}: {
  className?: string;
  inputClassName?: string;
  inputStyle?: CSSProperties;
}) {
  const dateRange = useSearchStore((s) => s.dateRange);
  const setDateRangeFilter = useSearchStore((s) => s.setDateRangeFilter);
  const custom = dateRange && typeof dateRange === "object" ? dateRange : {};
  const set = (side: "from" | "to", v: string) => {
    const next = { ...custom, [side]: v || undefined };
    if (next.from && next.to && next.from > next.to) return;
    setDateRangeFilter(next);
  };
  return (
    <div className={className} style={{ display: "flex", alignItems: "center", gap: "var(--space-1)", flexWrap: "wrap" }}>
      <input
        type="date"
        aria-label={t("search.date_range_from")}
        data-testid="date-range-from"
        value={custom.from ?? ""}
        max={custom.to}
        onChange={(e) => set("from", e.target.value)}
        className={inputClassName}
        style={inputStyle}
      />
      <span aria-hidden>~</span>
      <input
        type="date"
        aria-label={t("search.date_range_to")}
        data-testid="date-range-to"
        value={custom.to ?? ""}
        min={custom.from}
        onChange={(e) => set("to", e.target.value)}
        className={inputClassName}
        style={inputStyle}
      />
    </div>
  );
}

/* ── Advanced search: record-axis (updated_at) date-range chips ──
   §2.8 HANDOFF-calendar-onboarding.md: narrows by note.updated_at (record axis) — a different
   axis than the Timeline's yearFrom/yearTo (event axis, notes.year). Single-select: clicking
   the already-active chip clears it (own-inverse gesture, same rule as selectTag/RegionFilter's
   re-click-to-clear on this panel) — there is no separate "clear" control for this row. */
export function DateRangeFilter() {
  const dateRange = useSearchStore((s) => s.dateRange);
  const setDateRangeFilter = useSearchStore((s) => s.setDateRangeFilter);

  return (
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-2)" }} data-testid="date-range-filter">
      <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-1)" }}>
        {DATE_RANGE_OPTIONS.map((opt) => {
          const active = dateRange === opt.key;
          return (
            <button
              type="button"
              key={opt.key}
              onClick={() => setDateRangeFilter(active ? null : opt.key)}
              className="chip-btn chip-btn--filter" data-active={active}
            >
              {t(opt.labelKey)}
            </button>
          );
        })}
      </div>
      <DateRangeInputs inputStyle={{ ...draftInputStyle, width: "auto", border: "1px solid var(--divider)" }} />
    </div>
  );
}
