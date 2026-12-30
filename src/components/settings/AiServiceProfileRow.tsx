import { useEffect, useState } from "react";
import { call, callSilent } from "../../lib/invoke";
import { t } from "../../i18n/t";
import type { AiServiceProfileKey } from "../../lib/aiProfiles";
import { AiProfileSelect } from "./AiProfileSelect";
import { SettingsRow } from "./SettingsRow";

/**
 * 서비스(챗·펫·수집 요약) 설정 화면의 "사용할 AI" 한 줄(PLAN-2026-11-11 W2, GRILL Q8).
 * 값 = 기기 설정 `settingKey`(프로필 id, ""/없음 = 기본 프로필). 고르면 바로 저장하고, 저장이 실패하면 이전 값으로 되돌린다(낙관적 갱신 + 롤백).
 */
export function AiServiceProfileRow({
  settingKey,
  anchor,
  label,
  hint,
}: {
  settingKey: AiServiceProfileKey;
  anchor?: string;
  /** 한 화면에 이 줄이 둘 이상일 때(수집 요약·링크 제안) 무엇에 쓸 AI 인지. 없으면 "사용할 AI". */
  label?: string;
  hint?: string;
}) {
  const [value, setValue] = useState("");

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const r = await callSilent<{ settings: Record<string, unknown> }>("settings_get_all");
        const v = r?.settings?.[settingKey];
        if (alive) setValue(typeof v === "string" ? v : "");
      } catch {
        // silent-ok: callSilent 이 진단에 남겼다 — 읽지 못하면 기본(빈 값)으로 보인다.
      }
    })();
    return () => {
      alive = false;
    };
  }, [settingKey]);

  const change = async (id: string) => {
    const prev = value;
    setValue(id);
    try {
      await call("settings_set", { entries: { [settingKey]: id } });
    } catch {
      setValue(prev); // 토스트는 call() 이 띄웠다 — 화면을 저장된 값으로 되돌린다.
    }
  };

  return (
    <SettingsRow
      anchor={anchor}
      data-testid={`ai-service-profile-${settingKey}`}
      label={label ?? t("settings.ai_profile_select_label")}
      hint={hint}
      control={<AiProfileSelect value={value} onChange={(id) => void change(id)} />}
    />
  );
}
