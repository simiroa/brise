import { lineDiff, type DiffLine } from "./lineDiff";

/**
 * 섹션 고치기의 **덩어리**(hunk) 고르기(chat-answer-ui W9) — 바뀐 줄이 이어진 한 토막이 한 덩어리. 표·코드 울타리 안에서 떨어진 변화는 한 덩어리로
 * 묶는다(반만 적용하면 표·울타리가 깨진다). 줄 단위로는 고르지 않는다.
 *
 * 합치기(`composeHunks`)는 **바이트를 지킨다**: 고르지 않은 줄은 지금 본문의 글자·줄끝(LF/CRLF) 그대로, 넣는 줄만 그 본문의 줄끝을 쓰고,
 * 끝의 빈 줄·개행은 지금 본문의 것. 전부 고르면 합치지 않고 제안 본문 그대로다(호출자가 `null` 을 본다) — 예전 적용과 바이트까지 같다.
 */
export type HunkPart = { kind: "same"; lines: DiffLine[] } | { kind: "hunk"; index: number; lines: DiffLine[] };

export interface Hunks {
  parts: HunkPart[];
  count: number;
  /** 400줄을 넘어 꼬리를 견주지 못했다 — 고를 수 없다(전부 적용만). */
  truncated: boolean;
}

/** 본문의 sha256 앞 16자 — 쓰기 제안의 `base_sha`(repo/pet/writes.rs)와 견줘 "제안 때 본문 그대로인가"를 본다. */
export async function sha16(text: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(d.slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
}

interface RawLine {
  text: string;
  eol: string;
}

const TAIL = /(?:\r?\n[ \t]*)*$/;

/** 글 = 알맹이 + 끝의 빈 줄·개행. */
function split(raw: string): { lines: RawLine[]; tail: string } {
  const tail = TAIL.exec(raw)?.[0] ?? "";
  const core = raw.slice(0, raw.length - tail.length);
  const bits = core.split(/(\r?\n)/);
  const lines: RawLine[] = [];
  for (let i = 0; i < bits.length; i += 2) lines.push({ text: bits[i], eol: bits[i + 1] ?? "" });
  return { lines: core ? lines : [], tail };
}

/** 줄마다 든 울타리·표의 번호(없으면 0) — 닫히지 않은 울타리는 끝까지. */
function blocks(lines: string[]): number[] {
  const out: number[] = [];
  let id = 0;
  let fence = 0;
  let table = 0;
  for (const raw of lines) {
    const l = raw.trimStart();
    if (l.startsWith("```") || l.startsWith("~~~")) {
      if (fence) {
        out.push(fence);
        fence = 0;
      } else out.push((fence = ++id));
      table = 0;
      continue;
    }
    if (fence) {
      out.push(fence);
      continue;
    }
    if (l.startsWith("|")) out.push((table ||= ++id));
    else {
      table = 0;
      out.push(0);
    }
  }
  return out;
}

/** 지금 본문과 제안 본문의 덩어리들. */
export function hunksOf(base: string, next: string): Hunks {
  const a = split(base).lines.map((l) => l.text);
  const b = split(next).lines.map((l) => l.text);
  const diff = lineDiff(a.join("\n"), b.join("\n"));
  const truncated = diff.truncated;
  // 빈 글은 줄이 없다 — lineDiff 는 빈 글을 빈 줄 하나로 본다(같은 줄이면 둘 다 빈 글).
  const lines = diff.lines.filter((l) => l.text !== "" || (l.op === "add" ? b.length > 0 : a.length > 0));
  const inA = blocks(a);
  const inB = blocks(b);
  // 줄마다 든 표·울타리(지금 쪽 `a`, 제안 쪽 `b`).
  let i = 0;
  let j = 0;
  const where = lines.map((l) => (l.op === "same" ? [inA[i++], inB[j++]] : l.op === "del" ? [inA[i++], 0] : [0, inB[j++]]));
  const runs: { op: "same" | "hunk"; from: number; to: number }[] = [];
  lines.forEach((l, k) => {
    const op = l.op === "same" ? "same" : "hunk";
    const last = runs[runs.length - 1];
    if (last?.op === op) last.to = k + 1;
    else runs.push({ op, from: k, to: k + 1 });
  });
  const touches = (r: { from: number; to: number }, side: 0 | 1, id: number) => where.slice(r.from, r.to).some((w) => w[side] === id);
  // 두 덩어리 사이의 같은 줄이 전부 한 표·울타리 안이고 양쪽 다 거기 걸쳐 있으면 하나로.
  for (let k = 1; k + 1 < runs.length; ) {
    const [p, mid, n] = [runs[k - 1], runs[k], runs[k + 1]];
    const same = ([0, 1] as const).some((side) => {
      const id = where[mid.from][side];
      return id > 0 && where.slice(mid.from, mid.to).every((w) => w[side] === id) && touches(p, side, id) && touches(n, side, id);
    });
    if (mid.op === "same" && same) runs.splice(k - 1, 3, { op: "hunk", from: p.from, to: n.to });
    else k++;
  }
  let count = 0;
  const parts = runs.map((r): HunkPart => (r.op === "same" ? { kind: "same", lines: lines.slice(r.from, r.to) } : { kind: "hunk", index: count++, lines: lines.slice(r.from, r.to) }));
  return { parts, count, truncated };
}

/** 고른 덩어리만 반영한 본문. 전부 고르면 null(제안 본문을 그대로 쓴다), 하나도 안 고르면 지금 본문. */
export function composeHunks(base: string, next: string, on: boolean[]): string | null {
  if (on.every(Boolean)) return null;
  const { lines: raw, tail } = split(base);
  const crlf = raw.filter((l) => l.eol === "\r\n").length;
  const eol = crlf * 2 > raw.length ? "\r\n" : "\n";
  const out: RawLine[] = [];
  let i = 0;
  for (const p of hunksOf(base, next).parts) {
    const take = p.kind === "hunk" && on[p.index];
    for (const l of p.lines) {
      if (l.op === "add") {
        if (take) out.push({ text: l.text, eol });
        continue;
      }
      const keep = raw[i++];
      if (l.op === "same" || !take) out.push(keep);
    }
  }
  // 중간 줄엔 줄끝이 있어야 하고(지금 본문의 마지막 줄이 중간으로 올 수 있다) 끝은 지금 본문의 꼬리.
  return out.map((l, k) => l.text + (k === out.length - 1 ? "" : l.eol || eol)).join("") + tail;
}
