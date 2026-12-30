import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { t } from "../i18n/t";
import { useSettingsStore } from "../stores/settings";
import { useAiStore, getAiDisabledHint } from "../stores/ai";
import { MobileSpeedDial, type SpeedDialPlacement } from "./MobileSpeedDial";
import { useBackClosable } from "./useBackClosable";

/**
 * 스피드 다이얼(오너 2026-10-07: "＋ 눌러서 위쪽으로 녹음·사진·파일첨부가 텐션 있게 등장"). jsdom 은 CSS 를 안 입히므로 두 층으로 본다:
 * ⓐ 동작 — 열림/닫힘·aria·동작 호출·뒤로가기·포커스 유지(렌더 결과) ⓑ 모션 계약 — note-capture.css 규칙 본문(문자열)
 * (transform/opacity 만 움직인다 · 스프링 오버슈트 · 닫힌 항목은 눌리지 않는다 · reduced-motion 은 이동 없이 페이드만).
 */
function setup(placement: SpeedDialPlacement = "float", aiReady = true) {
  const h = { onOpenVoice: vi.fn(), onPickPhoto: vi.fn(), onOpenAttach: vi.fn(), onOpenAi: vi.fn(), aiReady };
  const r = render(<MobileSpeedDial placement={placement} {...h} />);
  return { ...h, ...r };
}
const toggle = () => screen.getByTestId("mobile-fab-toggle");
const root = () => screen.getByTestId("mobile-speed-dial");
const layer = () => root().querySelector(".mobile-speed-dial-layer") as HTMLElement;
const items = () => Array.from(root().querySelectorAll<HTMLButtonElement>(".mobile-speed-dial-item"));
const catcher = () => screen.queryByTestId("mobile-speed-dial-catcher");
const open = () => fireEvent.click(toggle());
const hardwareBack = () => act(() => void fireEvent.popState(window));

beforeEach(() => {
  useSettingsStore.setState({ aiEnabled: true });
  useAiStore.setState({ aiReachable: true });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("MobileSpeedDial — the ＋ toggle", () => {
  it("is closed by default: a labelled toggle button, aria-expanded=false, actions inert", () => {
    setup();
    expect(toggle().tagName).toBe("BUTTON");
    expect(toggle().getAttribute("aria-label")).toBe(t("mobile.fab_group"));
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(toggle().getAttribute("aria-controls")).toBe(layer().id);
    expect(root().getAttribute("data-open")).toBe("false");
    expect(layer().hasAttribute("inert")).toBe(true); // out of the tab order and the a11y tree while closed
    expect(items().every((b) => b.tabIndex === -1)).toBe(true);
    expect(catcher()).toBeNull(); // only mounted while open
  });

  it("tapping ＋ opens it (aria-expanded=true, actions live, tap-catcher mounted) and tapping again closes it", () => {
    setup();
    open();
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(root().getAttribute("data-open")).toBe("true");
    expect(layer().hasAttribute("inert")).toBe(false);
    expect(items().every((b) => b.tabIndex === 0)).toBe(true);
    expect(catcher()).not.toBeNull();

    open();
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(root().getAttribute("data-open")).toBe("false");
    expect(layer().hasAttribute("inert")).toBe(true);
    expect(catcher()).toBeNull();
  });

  it("has four actions, nearest the ＋ first: 녹음 · 사진 · 파일 첨부 · AI — named, with the stagger index --i", () => {
    setup();
    const btns = items();
    expect(btns.map((b) => b.getAttribute("data-action"))).toEqual(["record", "photo", "attach", "ai"]);
    // 접근 가능한 이름 = 보이는 글자. 녹음은 예전 마이크의 이름표를, AI 는 예전 독 ✨ 의 이름표를 그대로 쓴다(낭독기 계약).
    expect(btns.map((b) => b.getAttribute("aria-label"))).toEqual([
      t("mobileInput.voice_mic"),
      t("mobile.dial_photo"),
      t("mobile.dial_file"),
      t("editor.ai_menu_title"),
    ]);
    expect(btns.map((b) => b.querySelector(".mobile-speed-dial-label")!.textContent)).toEqual([
      t("mobileInput.voice_mic"),
      t("mobile.dial_photo"),
      t("mobile.dial_file"),
      t("editor.ai_menu_title"),
    ]);
    expect(btns.map((b) => b.style.getPropertyValue("--i"))).toEqual(["0", "1", "2", "3"]);
    // 예전 FAB 의 id 를 이어 쓴다 — 녹음기/첨부 시트가 같은 곳을 여는 계약.
    expect(btns.map((b) => b.getAttribute("data-testid"))).toEqual([
      "mobile-fab-mic",
      "mobile-fab-photo",
      "mobile-fab-attach",
      "mobile-fab-ai",
    ]);
  });

  it("labels are plain text, not a surface pill (owner 2026-10-10) — no .overlay on the label, only on the circle", () => {
    setup();
    for (const b of items()) {
      expect(b.querySelector(".mobile-speed-dial-label")!.classList.contains("overlay")).toBe(false);
      expect(b.querySelector(".mobile-speed-dial-btn")!.classList.contains("overlay")).toBe(true);
    }
  });

  it("AI 꺼짐(설정): AI 항목 자체가 없다 — 흐린 항목도, 안내 문구도 남기지 않는다(M1-3)", () => {
    useSettingsStore.setState({ aiEnabled: false });
    setup("float", false);
    open();
    expect(screen.queryByTestId("mobile-fab-ai")).toBeNull();
    expect(screen.getByTestId("mobile-fab-attach")).toBeTruthy();
  });

  it("AI 가 PC 에 안 닿음: 항목은 남고 흐리게 + 이유가 title — 누를 수는 있다", () => {
    useAiStore.setState({ aiReachable: false });
    const s = setup("float", false);
    const ai = screen.getByTestId("mobile-fab-ai");
    expect(ai.getAttribute("data-muted")).toBe("true");
    expect(ai.getAttribute("title")).toBe(getAiDisabledHint("unreachable", "mobile"));
    open();
    fireEvent.click(ai);
    expect(s.onOpenAi).toHaveBeenCalledTimes(1);
  });

  it("DOM order = keyboard / screen-reader order: ＋ first, then 녹음 → 사진 → 파일 첨부 → AI (the layer comes AFTER the ＋)", () => {
    setup();
    open();
    const order = Array.from(root().querySelectorAll("button")).map((b) => b.getAttribute("data-testid"));
    expect(order).toEqual(["mobile-fab-toggle", "mobile-fab-mic", "mobile-fab-photo", "mobile-fab-attach", "mobile-fab-ai"]);
    // 가로채기(포커스 불가)는 ＋ 앞, 레이어는 ＋ 뒤 — 겹침은 같은 z-index 에서 DOM 순서가 정한다(CSS 계약 아래).
    const FOLLOWING = Node.DOCUMENT_POSITION_FOLLOWING;
    expect(catcher()!.compareDocumentPosition(toggle()) & FOLLOWING).toBeTruthy();
    expect(toggle().compareDocumentPosition(layer()) & FOLLOWING).toBeTruthy();
    expect(catcher()!.tabIndex).toBe(-1); // div — 탭 순서에 끼지 않는다
  });

  it("Tab from the open ＋ lands on the NEAREST action (녹음), then 사진, 파일 첨부; Shift+Tab walks back to ＋", async () => {
    const user = userEvent.setup();
    setup();
    await user.tab(); // 닫힌 동안엔 ＋ 만 탭 가능(항목은 tabIndex -1 + inert)
    expect(document.activeElement).toBe(toggle());
    await user.keyboard("{Enter}");
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(toggle()); // 열어도 포커스는 ＋ 에 남는다

    const [mic, photo, attach] = items();
    await user.tab();
    expect(document.activeElement).toBe(mic);
    await user.tab();
    expect(document.activeElement).toBe(photo);
    await user.tab();
    expect(document.activeElement).toBe(attach);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(photo);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(mic);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(toggle());
  });

  it("the placement is exposed for the CSS (float over the body | dock in the tool slot)", () => {
    const a = setup("float");
    expect(root().getAttribute("data-placement")).toBe("float");
    a.unmount();
    setup("dock");
    expect(root().getAttribute("data-placement")).toBe("dock");
  });
});

describe("MobileSpeedDial — actions", () => {
  it.each([
    ["mobile-fab-mic", "onOpenVoice"],
    ["mobile-fab-photo", "onPickPhoto"],
    ["mobile-fab-attach", "onOpenAttach"],
    ["mobile-fab-ai", "onOpenAi"],
  ] as const)("%s calls %s exactly once, nothing else, and closes the dial", (testId, handler) => {
    const s = setup();
    open();
    fireEvent.click(screen.getByTestId(testId));
    for (const name of ["onOpenVoice", "onPickPhoto", "onOpenAttach", "onOpenAi"] as const) {
      expect(s[name], name).toHaveBeenCalledTimes(name === handler ? 1 : 0);
    }
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(catcher()).toBeNull();
  });

  it("사진 reaches the host in the SAME tick as the tap (no timer, no await) — a deferred input.click() is refused by the WebView", () => {
    vi.useFakeTimers();
    const s = setup();
    open();
    fireEvent.click(screen.getByTestId("mobile-fab-photo"));
    // 가짜 타이머를 한 번도 안 돌렸다 — 종료 애니메이션이나 setTimeout 뒤가 아니라 클릭 핸들러 안에서 불렀다는 뜻.
    expect(s.onPickPhoto).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a tap outside (the tap-catcher) closes it without calling any action", () => {
    const s = setup();
    open();
    fireEvent.click(catcher()!);
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(catcher()).toBeNull();
    expect(s.onOpenVoice).not.toHaveBeenCalled();
    expect(s.onPickPhoto).not.toHaveBeenCalled();
    expect(s.onOpenAttach).not.toHaveBeenCalled();
  });

  it("Escape closes it; focus returns to ＋ only if it was inside the actions", () => {
    setup();
    open();
    items()[1].focus();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(toggle());

    // 포커스가 밖(에디터)에 있으면 건드리지 않는다.
    const outside = document.createElement("textarea");
    document.body.appendChild(outside);
    open();
    outside.focus();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it("other keys do not close it", () => {
    setup();
    open();
    fireEvent.keyDown(window, { key: "a" });
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
  });
});

describe("MobileSpeedDial — keeps the editor focus (the soft keyboard stays up when opened from typing)", () => {
  // fireEvent.mouseDown 은 기본 동작이 막혔으면 false.
  const stays = (el: Element) => fireEvent.mouseDown(el) === false;

  it("＋, every action and the tap-catcher swallow the mousedown default", () => {
    setup();
    expect(stays(toggle())).toBe(true);
    open();
    for (const b of items()) expect(stays(b)).toBe(true);
    expect(stays(catcher()!)).toBe(true);
  });
});

describe("MobileSpeedDial — Android back key", () => {
  it("opening pushes one history marker; the back key closes the dial (and nothing else)", () => {
    const push = vi.spyOn(history, "pushState");
    setup();
    expect(push).not.toHaveBeenCalled();
    open();
    expect(push).toHaveBeenCalledTimes(1);
    expect(push.mock.calls[0][0]).toMatchObject({ mobileModal: true });

    hardwareBack();
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(catcher()).toBeNull();
  });

  it("closing it by hand pops its marker again (the stack is left as found)", async () => {
    const back = vi.spyOn(history, "back").mockImplementation(() => {});
    setup();
    open();
    open(); // ＋ again
    await act(async () => {
      await Promise.resolve();
    });
    expect(back).toHaveBeenCalledTimes(1);
  });

  it("녹음 → the recorder takes over the SAME history entry; the next back closes the recorder while the dial stays closed", () => {
    // 닫고-열기가 한 커밋이라야 useBackClosable 의 보류 항목 입양이 일어난다 — 새 항목이 하나 더 쌓이면 뒤로가기 두 번이 필요해진다.
    const push = vi.spyOn(history, "pushState");
    function Harness() {
      const [rec, setRec] = useState(false);
      useBackClosable(rec, () => setRec(false)); // 실제 MobileVoiceRecorder/MobileModal 도 같은 훅이다
      return (
        <>
          <MobileSpeedDial
            placement="float"
            onOpenVoice={() => setRec(true)}
            onPickPhoto={() => {}}
            onOpenAttach={() => {}}
            onOpenAi={() => {}}
            aiReady
          />
          {rec && <div data-testid="recorder" />}
        </>
      );
    }
    render(<Harness />);
    open();
    expect(push).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("mobile-fab-mic"));
    expect(screen.getByTestId("recorder")).toBeTruthy();
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(push).toHaveBeenCalledTimes(1); // 입양 — 두 번째 항목을 쌓지 않았다

    hardwareBack();
    expect(screen.queryByTestId("recorder")).toBeNull(); // 한 번에 녹음기가 닫히고
    expect(toggle().getAttribute("aria-expanded")).toBe("false"); // 다이얼은 다시 열리지 않는다
  });
});

