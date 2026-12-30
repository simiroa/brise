import type { DiffLine, lineDiff } from "../../../lib/lineDiff";
import type { Hunks } from "../../../lib/hunks";
import { t } from "../../../i18n/t";
import "./chatBlocks.css";

type Row = DiffLine | { op: "gap"; n: number };

/** 같은 줄이 길게 이어지면 앞뒤 한 줄만 두고 접는다 — 좁은 폭에서 바뀐 곳만 보이게. */
function fold(run: DiffLine[], head: 0 | 1, tail: 0 | 1): Row[] {
  return run.length > head + tail + 1 ? [...run.slice(0, head), { op: "gap", n: run.length - head - tail }, ...run.slice(run.length - tail)] : run;
}

function compact(lines: DiffLine[]): Row[] {
  const out: Row[] = [];
  for (let i = 0; i < lines.length; ) {
    if (lines[i].op !== "same") {
      out.push(lines[i++]);
      continue;
    }
    let j = i;
    while (j < lines.length && lines[j].op === "same") j++;
    out.push(...fold(lines.slice(i, j), i > 0 ? 1 : 0, j < lines.length ? 1 : 0));
    i = j;
  }
  return out;
}

function Line({ l }: { l: Row }) {
  if (l.op === "gap") return <div className="chat-writes__gap">{t("search.chat_write_same_lines", { n: l.n })}</div>;
  return (
    <div data-op={l.op}>
      <span aria-hidden>{l.op === "add" ? "+" : l.op === "del" ? "−" : " "}</span>
      {l.text || " "}
    </div>
  );
}

/** 덩어리 고르기(W9) — 바뀐 덩어리마다 체크 하나. 보이는 줄과 체크는 같은 `hunksOf` 결과다. */
export function HunkLines({ hunks, on, onToggle, disabled }: { hunks: Hunks; on: boolean[]; onToggle: (i: number) => void; disabled?: boolean }) {
  return (
    <div className="chat-writes__diff" data-testid="chat-write-diff" role="group" aria-label={t("search.chat_write_diff_label")}>
      {hunks.parts.map((p, k) =>
        p.kind === "same" ? (
          fold(p.lines, k > 0 ? 1 : 0, k < hunks.parts.length - 1 ? 1 : 0).map((l, i) => <Line key={`${k}-${i}`} l={l} />)
        ) : (
          <label key={k} className="chat-writes__hunk" data-testid="chat-write-hunk" data-off={on[p.index] ? undefined : ""}>
            <input type="checkbox" checked={on[p.index]} disabled={disabled} aria-label={t("search.chat_write_hunk_pick", { n: p.index + 1 })} onChange={() => onToggle(p.index)} />
            <span>
              {p.lines.map((l, i) => (
                <Line key={i} l={l} />
              ))}
            </span>
          </label>
        ),
      )}
    </div>
  );
}

/** 줄 차이 한 벌 — 쓰기 미리보기(W3)와 노트 본문 차이(W8)가 같이 쓴다. */
export function DiffLines({ diff, testId }: { diff: ReturnType<typeof lineDiff>; testId?: string }) {
  return (
    <div className="chat-writes__diff" data-testid={testId} aria-label={t("search.chat_write_diff_label")}>
      {compact(diff.lines).map((l, i) => (
        <Line key={i} l={l} />
      ))}
      {diff.truncated ? <div className="chat-writes__gap">{t("search.chat_write_diff_truncated")}</div> : null}
    </div>
  );
}
