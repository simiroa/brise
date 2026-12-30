import { useEffect, useState, type ReactNode } from "react";
import { callSilent } from "../../lib/invoke";
import { t } from "../../i18n/t";
import type { AiProfileUsage } from "../../lib/commands.gen";
import { formatOp } from "../../lib/aiOpLabel";
import { openHistoryForProfile } from "../../lib/aiHistoryFilter";
import { SettingsRow } from "./SettingsRow";
import { SubGroup } from "./SubGroup";

/** 토큰 수 — 1000 이상은 k 로 줄인다. */
export function fmtTokens(n: number): string {
  if (n < 1000) return String(n);
  const k = n / 1000;
  return `${k >= 10 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, "")}k`;
}

/**
 * 설정 › AI 프로필 › 고른 프로필의 "사용량"(PLAN-2026-11-20 W2) — 오늘·7일 호출, 성공률, 평균 응답, 7일 토큰(어림이면 ≈ + 한 줄 뜻),
 * 7일 많이 쓴 기능 상위 3 막대, [기록 보기](히스토리 창을 이 프로필로 거름), 하루 호출 한도(`cap` 슬롯 — 입력은 부모 연결 폼이 쥔다).
 * 선택적 조회라 callSilent — 실패하면 숫자 없이 빈 상태로 둔다(진단은 callSilent 가 남겼다). 돈 환산은 하지 않는다.
 */
export function AiProfileUsageGroup({ profileId, version, cap }: { profileId: string; version?: unknown; cap: ReactNode }) {
  const [usage, setUsage] = useState<AiProfileUsage | null>(null);
  useEffect(() => {
    let alive = true;
    setUsage(null);
    callSilent<AiProfileUsage>("ai_profile_usage", { profile_id: profileId, days: 7 })
      .then((u) => alive && setUsage(u ?? null))
      .catch(() => {
        // silent-ok: callSilent 이 진단에 남겼다 — 못 읽으면 빈 상태로 둔다.
      });
    return () => {
      alive = false;
    };
  }, [profileId, version]);

  const w = usage?.window;
  const est = !!w && w.estimated_calls > 0;
  const approx = est ? "≈ " : "";
  const top = usage?.top_features.slice(0, 3) ?? [];
  const topMax = Math.max(1, ...top.map((f) => f.calls));

  return (
    <SubGroup
      title={t("settings.ai_usage_title")}
      divider
      data-testid="settings-ai-group-usage"
      actions={
        <button type="button" className="btn" data-testid="ai-usage-history" onClick={() => void openHistoryForProfile(profileId)}>
          {t("settings.ai_usage_history")}
        </button>
      }
    >
      <SettingsRow
        label={t("settings.ai_usage_calls")}
        control={<span data-testid="ai-usage-calls">{usage ? t("settings.ai_usage_calls_value", { today: usage.today.calls, week: usage.window.calls }) : "—"}</span>}
      />
      <SettingsRow
        label={t("settings.ai_usage_success")}
        control={<span data-testid="ai-usage-success">{w && w.calls > 0 ? `${Math.round((w.ok / w.calls) * 100)}%` : "—"}</span>}
      />
      <SettingsRow
        label={t("settings.ai_usage_latency")}
        control={
          <span data-testid="ai-usage-latency">
            {w?.ms_p50 != null ? t("settings.ai_usage_latency_value", { s: (w.ms_p50 / 1000).toFixed(1) }) : "—"}
          </span>
        }
      />
      <SettingsRow
        label={t("settings.ai_usage_tokens")}
        control={
          <span data-testid="ai-usage-tokens">
            {w ? `${approx}${t("settings.ai_usage_tokens_value", { in: fmtTokens(w.tokens_in), out: fmtTokens(w.tokens_out) })}` : "—"}
          </span>
        }
      />
      {est && (
        <div data-testid="ai-usage-estimated-note" style={{ fontSize: "var(--text-xs)", color: "var(--faint)", marginBottom: "var(--space-2)" }}>
          {t("settings.ai_usage_tokens_estimated")}
        </div>
      )}
      <SettingsRow
        label={t("settings.ai_usage_top")}
        control={
          top.length === 0 ? (
            <span style={{ color: "var(--faint)" }}>{t("settings.ai_usage_top_empty")}</span>
          ) : (
            <span style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)", minWidth: 220 }} data-testid="ai-usage-top">
              {top.map((f) => (
                <span key={f.feature} style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", fontSize: "var(--text-sm)" }}>
                  <span style={{ width: 110, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{formatOp(f.feature)}</span>
                  <span style={{ flex: 1, height: 6, borderRadius: 3, background: "var(--hover)" }}>
                    <span style={{ display: "block", height: "100%", borderRadius: 3, background: "var(--accent)", width: `${Math.round((f.calls / topMax) * 100)}%` }} />
                  </span>
                  <span style={{ color: "var(--muted)" }}>{f.calls}</span>
                </span>
              ))}
            </span>
          )
        }
      />
      {cap}
    </SubGroup>
  );
}
