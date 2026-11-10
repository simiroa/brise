import { describe, it, expect } from "vitest";
import { mdSerializeEditor, createMarkdownEditor } from "./mdSerialize";

/**
 * 지식 봉투 K4(주장 단위 출처) 왕복 가드 — 인용 노드를 스키마에 넣기 **전에** 깔았다.
 * 이 본문들의 첫 저장 결과(m1)를 스냅숏으로 박아 두고, 스키마를 바꾼 뒤에도 바이트 하나 달라지지 않는지 본다.
 * 특히 사용자가 이미 쓴 `[^…]`(짝이 있든 없든)는 글자 그대로여야 한다 — 인용은 우리만 쓰는 섬으로만 읽는다.
 */
const CORPUS: Record<string, string> = {
  plain: "그냥 문단.\n\n둘째 문단에 **굵게** 와 *기울임*.",
  user_footnote_paired: "본문에 각주[^1] 가 있다.\n\n[^1]: 사용자가 쓴 정의 줄",
  user_footnote_unpaired: "짝 없는 각주[^메모] 표시와 [^ 공백] 모양.",
  user_footnote_key_like_uuid: "열쇠처럼 생긴 글[^0d8f1e2a-1111-2222-3333-444455556666] 도 글자 그대로.",
  code_block: "```md\n코드 속 [^x] 와 <span data-cite=\"k\"></span>\n```",
  inline_code: "인라인 `[^y]` 코드.",
  table: "| 가 | 나 |\n| --- | --- |\n| [^1] | 셀 |",
  footnote_island: '앞 <span data-footnote="att-1">각주 글</span> 뒤',
  date_island: '약속 <span data-date="d-1">내일</span>',
  task_list: "- [ ] 할 일 [^z]\n- [x] 끝",
  link_note: "[노트](note://abc) 와 [^링크]",
};

function firstSave(md: string): { m1: string; m2: string; types: Set<string> } {
  const e1 = createMarkdownEditor(md, true);
  const m1 = mdSerializeEditor(e1);
  const types = new Set<string>();
  const walk = (n: { type?: string; content?: unknown[] }) => {
    if (n.type) types.add(n.type);
    (n.content as { type?: string; content?: unknown[] }[] | undefined)?.forEach(walk);
  };
  walk(e1.getJSON());
  e1.destroy();
  const e2 = createMarkdownEditor(m1, true);
  const m2 = mdSerializeEditor(e2);
  e2.destroy();
  return { m1, m2, types };
}

describe("K4 인용 노드 — 우리 섬만 노드, 두 번 왕복 바이트 동일", () => {
  it("빈 섬 `<span data-cite>` 은 citation 노드로 읽히고 그대로 쓰인다", () => {
    const md = '수면은 7시간이 좋다<span data-cite="note-1"></span> 그리고 [^사용자] 각주.';
    const { m1, m2, types } = firstSave(md);
    expect(types.has("citation")).toBe(true);
    expect(m1).toContain('<span data-cite="note-1"></span>');
    // 사용자의 `[^…]` 는 인용이 아니다 — 기존 저장 규칙 그대로(대괄호 이스케이프, K4 이전과 같은 바이트 — 위 스냅숏 가드).
    expect(m1).toContain(String.raw`\[^사용자\]`);
    expect(m2).toBe(m1);
  });

  it("안에 글자가 든 data-cite 섬은 인용이 아니다(우리 모양이 아님) — 노드로 바꾸지 않는다", () => {
    const { types } = firstSave('앞 <span data-cite="x">글자</span> 뒤');
    expect(types.has("citation")).toBe(false);
  });
});

describe("K4 왕복 가드 — 인용 노드 도입 전후 바이트 동일", () => {
  for (const [name, md] of Object.entries(CORPUS)) {
    it(name, () => {
      const { m1, m2, types } = firstSave(md);
      expect(m1).toMatchSnapshot();
      expect(m2).toBe(m1);
      expect(types.has("citation"), "사용자 글은 인용 노드가 되지 않는다").toBe(false);
    });
  }
});
