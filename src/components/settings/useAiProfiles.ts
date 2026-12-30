import { useCallback, useEffect, useRef, useState } from "react";
import { callSilent } from "../../lib/invoke";
import { t } from "../../i18n/t";
import { profilesFromSettings, MAIN_AI_PROFILE, type AiProfile } from "../../lib/aiProfiles";

/**
 * 설정에서 AI 프로필 목록·기본 지정을 읽는다(메인 포함). 설정 창은 별도 웹뷰라 포커스를 얻을 때마다
 * 다시 읽는다(useAiConnectionSettings 와 같은 이유). 읽기 실패는 callSilent 가 진단에 남기고 지금 값이 남는다.
 */
export function useAiProfiles() {
  const [state, setState] = useState<{ profiles: AiProfile[]; defaultId: string; loaded: boolean; aiEnabled: boolean }>({
    profiles: [],
    defaultId: MAIN_AI_PROFILE,
    loaded: false,
    aiEnabled: false,
  });
  const mounted = useRef(true);

  const reload = useCallback(async () => {
    try {
      const r = await callSilent<{ settings: Record<string, unknown> }>("settings_get_all");
      if (!mounted.current || !r?.settings) return;
      // aiEnabled = 이 노트북의 외부 전송 허용(ai_enabled) — 꺼져 있으면 클라우드 프로필은 역할에서 못 고른다(노트북 AI 정책 관문).
      setState({ ...profilesFromSettings(r.settings, t("settings.ai_profile_main")), loaded: true, aiEnabled: r.settings.ai_enabled === true });
    } catch {
      // silent-ok: callSilent 이 이미 진단에 남겼다 — 지금 보이는 목록을 그대로 둔다.
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void reload();
    const onFocus = () => void reload();
    window.addEventListener("focus", onFocus);
    return () => {
      mounted.current = false;
      window.removeEventListener("focus", onFocus);
    };
  }, [reload]);

  return { ...state, reload };
}
