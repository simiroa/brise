import { describe, expect, it } from "vitest";
import { parseText } from "./text";
import { buildProposal, isNoop } from "./proposal";
import type { DiagramV2 } from "./model";

const m = (t: string, prev?: DiagramV2): DiagramV2 => {
  const r = parseText(t, prev);
  if (!r.ok) throw new Error("fixture");
  return r.diagram;
};

describe("AI 유령 제안", () => {
  const live: DiagramV2 = {
    ...m("루트 ^n1\n  하나 ^n2\n  둘 ^n3\n    -> 하나: 영향"),
    pos: { n2: [1, 2], n3: [3, 4] },
  };
  live.nodes = live.nodes.map((n) => (n.id === "n2" ? { ...n, color: "warn", link: { noteId: "N" } } : n));

  it("같은 id 는 live 의 색·링크·위치를 이어받고, 추가/변경/삭제를 가른다", () => {
    // AI 출력: 하나 라벨 변경, 둘 삭제, 셋 추가
    // AI 쪽은 source 를 prev 로 파싱하므로 새 id 가 live 의 어떤 id 와도 안 겹친다
    const incoming = m("루트 ^n1\n  하나 바뀜 ^n2\n  셋", live);
    const p = buildProposal(live, incoming);
    expect([...p.added]).toEqual(["n4"]);
    expect([...p.changed]).toEqual(["n2"]);
    expect([...p.removed]).toEqual(["n3"]);
    const n2 = p.next.nodes.find((n) => n.id === "n2")!;
    expect(n2).toMatchObject({ label: "하나 바뀜", color: "warn", link: { noteId: "N" } });
    expect(p.next.pos).toEqual({ n2: [1, 2] });
    // 겹친 그림에는 지워질 노드가 흐리게 남는다
    expect(p.shown.nodes.map((n) => n.id)).toContain("n3");
    expect(p.next.nodes.map((n) => n.id)).not.toContain("n3");
  });

  it("같은 (from,to) 연결은 live 의 id 를 이어받아 변경으로 안 센다", () => {
    const incoming = m("루트 ^n1\n  하나 ^n2\n  둘 ^n3\n    -> 하나: 영향");
    const p = buildProposal(live, incoming);
    expect(p.next.edges.map((e) => e.id)).toEqual([live.edges[0].id]);
    expect(isNoop(p)).toBe(true);
  });

  it("끊긴 연결(없는 노드)은 버린다", () => {
    const incoming = { ...m("루트 ^n1"), edges: [{ id: "x", from: "n1", to: "nope" }] };
    expect(buildProposal(live, incoming).next.edges).toEqual([]);
  });
});
