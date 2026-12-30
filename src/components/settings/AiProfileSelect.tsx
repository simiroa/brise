import { t } from "../../i18n/t";
import { Select } from "../Select";
import { isLocalProfile } from "../../lib/aiProfiles";
import { useAiProfiles } from "./useAiProfiles";

/**
 * "사용할 AI" 선택기 — 서비스·역할 설정이 공유한다(PLAN-2026-11-11 W1; 붙이는 일은 W2).
 * 값 "" = 기본 프로필을 따른다(첫 항목 "기본(<기본 프로필 이름>)"). 저장된 id 가 목록에 없으면
 * (지워졌거나 다른 기기에서 온 값) 그 자리에 "이 기기에 없는 프로필" 항목을 보여 준다 — 실행은 기본으로 간다.
 */
export function AiProfileSelect({
  value,
  onChange,
  disabled,
  ariaLabel,
  testid,
  localOnly,
}: {
  value: string;
  onChange: (id: string) => void;
  disabled?: boolean;
  ariaLabel?: string;
  testid?: string;
  /** 외부 전송을 막은 노트북(노트북 AI 정책) — 이 PC 안에서 도는 프로필만 고를 수 있다(나머지는 비활성). 기본 항목은 항상 보인다(실행 때 같은 관문이 막는다). */
  localOnly?: boolean;
}) {
  const { profiles, defaultId } = useAiProfiles();
  const defaultName = profiles.find((p) => p.id === defaultId)?.name ?? t("settings.ai_profile_main");
  const known = value === "" || profiles.some((p) => p.id === value);
  const options = [
    { value: "", label: t("settings.ai_profile_default_option", { name: defaultName }) },
    ...profiles.map((p) => ({ value: p.id, label: p.name, ...(localOnly && !isLocalProfile(p) ? { disabled: true } : {}) })),
    ...(known ? [] : [{ value, label: t("settings.ai_profile_missing"), disabled: true }]),
  ];
  return (
    <Select
      value={value}
      onChange={onChange}
      options={options}
      disabled={disabled}
      ariaLabel={ariaLabel ?? t("settings.ai_profile_select_label")}
      testid={testid}
    />
  );
}
