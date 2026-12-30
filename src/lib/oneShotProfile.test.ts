import { describe, it, expect } from "vitest";
import { armOneShotProfile, takeOneShotProfile } from "./oneShotProfile";

describe("oneShotProfile", () => {
  it("걸어 둔 프로필은 한 번만 나오고, 빈 값은 걸지 않는다", () => {
    armOneShotProfile("work");
    expect(takeOneShotProfile()).toBe("work");
    expect(takeOneShotProfile()).toBeNull();
    armOneShotProfile("");
    expect(takeOneShotProfile()).toBeNull();
  });
});
