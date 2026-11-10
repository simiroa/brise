import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AiEfficiencyReport, UsageDailyRow } from "../../lib/commands.gen";

// 함정 8: lib/invoke 를 목할 땐 callSilent 도 넣는다.
const callMock = vi.fn();
vi.mock("../../lib/invoke", () => ({
  call: (...args: unknown[]) => callMock(...args),
  callSilent: (...args: unknown[]) => callMock(...args),
  emitNotice: vi.fn(),
}));
const exportMock = vi.fn(async () => {});
vi.mock("../../lib/sheet/exportCsv", () => ({ exportSheetAsCsv: (...a: unknown[]) => exportMock(...(a as [])) }));
// recharts 는 jsdom 에서 크기가 0 이라 무의미 — 차트는 개수만 본다.
vi.mock("../../lazySurfaces", () => ({ SheetChart: ({ spec }: { spec: { title?: string } }) => <div data-testid="chart">{spec.title}</div> }));

import { EfficiencyTab, applyPriceDraft, featureTrends, reportCsvTable, tableToSheetDoc } from "./EfficiencyTab";
import { toCsv } from "../../lib/sheet/csv";

function row(o: Partial<UsageDailyRow>): UsageDailyRow {
  return { day: "2026-11-03", feature: "generate", tier: "T2", provider: "openai", model: "gpt-4o-mini", calls: 1, ok: 1, err: 0, tokens_in: 10, tokens_out: 5, estimated_calls: 0, ...o };
}

function report(o: Partial<AiEfficiencyReport> = {}): AiEfficiencyReport {
  return {
    days: 30,
    rows: [row({}), row({ feature: "automation", tokens_in: 1000 }), row({ tier: "T0", provider: "", model: "", tokens_in: 0, tokens_out: 0 })],
    week_remote_cost: 0.75,
    week_unpriced_calls: 2,
    local_pct: 33.4,
    quality: { window_days: 14, tidy_moves: 4, corrections: 1, undos: 0, correction_rate: 0.25 },
    savings: { skipped_calls: 1, unestimated_calls: 0, tokens_saved: 15, cost_saved: 0.001 },
    ...o,
  };
}

describe("EfficiencyTab", () => {
  beforeEach(() => {
    callMock.mockReset();
    exportMock.mockReset();
  });

  it("shows the three numbers, one trend chart per remote feature, and asks for 30 days", async () => {
    callMock.mockResolvedValue(report());
    render(<EfficiencyTab />);
    expect((await screen.findByTestId("ai-eff-week-cost")).textContent).toContain("$0.75");
    expect((screen.getByTestId("ai-eff-local-pct")).textContent).toContain("33%");
    expect((screen.getByTestId("ai-eff-correction")).textContent).toContain("25%");
    expect(callMock).toHaveBeenCalledWith("ai_efficiency_report", { days: 30 });
    // T0 행은 원격 추세가 아니다 → 차트 2개(automation 이 토큰이 많아 먼저)
    const charts = screen.getAllByTestId("chart");
    expect(charts.map((c) => c.textContent)).toEqual(["automation", "generate"]);
  });

  it("shows a dash, not 0%, when there is no correction rate or local share", async () => {
    callMock.mockResolvedValue(report({ local_pct: undefined, quality: { window_days: 14, tidy_moves: 0, corrections: 0, undos: 0 } }));
    render(<EfficiencyTab />);
    expect((await screen.findByTestId("ai-eff-correction")).textContent).not.toContain("0%");
    expect((screen.getByTestId("ai-eff-local-pct")).textContent).toContain("—");
  });

  it("shows the empty message and no export button when nothing is recorded", async () => {
    callMock.mockResolvedValue(report({ rows: [] }));
    render(<EfficiencyTab />);
    expect(await screen.findByTestId("ai-eff-empty")).toBeTruthy();
    expect(screen.queryByTestId("ai-eff-export-csv")).toBeNull();
  });

  it("shows a failure line when the query rejects", async () => {
    callMock.mockRejectedValue(new Error("boom"));
    render(<EfficiencyTab />);
    expect(await screen.findByTestId("ai-eff-failed")).toBeTruthy();
  });

  it("exports a CSV of the aggregate rows only", async () => {
    callMock.mockResolvedValue(report());
    render(<EfficiencyTab />);
    fireEvent.click(await screen.findByTestId("ai-eff-export-csv"));
    await waitFor(() => expect(exportMock).toHaveBeenCalledTimes(1));
    const [doc, name] = exportMock.mock.calls[0] as unknown as [ReturnType<typeof tableToSheetDoc>, string];
    expect(name).toBe("ai-efficiency-30d.csv");
    const csv = toCsv(doc);
    expect(csv.split(/\r?\n/)[0]).toBe("day,feature,tier,provider,model,calls,ok,err,tokens_in,tokens_out,estimated_calls,ms_p50,est_cost");
    expect(csv.split(/\r?\n/).filter(Boolean)).toHaveLength(4);
  });
});

describe("model price editor", () => {
  beforeEach(() => callMock.mockReset());
  const route = (setResult: () => Promise<unknown>) =>
    callMock.mockImplementation((cmd: string) =>
      cmd === "settings_get_all" ? Promise.resolve({}) : cmd === "settings_set" ? setResult() : Promise.resolve(report({ rows: [row({ est_cost: undefined })] }))
    );

  it("saves a price for a used model and re-reads the report so costs recompute", async () => {
    route(() => Promise.resolve(true));
    render(<EfficiencyTab />);
    const [inp] = await screen.findAllByTestId("ai-eff-price-in");
    const [out] = screen.getAllByTestId("ai-eff-price-out");
    fireEvent.change(inp, { target: { value: "1" } });
    fireEvent.blur(inp); // 출력 칸이 비어 있으면 저장하지 않는다
    fireEvent.change(out, { target: { value: "2.5" } });
    fireEvent.blur(out);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("settings_set", { entries: { ai_model_prices: { "gpt-4o-mini": { in: 1, out: 2.5 } } } }));
    expect(callMock.mock.calls.filter((c) => c[0] === "settings_set")).toHaveLength(1);
    await waitFor(() => expect(callMock.mock.calls.filter((c) => c[0] === "ai_efficiency_report")).toHaveLength(2));
  });

  it("rolls the field back when saving fails", async () => {
    route(() => Promise.reject(new Error("nope")));
    render(<EfficiencyTab />);
    const [inp] = await screen.findAllByTestId("ai-eff-price-in");
    const [out] = screen.getAllByTestId("ai-eff-price-out");
    fireEvent.change(inp, { target: { value: "1" } });
    fireEvent.change(out, { target: { value: "2" } });
    fireEvent.blur(out);
    await waitFor(() => expect((screen.getAllByTestId("ai-eff-price-in")[0] as HTMLInputElement).value).toBe(""));
  });
});

describe("pure helpers", () => {
  it("applyPriceDraft sets, clears on both blank, and refuses partial or negative input", () => {
    expect(applyPriceDraft({}, "m", "1", "2")).toEqual({ m: { in: 1, out: 2 } });
    expect(applyPriceDraft({ m: { in: 1, out: 2 } }, "m", "", " ")).toEqual({});
    expect(applyPriceDraft({}, "m", "1", "")).toBeNull();
    expect(applyPriceDraft({}, "m", "-1", "2")).toBeNull();
  });

  it("featureTrends fills missing days with 0 and keeps only the top features by remote tokens", () => {
    const rows = [row({ feature: "a", day: "2026-11-03", tokens_in: 1, tokens_out: 0 }), row({ feature: "b", day: "2026-11-01", tokens_in: 50, tokens_out: 0 }), row({ feature: "c", tier: "T1", tokens_in: 999 })];
    const tr = featureTrends(rows, new Date(2026, 10, 3), 3, 4);
    expect(tr.map((t) => t.feature)).toEqual(["b", "a"]);
    expect(tr[0].labels).toEqual(["11-01", "11-02", "11-03"]);
    expect(tr[0].values).toEqual([50, 0, 0]);
    expect(tr[1].values).toEqual([0, 0, 1]);
  });

  it("reportCsvTable leaves unknown cost and p50 blank instead of 0", () => {
    const t = reportCsvTable([row({ ms_p50: undefined, est_cost: undefined })]);
    expect(t[1].slice(-2)).toEqual(["", ""]);
  });
});
