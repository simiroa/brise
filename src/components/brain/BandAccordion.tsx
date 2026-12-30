/**
 * 세컨드 브레인 상태 띠의 아코디언 한 칸(시안 F) — 머리줄(▸ · 점 · 이름 · 한 줄 요약)을 누르면 펼쳐진다. 기본은 접힘.
 */
import { useState, type ReactNode } from "react";
import "./brainBand.css";

export function BandAccordion({ testId, label, summary, dot, children }: { testId: string; label: string; summary?: ReactNode; dot?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="bsb__acc" data-testid={testId} data-open={open}>
      <button type="button" className="bsb__acc-h" aria-expanded={open} data-testid={`${testId}-head`} onClick={() => setOpen((o) => !o)}>
        <span className="bsb__chev" aria-hidden>
          {open ? "▾" : "▸"}
        </span>
        {dot && <span className="bsb__dot" aria-hidden />}
        <span className="bsb__lbl" data-testid={`${testId}-label`}>
          {label}
        </span>
        {summary != null && <span className="bsb__sum">{summary}</span>}
      </button>
      {open && <div className="bsb__acc-b">{children}</div>}
    </div>
  );
}
