import { useState } from "react";
import { SegmentedControl } from "../common/SegmentedControl";
import { t } from "../../i18n/t";
import type { RegionFilter } from "../../stores/search";

export type AxisMode = "include" | "exclude";

/**
 * 축 하나의 "누르면 포함/제외" 모드(filter-axes W3) — 데스크톱 필터 모달과 폰 시트가 같이 쓴다.
 * 모드는 누를 때의 뜻만 정한다. 이미 걸린 값은 스토어가 들고 있고 칩 줄이 "제외" 꼬리표로 보여 준다.
 * 처음 열 때 제외만 걸려 있으면 제외 모드로 연다 — 열자마자 걸린 값이 보이게.
 */
export function useAxisMode(includedCount: number, excludedCount: number) {
  return useState<AxisMode>(() => (excludedCount > 0 && includedCount === 0 ? "exclude" : "include"));
}

type RegionPickValue = { kind: "none" } | { kind: "region"; name: string };

/**
 * 지역은 한 값만 걸린다 — 걸려 있으면 모드는 그 값의 exclude 를 따르고, 모드를 바꾸면 걸린 값이 바로 뒤집힌다.
 * 비어 있을 때 고른 모드는 다음에 누를 칩의 뜻이 된다. 같은 칩을 다시 누르면 해제(예전 규칙 그대로).
 */
export function useRegionPick(rf: RegionFilter, setRegionFilter: (f: RegionFilter) => void) {
  const [idleMode, setIdleMode] = useState<AxisMode>(rf?.exclude ? "exclude" : "include");
  const mode: AxisMode = rf ? (rf.exclude ? "exclude" : "include") : idleMode;
  const withMode = (v: RegionPickValue, m: AxisMode): RegionFilter => (m === "exclude" ? { ...v, exclude: true } : v);
  const strip = (f: NonNullable<RegionFilter>): RegionPickValue => (f.kind === "none" ? { kind: "none" } : { kind: "region", name: f.name });
  const isOn = (v: RegionPickValue) =>
    !!rf && rf.kind === v.kind && (v.kind === "none" || (rf.kind === "region" && rf.name === v.name));
  return {
    mode,
    setMode: (m: AxisMode) => {
      setIdleMode(m);
      if (rf) setRegionFilter(withMode(strip(rf), m));
    },
    isOn,
    pick: (v: RegionPickValue) => setRegionFilter(isOn(v) ? null : withMode(v, mode)),
  };
}

export function IncludeExcludeToggle({
  value,
  onChange,
  includedCount,
  excludedCount,
  testId,
}: {
  value: AxisMode;
  onChange: (m: AxisMode) => void;
  includedCount: number;
  excludedCount: number;
  testId?: string;
}) {
  return (
    <SegmentedControl
      compact
      value={value}
      onChange={onChange}
      ariaLabel={t("search.filter_mode_aria")}
      testId={testId}
      options={[
        { value: "include", label: t("search.filter_mode_include"), count: includedCount || undefined, testId: testId && `${testId}-include` },
        { value: "exclude", label: t("search.filter_mode_exclude"), count: excludedCount || undefined, testId: testId && `${testId}-exclude` },
      ]}
    />
  );
}

/** 태그 포함이 둘 이상일 때만 뜻이 있다 — 호출자가 그때만 그린다. */
export function TagMatchToggle({ value, onChange }: { value: "or" | "and"; onChange: (m: "or" | "and") => void }) {
  return (
    <SegmentedControl
      compact
      value={value}
      onChange={onChange}
      ariaLabel={t("search.tag_mode_aria")}
      testId="filter-tag-mode"
      options={[
        { value: "and", label: t("search.tag_mode_all") },
        { value: "or", label: t("search.tag_mode_any"), testId: "filter-tag-mode-or" },
      ]}
    />
  );
}
