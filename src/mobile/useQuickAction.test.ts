import { describe, expect, it } from "vitest";
import { takeQuickFromUrl, QUICK_EVENT } from "./useQuickAction";

describe("takeQuickFromUrl", () => {
  it("알려진 값만 돌려주고 주소에서 지운다", () => {
    window.history.replaceState(null, "", "/app?quick=voice&x=1");
    expect(takeQuickFromUrl()).toBe("voice");
    expect(window.location.search).toBe("?x=1");
    expect(takeQuickFromUrl()).toBeNull();
  });

  it("모르는 값은 무시하되 주소에서는 지운다", () => {
    window.history.replaceState(null, "", "/app?quick=rm-rf");
    expect(takeQuickFromUrl()).toBeNull();
    expect(window.location.search).toBe("");
  });

  it("이벤트 이름은 셸과 같다", () => {
    expect(QUICK_EVENT).toBe("brise-quick");
  });
});
