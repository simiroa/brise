/**
 * "자동으로 쌓기" 첫 장의 조각들(PLAN-2026-12-19 G2) — 모으기 줄(수집, AI 없이) · 들어가는 줄 · 되돌아가기.
 * 첫 장은 지금 상태 한마디와 스위치만 두고, 자세한 것은 눌러서 들어가는 장(`collect` · `brain_how` · `brain_log` · `brain_adv`)에 있다.
 */
import { useEffect, useState } from "react";
import { t } from "../../i18n/t";
import { callSilent } from "../../lib/invoke";
import { IconFileImport } from "../icons";
import { SettingsCard } from "./SettingsCard";
import { Toggle } from "./Toggle";
import { useCollectEnabled } from "./collect/useCollectEnabled";
import type { CollectGetStatsOutput, CollectSourceListOutput } from "../../lib/commands.gen";

export function StackNav({ label, value, onClick, testId }: { label: string; value?: string; onClick: () => void; testId: string }) {
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", width: "100%", padding: "var(--space-3) 0", background: "transparent", border: 0, borderTop: "1px solid var(--divider)", color: "var(--text)", font: "inherit", fontSize: "var(--text-md)", textAlign: "start", cursor: "pointer" }}
    >
      <span style={{ flex: 1, minWidth: 0 }}>{label}</span>
      {value && <span style={{ color: "var(--muted)", fontSize: "var(--text-sm)" }}>{value}</span>}
      <span aria-hidden="true">›</span>
    </button>
  );
}

export function BackToStack({ onNavigate }: { onNavigate?: (page: string) => void }) {
  if (!onNavigate) return null;
  return (
    <button type="button" className="btn btn--sm" style={{ alignSelf: "flex-start" }} data-testid="stack-back" onClick={() => onNavigate("stack")}>
      ‹ {t("brain.sk_title")}
    </button>
  );
}

/** 모으기 — 켜기·끄기는 AI 와 무관하다. 한마디 = 모으는 곳 수 · 오늘 들어온 수(못 읽으면 숫자 없이). */
export function StackCollectLane({ onNavigate }: { onNavigate?: (page: string) => void }) {
  const { paused, setEnabled } = useCollectEnabled();
  const [sources, setSources] = useState<number | null>(null);
  const [today, setToday] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const r = await callSilent<CollectSourceListOutput>("collect_source_list", {});
        if (alive && r?.sources) setSources(r.sources.length);
        const s = await callSilent<CollectGetStatsOutput>("collect_get_stats", {});
        if (alive && s) setToday(s.total_today ?? 0);
      } catch {
        // silent-ok: callSilent 가 진단 로그에 남겼다 — 숫자 없이 그린다
      }
    })();
    return () => {
      alive = false;
    };
  }, []);
  const line = paused ? t("brain.sk_collect_off") : sources == null ? t("brain.sk_collect_on") : today == null ? t("brain.sk_collect_n", { n: sources }) : t("brain.sk_collect_n_today", { n: sources, today });
  return (
    <SettingsCard
      title={t("brain.sk_collect")}
      icon={<IconFileImport size={14} strokeWidth={2} />}
      testId="stack-collect-card"
      hint={t("brain.sk_collect_hint")}
      actions={<Toggle checked={!paused} onChange={setEnabled} aria-label={t("brain.sk_collect")} data-testid="stack-collect-toggle" />}
    >
      <p data-testid="stack-collect-line" style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--muted)" }}>{line}</p>
      {!paused && <StackNav testId="stack-nav-collect" label={t("brain.sk_feeds")} onClick={() => onNavigate?.("collect")} />}
    </SettingsCard>
  );
}
