import { useEffect, useState } from "react";
import type { CSSProperties } from "react";
import { call, callSilent } from "../../lib/invoke";
import { isBrowser } from "../../lib/env";
import { t } from "../../i18n/t";
import { Select } from "../Select";
import { SettingsRow } from "./SettingsRow";
import { SubGroup } from "./SubGroup";
import { SETTINGS_CTRL_WIDTH } from "./shared";
import type { WebSearchTestOutput } from "../../lib/commands.gen";
import { useSettingsStore } from "../../stores/settings";
import { useFeatureBriefTrigger } from "../../lib/useFeatureBrief";

/**
 * 설정 > AI '웹 검색' (PLAN-2026-11-02 W7). 제공자 + 키 API 의 키 + 연결 테스트.
 * 값은 설정 `web_search_provider`(문자열)·`web_search_creds`(비밀 JSON — 원격 차단·내보내기 제외, Rust 가 담당).
 * 챗 [웹에서 찾기] 칩을 눌렀을 때만 검색이 일어난다 — 이 카드는 연결만 정한다.
 */
type Provider = "auto" | "off" | "tavily" | "brave" | "naver";
type Creds = { tavily?: string; brave?: string; naver_id?: string; naver_secret?: string };

const fieldStyle: CSSProperties = { width: SETTINGS_CTRL_WIDTH, textAlign: "left" };
const PROVIDERS: Provider[] = ["auto", "off", "tavily", "brave", "naver"];

function cleanCreds(c: Creds): Creds {
  const out: Creds = {};
  for (const k of ["tavily", "brave", "naver_id", "naver_secret"] as const) {
    const v = (c[k] ?? "").trim();
    if (v) out[k] = v;
  }
  return out;
}

export function WebSearchGroup() {
  const [provider, setProvider] = useState<Provider>("auto");
  const aiEnabled = useSettingsStore((s) => s.aiEnabled);
  const notifyFeatureBrief = useFeatureBriefTrigger();
  const [creds, setCreds] = useState<Creds>({});
  const [saved, setSaved] = useState<Creds>({});
  const [result, setResult] = useState<WebSearchTestOutput | { ok: false; error: string } | null>(null);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    let alive = true;
    void callSilent<{ settings: Record<string, unknown> }>("settings_get_all")
      .then((r) => {
        if (!alive || !r?.settings) return;
        const p = r.settings.web_search_provider;
        if (typeof p === "string" && (PROVIDERS as string[]).includes(p)) setProvider(p as Provider);
        const c = r.settings.web_search_creds;
        if (c && typeof c === "object") {
          setCreds(c as Creds);
          setSaved(c as Creds);
        }
      })
      .catch(() => {
        // silent-ok: callSilent 가 진단을 남겼다 — 기본값(자동)이 보일 뿐이다.
      });
    return () => {
      alive = false;
    };
  }, []);

  if (isBrowser()) return null; // 키 설정은 원격 차단 대상이라 브라우저엔 화면이 없다.

  const saveProvider = async (next: string) => {
    const prev = provider;
    setProvider(next as Provider);
    setResult(null);
    try {
      await call("settings_set", { entries: { web_search_provider: next } });
      // AI 가 켜져 있을 때 꺼짐 → 켜짐이면 웹 화살표가 새로 생긴다(dataMap.outwardArrows 와 같은 판정).
      notifyFeatureBrief("web", aiEnabled && prev === "off", aiEnabled && next !== "off");
    } catch {
      setProvider(prev); // call() 이 토스트를 띄웠다 — 화면은 저장값으로.
    }
  };

  const saveCreds = async (next: Creds) => {
    const cleaned = cleanCreds(next);
    if (JSON.stringify(cleaned) === JSON.stringify(cleanCreds(saved))) return;
    setResult(null);
    try {
      await call("settings_set", { entries: { web_search_creds: cleaned } });
      setSaved(cleaned);
    } catch {
      setCreds(saved);
    }
  };

  const runTest = async () => {
    setTesting(true);
    setResult(null);
    try {
      // 입력 중인 값 그대로 시험한다 — 저장 전이어도 된다.
      setResult(await callSilent<WebSearchTestOutput>("web_search_test", { provider, creds: cleanCreds(creds) }));
    } catch (e) {
      setResult({ ok: false, error: String((e as { message?: string })?.message ?? e).slice(0, 120) });
    } finally {
      setTesting(false);
    }
  };

  const keyInput = (field: keyof Creds, label: string, placeholder: string) => (
    <SettingsRow
      label={label}
      control={
        <input
          type="password"
          value={creds[field] ?? ""}
          onChange={(e) => setCreds((c) => ({ ...c, [field]: e.target.value }))}
          onBlur={() => void saveCreds(creds)}
          placeholder={placeholder}
          aria-label={label}
          className="field"
          style={fieldStyle}
          data-testid={`settings-web-key-${field}`}
        />
      }
    />
  );

  return (
    <SubGroup title={t("settings.web_search_title")} divider data-testid="settings-ai-group-web">
      <SettingsRow
        label={t("settings.web_search_provider")}
        control={
          <Select
            value={provider}
            onChange={(v) => void saveProvider(v)}
            ariaLabel={t("settings.web_search_provider")}
            options={[
              { value: "auto", label: t("settings.web_search_p_auto") },
              { value: "off", label: t("settings.web_search_p_off") },
              { value: "tavily", label: t("settings.web_search_p_tavily") },
              { value: "brave", label: t("settings.web_search_p_brave") },
              { value: "naver", label: t("settings.web_search_p_naver") },
            ]}
          />
        }
      />
      {provider === "tavily" && keyInput("tavily", t("settings.web_search_key_tavily"), "tvly-...")}
      {provider === "brave" && keyInput("brave", t("settings.web_search_key_brave"), "BSA...")}
      {provider === "naver" && (
        <>
          {keyInput("naver_id", t("settings.web_search_key_naver_id"), "Client ID")}
          {keyInput("naver_secret", t("settings.web_search_key_naver_secret"), "Client Secret")}
        </>
      )}
      <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", flexWrap: "wrap", marginTop: "var(--space-2)" }}>
        <button type="button" className="btn" disabled={testing || provider === "off"} onClick={() => void runTest()} data-testid="settings-web-test">
          {t("settings.web_search_test")}
        </button>
        {result && (
          <span data-testid="settings-web-test-result" style={{ fontSize: "var(--text-sm)", color: result.ok ? "var(--ok)" : "var(--danger)" }}>
            {result.ok
              ? t("settings.web_search_test_ok", { n: result.count })
              : t("settings.web_search_test_fail", { msg: result.error ?? "" })}
          </span>
        )}
      </div>
      <div style={{ marginTop: "var(--space-2)", fontSize: "var(--text-xs)", color: "var(--muted)" }}>
        <div>{t("settings.web_search_help_sent")}</div>
        <div>{t("settings.web_search_help_when")}</div>
        <div>{t("settings.web_search_help_price")}</div>
      </div>
    </SubGroup>
  );
}
