/** 숫자 한 칸 — 작은 이름 + 큰 값 + 선택 보조 줄. AI 기록 효율 탭 · 세컨드 브레인 설정. */
export function Stat({ label, value, detail, testId }: { label: string; value: string; detail?: string; testId: string }) {
  return (
    <div data-testid={testId} style={{ flex: "1 1 0", minWidth: 0, padding: "var(--space-3)", border: "1px solid var(--divider)", borderRadius: "var(--radius-sm)" }}>
      <div style={{ fontSize: "var(--text-xs)", color: "var(--muted)" }}>{label}</div>
      <div style={{ fontSize: "var(--text-section)", fontWeight: 600 }}>{value}</div>
      {detail ? <div style={{ fontSize: "var(--text-xs)", color: "var(--faint)" }}>{detail}</div> : null}
    </div>
  );
}
