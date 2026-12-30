import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import type { Editor } from "@tiptap/react";
import { undoDepth } from "@tiptap/pm/history";
import { AskAiComposer } from "./AskAiComposer";
import { CLEAR_MS, PAUSE_MS, TAKE_MS, type SuggestSource } from "./GhostSuggest";
import { firstGhost } from "../../../lib/ghostMatch";
import { IconNote } from "../../icons";
import { t } from "../../../i18n/t";
import type { ComposerDoc } from "./types";

const ref: { current: Editor | null } = { current: null };
const ed = () => ref.current!;
const sent = vi.fn();
const source = (list: string[], empty: SuggestSource["empty"] = null): SuggestSource => ({ find: (x, c) => firstGhost(x, list, c), has: (f) => list.includes(f), empty });

let setSuggest: (s: SuggestSource | null) => void;
let setGhost: (d: ComposerDoc | null) => void;
function Host({ first }: { first: SuggestSource | null }) {
  const [doc, setDoc] = useState<ComposerDoc>([]);
  const [suggest, set] = useState<SuggestSource | null>(first);
  const [ghost, setG] = useState<ComposerDoc | null>(null);
  setSuggest = set;
  setGhost = setG;
  return (
    <>
      <AskAiComposer
        value={doc}
        onChange={() => {}}
        onSubmit={() => {
          sent(ed().getText());
          setDoc([]);
        }}
        ctxItems={[{ id: "x", icon: IconNote, label: "본문", group: "g", action: () => {} }]}
        ghost={ghost}
        suggest={suggest}
        editorRef={ref}
      />
      <button>밖</button>
    </>
  );
}

const LIST = ["이번 주 일정 보여줘", "이번 달 노트"];
const layer = () => screen.queryByTestId("askai-suggest");
const phase = () => layer()?.dataset.phase;
const rest = () => layer()?.querySelector(".askai-suggest__text")?.textContent;
const tick = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
const type = (s: string) => act(() => void ed().commands.insertContent(s));
const key = (k: string, o: KeyboardEventInit = {}) => {
  let free = true;
  act(() => void (free = fireEvent.keyDown(ed().view.dom, { key: k, ...o })));
  return free; // false = 막았다(preventDefault)
};
function start(first: SuggestSource | null = source(LIST)) {
  render(<Host first={first} />);
  act(() => {
    ed().view.dom.focus();
    ed().commands.focus("end");
  });
  tick(50);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
  sent.mockClear();
});
afterEach(() => {
  act(() => void vi.runOnlyPendingTimers());
  vi.useRealTimers();
});

describe("뜨고 지기", () => {
  it("긴 제안은 상자가 그 높이까지 큰다 — 사라지면 되돌린다", () => {
    const h = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(57);
    start();
    type("이번");
    tick(PAUSE_MS);
    const root = ed().view.dom.closest<HTMLElement>(".askai-composer")!;
    expect(root.style.getPropertyValue("--suggest-h")).toBe("57px");
    key("Escape");
    tick(CLEAR_MS);
    expect(root.style.getPropertyValue("--suggest-h")).toBe("");
    h.mockRestore();
  });
  it("2자부터, 멈추면 — 이어 치면 줄기만 하고 다르면 숨는다", () => {
    start();
    type("이");
    tick(PAUSE_MS + 50);
    expect(layer()).toBeNull();
    type("번");
    tick(PAUSE_MS - 20);
    expect(layer()).toBeNull();
    tick(40);
    expect([phase(), rest()]).toEqual(["ghost", " 주 일정 보여줘"]);
    const node = layer();
    type(" 주");
    expect([phase(), rest(), layer()]).toEqual(["ghost", " 일정 보여줘", node]); // 같은 요소(다시 움직이지 않는다)
    type("말");
    expect(phase()).toBe("hiding");
    tick(CLEAR_MS + 20);
    expect(layer()).toBeNull();
  });
  it("캐럿이 끝이 아니거나 선택이 있으면, 완전히 같으면, 슬롯이 있으면 안 뜬다", () => {
    start();
    type("이번");
    act(() => void ed().commands.setTextSelection(1));
    tick(PAUSE_MS * 2);
    expect(layer()).toBeNull();
    act(() => void ed().commands.setTextSelection({ from: 1, to: 3 }));
    tick(PAUSE_MS * 2);
    expect(layer()).toBeNull();
    act(() => void ed().commands.setContent(LIST[0]));
    tick(PAUSE_MS * 2);
    expect(layer()).toBeNull();
    act(() => void ed().commands.setContent({ type: "doc", content: [{ type: "paragraph", content: [{ type: "slot", attrs: { key: "k", kind: "text", ph: null }, content: [{ type: "text", text: "이번" }] }] }] }));
    tick(PAUSE_MS * 2);
    expect(layer()).toBeNull();
  });
  it("프리셋 미리보기·/ 메뉴와 함께 뜨지 않고, blur 면 숨는다", async () => {
    start();
    type("이번");
    tick(PAUSE_MS + 20);
    act(() => setGhost([{ t: "text", v: "미리보기" }]));
    expect(phase()).toBe("hiding");
    type(" 주");
    tick(PAUSE_MS * 2);
    expect(layer()).toBeNull(); // 미리보기가 떠 있는 동안 멈춰도
    act(() => setGhost(null));
    tick(PAUSE_MS + 20);
    expect(phase()).toBe("ghost");
    act(() => screen.getByText("밖").focus());
    act(() => ed().view.dom.blur());
    tick(20);
    expect(phase()).not.toBe("ghost");
  });
  it("끄면(prop 없음) 층도 안내도 없고 Tab 은 예전처럼 지나간다", () => {
    start(null);
    type("이번");
    tick(PAUSE_MS * 2);
    expect(layer()).toBeNull();
    expect(ed().view.dom.getAttribute("aria-describedby")).toBeNull();
    expect(key("Tab")).toBe(true);
  });
  it("출처에서 사라진 문장은 거둔다(노트북 전환·지운 대화)", () => {
    start();
    type("이번 주");
    tick(PAUSE_MS + 20);
    expect(phase()).toBe("ghost");
    act(() => setSuggest(source(["저번 주"])));
    expect(phase()).toBe("hiding");
    tick(PAUSE_MS * 2);
    expect(layer()).toBeNull();
  });
});

describe("키", () => {
  it.each(["Tab", "ArrowRight"])("%s = 받기 — 문서에 먼저 들어가고 움직임은 보이기만, 자동 전송 없음", (k) => {
    start();
    type("이번");
    tick(PAUSE_MS + 20);
    expect(key(k)).toBe(false);
    expect(ed().getText()).toBe(LIST[0]);
    expect([phase(), layer()!.textContent]).toEqual(["take", `${LIST[0]}${t("ghost.key")}`]);
    expect(document.querySelector(".askai-composer")!.getAttribute("data-suggest")).toBe("take");
    tick(TAKE_MS + 20);
    expect(layer()).toBeNull();
    expect(ed().getText()).toBe(LIST[0]);
    expect(sent).not.toHaveBeenCalled();
  });
  it("Shift+Tab·제안이 없을 때의 Tab/→/Esc 는 지금 동작 그대로", () => {
    start();
    type("이번");
    expect(key("Tab")).toBe(true);
    tick(PAUSE_MS + 20);
    expect(key("Tab", { shiftKey: true })).toBe(true);
    expect(ed().getText()).toBe("이번");
  });
  it("Esc = 지우기 — 다음 입력 전까지 다시 안 뜬다", () => {
    start();
    type("이번");
    tick(PAUSE_MS + 20);
    const outer = vi.fn();
    document.addEventListener("keydown", outer);
    expect(key("Escape")).toBe(false);
    document.removeEventListener("keydown", outer);
    expect(outer).not.toHaveBeenCalled(); // 겹을 닫지 않는다
    tick(PAUSE_MS * 3);
    act(() => void ed().commands.setTextSelection(1)); // 캐럿만 움직인 것은 입력이 아니다
    act(() => void ed().commands.focus("end"));
    tick(PAUSE_MS * 2);
    expect(layer()).toBeNull();
    type(" 주");
    tick(PAUSE_MS + 20);
    expect(phase()).toBe("ghost");
  });
  it("Enter 는 친 글만 보낸다", () => {
    start();
    type("이번");
    tick(PAUSE_MS + 20);
    key("Enter");
    expect(sent).toHaveBeenCalledWith("이번");
    tick(PAUSE_MS * 2);
    expect(layer()).toBeNull();
  });
  it("받기·지우기를 출처에 알린다 — 실제로 받았을 때와 조합이 아닌 Esc 만 한 번씩", () => {
    const onTake = vi.fn();
    const onDismiss = vi.fn();
    start({ ...source(LIST), onTake, onDismiss });
    type("이번");
    tick(PAUSE_MS + 20);
    key("Escape", { keyCode: 229, isComposing: true });
    expect(onDismiss).not.toHaveBeenCalled();
    type(" ");
    tick(PAUSE_MS + 20);
    key("Escape");
    expect(onDismiss.mock.calls).toEqual([[LIST[0]]]);
    key("Escape"); // 이미 지웠다
    type("주");
    tick(PAUSE_MS + 20);
    key("Tab");
    tick(TAKE_MS * 2);
    expect(onTake.mock.calls).toEqual([[LIST[0]]]);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
  it("대소문자는 친 그대로 두고 나머지만 잇는다", () => {
    start(source(["Show my notes"]));
    type("show");
    tick(PAUSE_MS + 20);
    key("Tab");
    expect(ed().getText()).toBe("show my notes");
  });
});

describe("받는 460ms 동안", () => {
  const taking = () => {
    start();
    type("이번");
    tick(PAUSE_MS + 20);
    key("Tab");
    tick(100);
    expect(phase()).toBe("take");
  };
  it("더 쳐도 사라지거나 두 번 들어가지 않는다", () => {
    taking();
    type("!");
    expect(ed().getText()).toBe(`${LIST[0]}!`);
    expect(phase()).not.toBe("take");
    tick(TAKE_MS * 2);
    expect(ed().getText()).toBe(`${LIST[0]}!`);
  });
  it("Enter 는 받은 글까지 한 번", () => {
    taking();
    key("Enter");
    expect(sent.mock.calls).toEqual([[LIST[0]]]);
    tick(TAKE_MS * 2);
    expect(ed().getText()).toBe("");
  });
  it("Tab 을 또 눌러도 두 번 들어가지 않는다 · blur 해도 그대로", () => {
    taking();
    key("Tab");
    expect(ed().getText()).toBe(LIST[0]);
    act(() => ed().view.dom.blur());
    tick(TAKE_MS * 2);
    expect(ed().getText()).toBe(LIST[0]);
    expect(layer()).toBeNull();
  });
  it("밖에서 내용을 갈면(세션 전환) 그 내용이 이긴다", () => {
    taking();
    act(() => void ed().commands.setContent("다른 글", { emitUpdate: false }));
    tick(TAKE_MS * 2);
    expect(ed().getText()).toBe("다른 글");
    expect(layer()).toBeNull();
  });
});

describe("되돌리기", () => {
  it("Ctrl+Z 한 번에 받은 글만 — 앞뒤로 친 글과 섞이지 않는다", () => {
    start();
    type("이번");
    const before = undoDepth(ed().state);
    tick(PAUSE_MS + 20);
    key("Tab");
    expect(undoDepth(ed().state)).toBe(before + 1);
    act(() => void ed().view.dispatch(ed().state.tr.insertText("!")));
    act(() => void ed().commands.undo());
    expect(ed().getText()).toBe(LIST[0]);
    act(() => void ed().commands.undo());
    expect(ed().getText()).toBe("이번");
  });
});

describe("빈 입력", () => {
  const E = { key: "a1", text: "다음 달 일정도 보여줘" };
  it("이어 물을 말만 — 자리표시자를 숨기고, 한 글자를 이어 쳐도 줄어든다, Tab 으로 받는다", () => {
    start(source([E.text, ...LIST], E));
    tick(PAUSE_MS + 20);
    expect([phase(), rest()]).toEqual(["ghost", E.text]);
    expect(document.querySelector(".askai-composer")!.hasAttribute("data-suggest-empty")).toBe(true);
    type("다");
    expect([phase(), rest()]).toEqual(["ghost", "음 달 일정도 보여줘"]);
    key("Tab");
    expect(ed().getText()).toBe(E.text);
  });
  it("Esc 로 지우면 그 답에는 다시 안 뜨고, 새 답에는 뜬다", () => {
    start(source([E.text], { key: "esc-1", text: E.text }));
    tick(PAUSE_MS + 20);
    key("Escape");
    tick(PAUSE_MS * 2);
    expect(layer()).toBeNull();
    type("가");
    act(() => void ed().commands.clearContent(true));
    tick(PAUSE_MS * 2);
    expect(layer()).toBeNull();
    act(() => setSuggest(source([E.text], { key: "esc-2", text: E.text })));
    tick(PAUSE_MS + 20);
    expect(phase()).toBe("ghost");
  });
});

describe("한글 조합", () => {
  const compose = (s: string) => {
    const v = ed().view as unknown as { input: { composing: boolean } };
    v.input.composing = true;
    act(() => void ed().view.dispatch(ed().state.tr.insertText(s, 1, ed().state.doc.content.size - 1)));
  };
  const endCompose = () => {
    (ed().view as unknown as { input: { composing: boolean } }).input.composing = false;
    act(() => void fireEvent.compositionEnd(ed().view.dom));
  };
  it("마지막 음절이 조합 중이어도 멈추면 뜨고, 받으면 그 음절을 바꿔 넣는다", () => {
    start();
    compose("이ㅂ");
    tick(PAUSE_MS + 20);
    expect([phase(), rest()]).toEqual(["ghost", " 주 일정 보여줘"]);
    compose("이버");
    expect([phase(), rest()]).toEqual(["ghost", " 주 일정 보여줘"]);
    expect(key("Tab", { keyCode: 229, isComposing: true })).toBe(false);
    expect(ed().getText()).toBe("이버"); // 조합이 끝나기 전에는 손대지 않는다
    endCompose();
    key("Tab"); // IME 가 같은 키를 다시 보낸다
    tick(60);
    expect(ed().getText()).toBe(LIST[0]);
    tick(TAKE_MS * 2);
    expect(ed().getText()).toBe(LIST[0]);
  });
  it("조합 끝 이벤트가 안 와도 한 번만 받는다", () => {
    start();
    compose("이ㅂ");
    tick(PAUSE_MS + 20);
    key("Tab", { keyCode: 229, isComposing: true });
    tick(600);
    expect(ed().getText()).toBe(LIST[0]);
  });
  it("조합 중 Esc 는 IME 에도 간다(막지 않는다)", () => {
    start();
    compose("이ㅂ");
    tick(PAUSE_MS + 20);
    expect(key("Escape", { keyCode: 229, isComposing: true })).toBe(true);
    expect(phase()).toBe("hiding");
  });
});

describe("접근성", () => {
  it("떠오를 때 한 번 알리고, 받으면 알린다 · 거울은 숨긴다 · 안내가 붙는다", () => {
    start();
    const status = screen.getByRole("status");
    type("이번");
    tick(PAUSE_MS + 20);
    expect(status.textContent).toBe(t("ghost.shown", { text: LIST[0] }));
    type(" 주");
    expect(status.textContent).toBe(t("ghost.shown", { text: LIST[0] }));
    expect(layer()!.getAttribute("aria-hidden")).toBe("true");
    key("Tab");
    expect(status.textContent).toBe(t("ghost.taken"));
    expect(document.getElementById(ed().view.dom.getAttribute("aria-describedby")!)!.textContent).toBe(t("ghost.help"));
  });
  it("모션 줄이기면 움직임 없이 바로", () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("reduce"), addEventListener() {}, removeEventListener() {} }));
    start();
    type("이번");
    tick(PAUSE_MS + 20);
    key("Tab");
    expect(layer()).toBeNull();
    expect(ed().getText()).toBe(LIST[0]);
    vi.unstubAllGlobals();
  });
});
