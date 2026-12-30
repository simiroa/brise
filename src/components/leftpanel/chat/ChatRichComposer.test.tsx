import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { SuggestSource } from "../../ai/composer/GhostSuggest";

const callMock = vi.fn();
vi.mock("../../../lib/invoke", () => ({ call: (...a: unknown[]) => callMock(...a), callSilent: (...a: unknown[]) => callMock(...a), emitNotice: vi.fn(), flushAll: vi.fn(), registerFlush: vi.fn(), logError: vi.fn() }));
vi.mock("../../../lib/env", async (o) => ({ ...(await o<typeof import("../../../lib/env")>()), isTauri: () => true }));
const heard: { fn?: () => void } = {};
vi.mock("../../../lib/tauriListen", () => ({ listenShared: (_e: string, fn: () => void) => ((heard.fn = fn), () => {}) }));
let got: SuggestSource | null | undefined;
vi.mock("../../ai/composer/AskAiComposer", () => ({
  AskAiComposer: (p: { suggest?: SuggestSource | null }) => {
    got = p.suggest;
    return <div data-testid="box" />;
  },
}));

import { ChatRichComposer } from "./ChatRichComposer";
import { useSettingsStore } from "../../../stores/settings";
import { exampleLines } from "../../../lib/ghostCandidates";
import { t } from "../../../i18n/t";

const habit = { role: "assistant", text: "답", createdAt: "a1", views: [{ tool: "habit_today", data: { items: [] } }] };
const props = (items: unknown[] = [], sessions: unknown = 0, disabled = false) => ({ items: items as never, sessions, disabled, value: [], onChange: () => {}, onSubmit: () => {}, ctxItems: [] });
const asks = () => callMock.mock.calls.filter((c) => c[0] === "pet_recent_questions").length;
const full = (typed: string) => got!.find(typed, false)?.full;
const focus = async () => {
  act(() => got!.prepare!());
  await act(async () => {});
};

beforeEach(() => {
  localStorage.clear();
  callMock.mockReset();
  callMock.mockResolvedValue({ questions: ["지난 여행 질문", "두 번째 질문"] });
  useSettingsStore.setState({ chatGhostSuggest: true, activeWorkspaceId: "w1" });
});

it("끄면 아무것도 넘기지 않고 지난 질문도 읽지 않는다", async () => {
  useSettingsStore.setState({ chatGhostSuggest: false });
  render(<ChatRichComposer {...props([habit])} />);
  expect(got).toBeNull();
  act(() => heard.fn?.());
  await act(async () => {});
  expect(asks()).toBe(0);
  expect(screen.getByTestId("box")).toBeTruthy();
});

it("순서 = 이어 물을 말 → 지난 질문 → 예시. 포커스 때 한 번만 읽는다", async () => {
  callMock.mockResolvedValue({ questions: [exampleLines()[0], `${t("ghost.habit_left")} 더`, "지난 여행 질문"] });
  render(<ChatRichComposer {...props([habit])} />);
  expect(asks()).toBe(0);
  await focus();
  await focus();
  expect(asks()).toBe(1);
  const head = [...t("ghost.habit_left")].slice(0, 3).join("");
  expect(full(head)).toBe(t("ghost.habit_left"));
  expect(full("지난")).toBe("지난 여행 질문");
  expect(full([...exampleLines()[4]].slice(0, 4).join(""))).toBe(exampleLines()[4]);
  expect(got!.empty).toEqual({ key: "a1", text: t("ghost.habit_left") });
});

it("답을 기다리는 중에는 이어 물을 말이 없다", () => {
  render(<ChatRichComposer {...props([habit], 0, true)} />);
  expect(got!.empty).toBeNull();
});

it("노트북 전환·세션 삭제·전체 삭제 때 지난 질문을 바로 비우고 다시 읽는다", async () => {
  const { rerender } = render(<ChatRichComposer {...props([habit])} />);
  await focus();
  expect(full("지난")).toBe("지난 여행 질문");

  let release!: (v: unknown) => void;
  callMock.mockImplementation(() => new Promise((r) => (release = r)));
  act(() => useSettingsStore.setState({ activeWorkspaceId: "w2" }));
  expect(full("지난")).toBeUndefined(); // 새로 읽기 전에 이미 비었다
  act(() => useSettingsStore.setState({ activeWorkspaceId: "w3" }));
  const late = release;
  callMock.mockResolvedValue({ questions: ["셋째 노트북"] });
  act(() => heard.fn!()); // 전체 삭제·되감기 이벤트
  await act(async () => late({ questions: ["지난 여행 질문"] })); // 늦게 온 옛 노트북의 답은 버린다
  await waitFor(() => expect(full("셋째")).toBe("셋째 노트북"));
  expect(full("지난")).toBeUndefined();

  callMock.mockResolvedValue({ questions: [] });
  rerender(<ChatRichComposer {...props([habit], 1)} />);
  await act(async () => {});
  expect(full("셋째")).toBeUndefined();
});

it("받은 문장은 다음부터 먼저, 여러 번 지운 문장은 나중에 — 새 답이 올 때 다시 매긴다", async () => {
  callMock.mockResolvedValue({ questions: ["여행 첫째", "여행 둘째"] });
  const { rerender } = render(<ChatRichComposer {...props([habit])} />);
  await focus();
  expect(full("여행")).toBe("여행 첫째");
  act(() => got!.onTake!("여행 둘째"));
  expect(full("여행")).toBe("여행 첫째"); // 쓰는 중에는 안 바뀐다
  act(() => {
    for (let i = 0; i < 3; i++) got!.onDismiss!(t("ghost.habit_left"));
  });
  rerender(<ChatRichComposer {...props([habit, { ...habit, createdAt: "a2" }])} />);
  await act(async () => {});
  expect(full("여행")).toBe("여행 둘째");
  expect(got!.empty).toBeNull();
  expect(full([...t("ghost.habit_left")].slice(0, 3).join(""))).toBeTruthy(); // 치면 여전히 나온다
});
