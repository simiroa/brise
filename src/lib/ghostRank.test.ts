import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useSettingsStore } from "../stores/settings";
import { GHOST_DISMISSED, GHOST_USED, noteGhost, rankGhosts } from "./ghostRank";

const KEY = "brise.ghostRank.v1";
beforeEach(() => {
  localStorage.clear();
  useSettingsStore.setState({ chatGhostSuggest: true, activeWorkspaceId: "w1" });
});
afterEach(() => void vi.useRealTimers());
const times = (n: number, s: string, d: number) => {
  for (let i = 0; i < n; i++) noteGhost(s, d);
};

it("자주 쓴 것이 묶음 안에서 위로, 같으면 원래(최근) 순서. 묶음 순서는 그대로", () => {
  times(2, "여행 노트  보여줘", GHOST_USED); // 여백은 후보처럼 접는다
  times(5, "예시 하나", GHOST_USED);
  expect(rankGhosts([["이어 묻기"], ["이번 주 일정", "이번 달 일정", "여행 노트 보여줘"], ["예시 둘", "예시 하나"]]).all).toEqual([
    "이어 묻기",
    "여행 노트 보여줘",
    "이번 주 일정",
    "이번 달 일정",
    "예시 하나",
    "예시 둘",
  ]);
});

it("두 번 지우면 묶음 안에서만, 세 번 지우면 맨 뒤 — 없애지는 않는다. 빈 입력에는 세 번 지운 것을 안 띄운다", () => {
  times(2, "가가", GHOST_DISMISSED);
  expect(rankGhosts([["가가", "나나"], ["다다"]])).toEqual({ all: ["나나", "가가", "다다"], first: "나나" });
  noteGhost("가가", GHOST_DISMISSED);
  expect(rankGhosts([["가가"], ["다다"]])).toEqual({ all: ["다다", "가가"], first: null });
  times(2, "가가", GHOST_USED); // 다시 쓰면 돌아온다
  expect(rankGhosts([["가가"], ["다다"]]).first).toBe("가가");
});

it("시간이 지나면 옅어진다", () => {
  vi.useFakeTimers({ toFake: ["Date"], now: 0 });
  times(3, "옛 질문", GHOST_USED);
  vi.setSystemTime(90 * 86_400_000);
  noteGhost("새 질문", GHOST_USED);
  expect(rankGhosts([["옛 질문", "새 질문"]]).all).toEqual(["새 질문", "옛 질문"]);
});

it("노트북마다 따로, 꺼져 있으면 안 쌓고, 문장은 저장하지 않으며, 후보가 새로 생기지 않는다", () => {
  noteGhost("비밀 질문", GHOST_USED);
  expect(localStorage.getItem(KEY)).not.toContain("비밀");
  expect(rankGhosts([["다른 것", "비밀 질문"]]).all[0]).toBe("비밀 질문");
  expect(rankGhosts([["다른 것"]]).all).toEqual(["다른 것"]); // 지운 대화의 글은 점수가 남아도 안 나온다
  useSettingsStore.setState({ activeWorkspaceId: "w2" });
  expect(rankGhosts([["다른 것", "비밀 질문"]]).all[0]).toBe("다른 것");
  useSettingsStore.setState({ chatGhostSuggest: false });
  const before = localStorage.getItem(KEY);
  noteGhost("다른 것", GHOST_USED);
  expect(localStorage.getItem(KEY)).toBe(before);
});

it("깨진 기록에도 순서는 나온다. 300개까지만", () => {
  for (const bad of ["{", "[1]", "null", '{"a":"x","b":[null,1]}']) {
    localStorage.setItem(KEY, bad);
    expect(rankGhosts([["가가", "나나"]]).all).toEqual(["가가", "나나"]);
  }
  for (let i = 0; i < 310; i++) noteGhost(`질문 ${i}`, GHOST_USED);
  expect(Object.keys(JSON.parse(localStorage.getItem(KEY)!)).length).toBe(300);
});
