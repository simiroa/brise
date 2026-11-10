import { describe, expect, it, vi } from "vitest";
import {
  compareDates,
  daysInMonth,
  doRangesOverlap,
  isoLocal,
  todayIso,
  parseDay,
  formatDateTime,
  localeForUi,
  formatRelativeTime,
  isDateInRange,
  isLeapYear,
  toFractionalYear,
} from "./dateUtils";

describe("dateUtils", () => {
  describe("isLeapYear", () => {
    it("identifies standard leap years and century exceptions correctly", () => {
      expect(isLeapYear(2024)).toBe(true);
      expect(isLeapYear(2000)).toBe(true);
      expect(isLeapYear(1900)).toBe(false);
      expect(isLeapYear(2023)).toBe(false);
    });
  });

  describe("daysInMonth", () => {
    it("returns correct days for February in leap and non-leap years", () => {
      expect(daysInMonth(2024, 2)).toBe(29);
      expect(daysInMonth(2023, 2)).toBe(28);
    });

    it("returns 30 for 30-day months and 31 for 31-day months", () => {
      expect(daysInMonth(2024, 4)).toBe(30);
      expect(daysInMonth(2024, 6)).toBe(30);
      expect(daysInMonth(2024, 9)).toBe(30);
      expect(daysInMonth(2024, 11)).toBe(30);
      expect(daysInMonth(2024, 1)).toBe(31);
      expect(daysInMonth(2024, 7)).toBe(31);
      expect(daysInMonth(2024, 8)).toBe(31);
      expect(daysInMonth(2024, 12)).toBe(31);
    });
  });

  describe("compareDates", () => {
    it("orders dates properly by year, month, and day", () => {
      expect(compareDates({ year: 2020 }, { year: 2024 })).toBeLessThan(0);
      expect(compareDates({ year: 2024, month: 5 }, { year: 2024, month: 8 })).toBeLessThan(0);
      expect(compareDates({ year: 2024, month: 5, day: 10 }, { year: 2024, month: 5, day: 15 })).toBeLessThan(0);
      expect(compareDates({ year: 2024, month: 5, day: 10 }, { year: 2024, month: 5, day: 10 })).toBe(0);
    });
  });

  describe("toFractionalYear", () => {
    it("converts year/month/day to monotonic float", () => {
      const start = toFractionalYear(2024, 1, 1);
      const mid = toFractionalYear(2024, 7, 1);
      const end = toFractionalYear(2024, 12, 31);
      expect(start).toBe(2024);
      expect(mid).toBeGreaterThan(start);
      expect(end).toBeGreaterThan(mid);
      expect(end).toBeLessThan(2025);
    });
  });

  describe("isDateInRange", () => {
    it("checks if date is inside bounds", () => {
      const date = { year: 2024, month: 6, day: 15 };
      expect(isDateInRange(date, { year: 2020 }, { year: 2025 })).toBe(true);
      expect(isDateInRange(date, { year: 2024, month: 6, day: 1 }, { year: 2024, month: 6, day: 30 })).toBe(true);
      expect(isDateInRange(date, { year: 2024, month: 7 }, { year: 2025 })).toBe(false);
    });
  });

  describe("doRangesOverlap", () => {
    it("determines 1D range overlap", () => {
      expect(doRangesOverlap(10, 20, 15, 25)).toBe(true);
      expect(doRangesOverlap(10, 20, 20, 30)).toBe(true);
      expect(doRangesOverlap(10, 20, 25, 35)).toBe(false);
      expect(doRangesOverlap(20, 10, 25, 15)).toBe(true); // Unordered
    });
  });

  describe("formatRelativeTime", () => {
    const base = new Date("2026-08-24T12:00:00Z").getTime();

    it("formats seconds, minutes, hours, and days relative to base time", () => {
      expect(formatRelativeTime(base - 10_000, "en", base)).toBe("10 seconds ago");
      expect(formatRelativeTime(base - 5 * 60_000, "en", base)).toBe("5 minutes ago");
      expect(formatRelativeTime(base - 2 * 3600_000, "en", base)).toBe("2 hours ago");
      expect(formatRelativeTime(base - 3 * 86400_000, "en", base)).toBe("3 days ago");
    });

    it("formats localized output in Korean", () => {
      expect(formatRelativeTime(base - 5 * 60_000, "ko", base)).toBe("5분 전");
      expect(formatRelativeTime(base - 2 * 3600_000, "ko", base)).toBe("2시간 전");
    });

    it("handles ISO strings and Date instances identically", () => {
      const iso = "2026-08-24T11:55:00Z";
      expect(formatRelativeTime(iso, "en", base)).toBe("5 minutes ago");
      expect(formatRelativeTime(new Date(iso), "en", base)).toBe("5 minutes ago");
    });

    it("returns empty string for invalid date input", () => {
      expect(formatRelativeTime("invalid-date", "en", base)).toBe("");
    });
  });
  describe("isoLocal / todayIso (X1: 파일명 UTC 버그)", () => {
    it("로컬 날짜를 쓴다 — UTC 날짜가 아니다", () => {
      // 로컬 자정 직후: UTC 로는 전날일 수 있는 시각(KST 00~09시와 같은 상황)
      expect(isoLocal(new Date(2026, 6, 31, 0, 30))).toBe("2026-07-31");
      expect(isoLocal(new Date(2026, 0, 1, 8, 59))).toBe("2026-01-01");
    });
    it("todayIso 는 isoLocal(now)", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(2026, 2, 5, 0, 10));
      expect(todayIso()).toBe("2026-03-05");
      vi.useRealTimers();
    });
    it("KST 00~09시 케이스: UTC 로는 전날인 순간에도 로컬 날짜(2026-03-05)", () => {
      // 2026-03-04T16:00Z = KST 03-05 01:00. TZ 가 KST 일 때만 UTC 와 갈린다 — 어느 TZ 든 로컬 접근자와는 항상 같다.
      const d = new Date(2026, 2, 5, 1, 0); // 로컬 03-05 01:00
      expect(isoLocal(d)).toBe("2026-03-05");
      if (d.getTimezoneOffset() <= -120) {
        expect(d.toISOString().slice(0, 10)).toBe("2026-03-04"); // 옛 구현이 내던 값
      }
    });
  });

  describe("parseDay", () => {
    it("구분자 3종과 YYYYMMDD", () => {
      expect(parseDay("2026-1-5")).toBe("2026-01-05");
      expect(parseDay("2026.01.05")).toBe("2026-01-05");
      expect(parseDay("2026/01/05")).toBe("2026-01-05");
      expect(parseDay(" 20260105 ")).toBe("2026-01-05");
    });
    it("없는 날·섞인 구분자·모양 깨짐은 null", () => {
      expect(parseDay("2026-02-30")).toBeNull();
      expect(parseDay("2026-02-29")).toBeNull();
      expect(parseDay("2024-02-29")).toBe("2024-02-29");
      expect(parseDay("2026-01.05")).toBeNull();
      expect(parseDay("2026-13-01")).toBeNull();
      expect(parseDay("hello")).toBeNull();
    });
  });

  describe("formatDateTime / localeForUi", () => {
    it("UI 언어를 따른다", () => {
      expect(localeForUi("ko")).toBe("ko-KR");
      expect(localeForUi("xx")).toBe("en-US");
      const d = new Date(2026, 6, 31, 14, 5);
      expect(formatDateTime(d, "en", { month: "short", day: "numeric" })).toBe("Jul 31");
    });
    it("파싱 불가·빈 값은 빈 문자열", () => {
      expect(formatDateTime("garbage", "en")).toBe("");
      expect(formatDateTime(null, "en")).toBe("");
    });
  });
});
