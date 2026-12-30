import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  LAST_SECTION_CAP,
  getLastSection,
  pickInitialSection,
  reloadLastSectionFromStorage,
  setLastSection,
} from "./lastSection";

describe("lastSection — 노트별 마지막 섹션 기억", () => {
  beforeEach(() => {
    localStorage.clear();
    reloadLastSectionFromStorage();
  });

  it("기록한 섹션을 재시작(reloadLastSectionFromStorage) 뒤에도 복원한다", () => {
    setLastSection("n1", "sec-1");
    setLastSection("n2", "sec-b");
    reloadLastSectionFromStorage();
    expect(getLastSection("n1")).toBe("sec-1");
    expect(getLastSection("n2")).toBe("sec-b");
    expect(getLastSection("missing")).toBeNull();
  });

  it("초안(__draft__ / draft_sec)은 기록하지 않는다", () => {
    setLastSection("__draft__", "sec-1");
    setLastSection("n1", "draft_sec");
    reloadLastSectionFromStorage();
    expect(getLastSection("__draft__")).toBeNull();
    expect(getLastSection("n1")).toBeNull();
  });

  it("최근 500개 상한(LAST_SECTION_CAP)을 넘으면 가장 오래된 노트를 비우고, 다시 본 노트는 승격된다", () => {
    for (let i = 0; i < LAST_SECTION_CAP; i++) {
      setLastSection(`note-${i}`, `sec-${i}`);
    }
    // 가장 오래된 note-0 을 다시 보면 맨 뒤로 승격돼 살아남고, note-1 이 밀려난다.
    setLastSection("note-0", "sec-0");
    setLastSection("note-new", "sec-new");
    reloadLastSectionFromStorage();

    expect(getLastSection("note-0")).toBe("sec-0");
    expect(getLastSection("note-1")).toBeNull();
    expect(getLastSection("note-new")).toBe("sec-new");
  });

  it("저장소 JSON 이 깨졌거나 setItem 이 실패해도 예외를 던지지 않는다", () => {
    localStorage.setItem("brise.lastSection", "{broken-json");
    expect(() => reloadLastSectionFromStorage()).not.toThrow();
    expect(getLastSection("n1")).toBeNull();

    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("quota exceeded");
    });
    try {
      expect(() => setLastSection("n1", "sec-2")).not.toThrow();
      expect(getLastSection("n1")).toBe("sec-2");
    } finally {
      spy.mockRestore();
    }
  });

  it("pickInitialSection: 저장 섹션 → 사라졌거나 분리됐으면 맨 뒤 섹션 폴백", () => {
    const secs = [{ id: "s1" }, { id: "s2" }, { id: "s3" }];
    setLastSection("n1", "s1");
    expect(pickInitialSection("n1", secs)).toEqual({ id: "s1" });

    // 분리된 섹션이면 맨 뒤로 폴백
    expect(pickInitialSection("n1", secs, (id) => id === "s1")).toEqual({ id: "s3" });

    // 저장된 섹션이 삭제돼 목록에 없으면 맨 뒤로 폴백
    setLastSection("n1", "deleted");
    expect(pickInitialSection("n1", secs)).toEqual({ id: "s3" });

    expect(pickInitialSection("n1", [])).toBeUndefined();
  });
});
