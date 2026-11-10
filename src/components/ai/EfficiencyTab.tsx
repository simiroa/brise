// AI 기록 창 "효율" 탭 — 효율 장부(PLAN-2026-11-02-token-economy E0 ⑥).
// 숫자 셋(이번 주 원격 비용 · 로컬 처리 % · 정돈 교정률) + 기능별 작은 추세 차트(SheetChart 재사용) + CSV 내보내기.
// 데이터는 ai_efficiency_report(일별 집계 표) 하나 — 본문·제목은 애초에 없다.
import { Suspense, useEffect, useMemo, useState } from "react";
import { call, callSilent } from "../../lib/invoke";
import { t } from "../../i18n/t";
import { SheetChart } from "../../lazySurfaces";
import { refKey } from "../../lib/sheet/a1";
import { exportSheetAsCsv } from "../../lib/sheet/exportCsv";
import type { ChartSpec, SheetDoc } from "../../lib/sheet/types";
import type { AiEfficiencyReport, ChatMetrics, UsageDailyRow } from "../../lib/commands.gen";
import { Stat } from "../common/Stat";
import { isoLocal } from "../../lib/dateUtils";

const DAYS = 30;
const TREND_FEATURES = 4;

/** 문자열 표 → SheetDoc. 차트와 CSV 가 같은 모양을 쓴다(toCsv 가 셀 raw 를 그대로 쓴다). */
export function tableToSheetDoc(table: string[][], charts: ChartSpec[] = []): SheetDoc {
  const cells: SheetDoc["cells"] = {};
  table.forEach((row, r) =>
    row.forEach((raw, c) => {
      if (raw !== "") cells[refKey(c, r)] = { raw };
    })
  );
  const cols = Math.max(0, ...table.map((r) => r.length));
  return { v: 1, rows: table.length, cols: Array.from({ length: cols }, () => ({})), cells, charts };
}

const CSV_HEADER = ["day", "feature", "tier", "provider", "model", "calls", "ok", "err", "tokens_in", "tokens_out", "estimated_calls", "ms_p50", "est_cost"];

export function reportCsvTable(rows: UsageDailyRow[]): string[][] {
  return [
    CSV_HEADER,
    ...rows.map((r) => [
      r.day,
      r.feature,
      r.tier,
      r.provider,
      r.model,
      String(r.calls),
      String(r.ok),
      String(r.err),
      String(r.tokens_in),
      String(r.tokens_out),
      String(r.estimated_calls),
      r.ms_p50 === undefined ? "" : String(r.ms_p50),
      r.est_cost === undefined ? "" : r.est_cost.toFixed(6),
    ]),
  ];
}

/** 원격(T2) 토큰 합이 큰 기능 상위 N개의 일별 토큰 — 빈 날은 0으로 채운다. */
export function featureTrends(rows: UsageDailyRow[], today: Date, days = DAYS, top = TREND_FEATURES) {
  const labels: string[] = [];
  const keys: string[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
    const key = isoLocal(d);
    keys.push(key);
    labels.push(key.slice(5));
  }
  const byFeature = new Map<string, Map<string, number>>();
  const totals = new Map<string, number>();
  for (const r of rows) {
    if (r.tier !== "T2") continue;
    const tokens = r.tokens_in + r.tokens_out;
    const m = byFeature.get(r.feature) ?? new Map<string, number>();
    m.set(r.day, (m.get(r.day) ?? 0) + tokens);
    byFeature.set(r.feature, m);
    totals.set(r.feature, (totals.get(r.feature) ?? 0) + tokens);
  }
  return [...totals.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, top)
    .map(([feature]) => ({ feature, labels, values: keys.map((k) => byFeature.get(feature)?.get(k) ?? 0) }));
}

function money(n: number): string {
  return `$${n < 0.01 && n > 0 ? n.toFixed(4) : n.toFixed(2)}`;
}

type Prices = Record<string, { in: number; out: number }>;

/** 단가 칸 초안 → 저장할 표. 둘 다 비우면 수정 해제(내장 단가로), 하나라도 숫자가 아니면 null(저장 안 함). */
export function applyPriceDraft(prices: Prices, model: string, inRaw: string, outRaw: string): Prices | null {
  const next = { ...prices };
  if (inRaw.trim() === "" && outRaw.trim() === "") {
    delete next[model];
    return next;
  }
  const i = Number(inRaw);
  const o = Number(outRaw);
  if (inRaw.trim() === "" || outRaw.trim() === "" || !Number.isFinite(i) || !Number.isFinite(o) || i < 0 || o < 0) return null;
  next[model] = { in: i, out: o };
  return next;
}

/** 설정 `ai_model_prices` 편집 — 이 기간에 실제로 쓴 원격 모델만 줄로(모르는 모델 = 비용 미상 표시). */
function PriceEditor({ rows, onSaved }: { rows: UsageDailyRow[]; onSaved: () => void }) {
  const [prices, setPrices] = useState<Prices>({});
  const [drafts, setDrafts] = useState<Record<string, { in: string; out: string }>>({});
  useEffect(() => {
    void callSilent<Record<string, unknown>>("settings_get_all")
      .then((s) => {
        const v = s?.ai_model_prices;
        if (v && typeof v === "object" && !Array.isArray(v)) setPrices(v as Prices);
      })
      .catch(() => {}); // silent-ok: callSilent 가 진단 로그에 남겼다 — 편집기는 빈 표로 시작
  }, []);
  const models = useMemo(() => {
    const m = new Map<string, boolean>();
    for (const r of rows) {
      if (r.tier !== "T2" || !r.model || r.provider === "ollama") continue;
      m.set(r.model, (m.get(r.model) ?? false) || r.est_cost === undefined);
    }
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [rows]);
  if (models.length === 0) return null;

  const commit = async (model: string) => {
    const d = drafts[model];
    if (!d) return;
    const next = applyPriceDraft(prices, model, d.in, d.out);
    if (!next) return;
    const prev = prices;
    setPrices(next);
    setDrafts((ds) => {
      const rest = { ...ds };
      delete rest[model];
      return rest;
    });
    try {
      await call("settings_set", { entries: { ai_model_prices: next } });
      onSaved();
    } catch {
      setPrices(prev); // 함정 9 — call() 이 토스트를 띄웠다
    }
  };
  const cell = (model: string, side: "in" | "out") => (
    <input
      type="number"
      className="field"
      min={0}
      step="any"
      style={{ width: 90 }}
      aria-label={`${model} ${t(side === "in" ? "ai.eff_price_in" : "ai.eff_price_out")}`}
      data-testid={`ai-eff-price-${side}`}
      placeholder={t("ai.eff_price_builtin")}
      value={drafts[model]?.[side] ?? (prices[model] ? String(prices[model][side]) : "")}
      onChange={(e) => {
        const v = e.target.value;
        setDrafts((ds) => {
          const cur = ds[model] ?? { in: prices[model] ? String(prices[model].in) : "", out: prices[model] ? String(prices[model].out) : "" };
          return { ...ds, [model]: { ...cur, [side]: v } };
        });
      }}
      onBlur={() => void commit(model)}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
      }}
    />
  );
  return (
    <details data-testid="ai-eff-prices" style={{ fontSize: "var(--text-sm)" }}>
      <summary style={{ cursor: "pointer", fontWeight: 600 }}>{t("ai.eff_prices_title")}</summary>
      <div style={{ fontSize: "var(--text-xs)", color: "var(--muted)", margin: "var(--space-2) 0" }}>{t("ai.eff_prices_hint")}</div>
      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto auto", gap: "var(--space-2)", alignItems: "center" }}>
        <span />
        <span style={{ fontSize: "var(--text-xs)", color: "var(--muted)" }}>{t("ai.eff_price_in")}</span>
        <span style={{ fontSize: "var(--text-xs)", color: "var(--muted)" }}>{t("ai.eff_price_out")}</span>
        {models.map(([model, unpriced]) => (
          <div key={model} style={{ display: "contents" }}>
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={model}>
              {model}
              {unpriced && !prices[model] ? <span style={{ color: "var(--faint)" }}> · {t("ai.eff_price_unknown")}</span> : null}
            </span>
            {cell(model, "in")}
            {cell(model, "out")}
          </div>
        ))}
      </div>
    </details>
  );
}

/** 오너 지표(PLAN-2026-10-30 W7) — 챗 교정 신호 같은 로그에서 센 최근 30일 비율. 분모는 AI 응답 수. */
function ChatMetricsLine() {
  const [m, setM] = useState<ChatMetrics | null>(null);
  useEffect(() => {
    let alive = true;
    void callSilent<ChatMetrics>("chat_metrics", { days: 30 })
      .then((r) => alive && setM(r))
      .catch(() => {
        // silent-ok: callSilent 가 진단을 남겼다 — 지표 줄만 숨는다.
      });
    return () => {
      alive = false;
    };
  }, []);
  if (!m?.answers) return null;
  const pct = (n: number) => `${Math.round((n / m.answers) * 100)}%`;
  return (
    <div style={{ fontSize: "var(--text-xs)", color: "var(--muted)" }} data-testid="ai-eff-chat-metrics">
      {t("brain.chat_metrics", { days: m.days, n: m.answers, down: pct(m.down), regen: pct(m.regen), cap: pct(m.loop_cap), cited: pct(m.cited) })}
    </div>
  );
}

export function EfficiencyTab() {
  const [report, setReport] = useState<AiEfficiencyReport | null>(null);
  const [failed, setFailed] = useState(false);
  const [rev, setRev] = useState(0); // 단가를 고치면 다시 읽는다 — 비용은 조회 때 계산된다

  useEffect(() => {
    let cancelled = false;
    void callSilent<AiEfficiencyReport>("ai_efficiency_report", { days: DAYS })
      .then((res) => {
        if (!cancelled && res) setReport(res);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [rev]);

  const trends = useMemo(() => (report ? featureTrends(report.rows, new Date()) : []), [report]);

  if (failed) {
    return <div data-testid="ai-eff-failed" style={{ padding: "var(--space-5)", color: "var(--muted)" }}>{t("ai.eff_load_failed")}</div>;
  }
  if (!report) return null;

  const none = t("ai.eff_none");
  const q = report.quality;
  const estimated = report.rows.reduce((n, r) => n + r.estimated_calls, 0);

  return (
    <div className="scroll" data-testid="ai-eff-panel" style={{ flex: 1, overflow: "auto", padding: "var(--space-5)", display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
      <div style={{ display: "flex", gap: "var(--space-3)" }}>
        <Stat
          testId="ai-eff-week-cost"
          label={t("ai.eff_week_cost")}
          value={money(report.week_remote_cost)}
          detail={report.week_unpriced_calls > 0 ? t("ai.eff_unpriced", { count: report.week_unpriced_calls }) : undefined}
        />
        <Stat
          testId="ai-eff-local-pct"
          label={t("ai.eff_local_pct", { days: report.days })}
          value={report.local_pct === undefined ? none : `${Math.round(report.local_pct)}%`}
        />
        <Stat
          testId="ai-eff-correction"
          label={t("ai.eff_correction_rate", { days: q.window_days })}
          value={q.correction_rate === undefined ? none : `${Math.round(q.correction_rate * 100)}%`}
          detail={t("ai.eff_correction_detail", { moves: q.tidy_moves, corrections: q.corrections, undos: q.undos })}
        />
      </div>
      <ChatMetricsLine />

      <div data-testid="ai-eff-savings" style={{ fontSize: "var(--text-sm)" }}>
        <div>{t("ai.eff_savings", { tokens: report.savings.tokens_saved.toLocaleString(), cost: money(report.savings.cost_saved) })}</div>
        <div style={{ fontSize: "var(--text-xs)", color: "var(--muted)" }}>{t("ai.eff_savings_formula")}</div>
      </div>

      {report.rows.length === 0 ? (
        <div data-testid="ai-eff-empty" style={{ color: "var(--muted)", fontSize: "var(--text-sm)" }}>{t("ai.eff_empty")}</div>
      ) : (
        <>
          <div style={{ fontSize: "var(--text-sm)", fontWeight: 600 }}>{t("ai.eff_trend_title", { days: report.days })}</div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: "var(--space-3)" }}>
            {trends.map((tr) => {
              const n = tr.labels.length;
              const spec: ChartSpec = { id: tr.feature || "_", type: "line", title: tr.feature || t("ai.eff_feature_unknown"), x: `A1:A${n}`, series: [`B1:B${n}`] };
              const doc = tableToSheetDoc(tr.labels.map((l, i) => [l, String(tr.values[i])]));
              return (
                <div key={tr.feature} data-testid="ai-eff-trend">
                  <Suspense fallback={null}>
                    <SheetChart spec={spec} doc={doc} height={110} compact />
                  </Suspense>
                </div>
              );
            })}
          </div>
          {estimated > 0 ? <div style={{ fontSize: "var(--text-xs)", color: "var(--faint)" }}>{t("ai.eff_estimated_note", { count: estimated })}</div> : null}
          <PriceEditor rows={report.rows} onSaved={() => setRev((n) => n + 1)} />
          <div>
            <button
              type="button"
              className="btn"
              data-testid="ai-eff-export-csv"
              onClick={() => void exportSheetAsCsv(tableToSheetDoc(reportCsvTable(report.rows)), `ai-efficiency-${report.days}d.csv`)}
            >
              {t("ai.eff_export_csv")}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
