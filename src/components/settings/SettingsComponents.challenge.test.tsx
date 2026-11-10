import { render, screen } from "@testing-library/react";
import { describe, it, expect, beforeEach } from "vitest";
import { useSettingsStore } from "../../stores/settings";
import { SwitchGrid } from "./SwitchGrid";
import { StorageGauge } from "./StorageGauge";

describe("Challenger 1 M1: Common Components Adversarial Challenge", () => {
  beforeEach(() => {
    useSettingsStore.setState({ uiLang: "ko" });
  });

  /* ─────────────────────────────────────────────────────────────────────────
   * 1. StorageGauge Stress Tests & Boundary Conditions
   * ───────────────────────────────────────────────────────────────────────── */
  describe("StorageGauge Adversarial Challenges", () => {
    it("handles totalBytes = 0 without division by zero or NaN", () => {
      render(
        <StorageGauge
          usedBytes={0}
          totalBytes={0}
          breakdownText="0B 사용됨"
          testId="zero-storage"
        />
      );

      // PLAN-2026-09-15 D7: 분모를 모르면 바 없이 숫자만.
      expect(screen.queryByTestId("zero-storage-bar")).toBeNull();

      const ratio = screen.getByTestId("zero-storage-ratio");
      expect(ratio.textContent).toBe("0 KB");
    });

    it("handles totalBytes = 0 with positive usedBytes safely", () => {
      render(
        <StorageGauge
          usedBytes={1024 * 1024}
          totalBytes={0}
          breakdownText="정원 미설정"
          testId="zero-denom-positive-num"
        />
      );

      expect(screen.queryByTestId("zero-denom-positive-num-bar")).toBeNull();

      const ratio = screen.getByTestId("zero-denom-positive-num-ratio");
      expect(ratio.textContent).toBe("1 MB");
    });

    it("clamps negative usedBytes to 0% progress", () => {
      render(
        <StorageGauge
          usedBytes={-5000}
          totalBytes={10000}
          breakdownText="음수 사용량"
          testId="negative-used"
        />
      );

      const bar = screen.getByTestId("negative-used-bar");
      expect(bar.style.width).toBe("0%");
      expect(bar.getAttribute("aria-valuenow")).toBe("0");
    });

    it("clamps usedBytes > totalBytes (overflow) to 100% progress without layout explosion", () => {
      render(
        <StorageGauge
          usedBytes={200000}
          totalBytes={10000}
          breakdownText="용량 초과 상태"
          testId="overflow-used"
        />
      );

      const bar = screen.getByTestId("overflow-used-bar");
      expect(bar.style.width).toBe("100%");
      expect(bar.getAttribute("aria-valuenow")).toBe("100");
    });

    it("handles floating-point bytes with precision rounding", () => {
      const usedBytes = 123456.789;
      const totalBytes = 987654.321;
      const expectedRatio = usedBytes / totalBytes; // ~12.49999%
      const expectedPercent = Math.min(100, Math.max(0, expectedRatio * 100));

      render(
        <StorageGauge
          usedBytes={usedBytes}
          totalBytes={totalBytes}
          breakdownText="부동 소수점 바이트"
          testId="float-storage"
        />
      );

      const bar = screen.getByTestId("float-storage-bar");
      expect(bar.style.width).toBe(`${expectedPercent}%`);
      expect(bar.getAttribute("aria-valuenow")).toBe(String(Math.round(expectedPercent)));

      const ratio = screen.getByTestId("float-storage-ratio");
      expect(ratio.textContent).toContain("KB");
    });

    it("prefers explicit ratioText when provided regardless of byte values", () => {
      render(
        <StorageGauge
          usedBytes={999999}
          totalBytes={999999}
          breakdownText="사용자 지정 라벨"
          ratioText="99.9% 사용 중 (경고)"
          testId="custom-ratio"
        />
      );

      const ratio = screen.getByTestId("custom-ratio-ratio");
      expect(ratio.textContent).toBe("99.9% 사용 중 (경고)");
    });

    it("handles infinite usedBytes gracefully by clamping to 100%", () => {
      render(
        <StorageGauge
          usedBytes={Infinity}
          totalBytes={1024 * 1024}
          breakdownText="무한대 사용량"
          testId="infinity-storage"
        />
      );

      const bar = screen.getByTestId("infinity-storage-bar");
      expect(bar.style.width).toBe("100%");
      expect(bar.getAttribute("aria-valuenow")).toBe("100");
    });

    it("handles negative totalBytes safely without negative width or crash", () => {
      render(
        <StorageGauge
          usedBytes={100}
          totalBytes={-500}
          breakdownText="음수 정원"
          testId="negative-total"
        />
      );

      expect(screen.queryByTestId("negative-total-bar")).toBeNull();
      expect(screen.getByTestId("negative-total-ratio").textContent).toBe("1 KB");
    });
  });

  /* ─────────────────────────────────────────────────────────────────────────
   * 2. SwitchGrid columns — 나머지 경계 조건은 SwitchGrid.test.tsx 가 본다
   * ───────────────────────────────────────────────────────────────────────── */
  describe("SwitchGrid Adversarial Challenges", () => {
    it("renders empty item array gracefully without throwing", () => {
      render(<SwitchGrid items={[]} aria-label="empty" data-testid="empty-grid" />);
      const grid = screen.getByTestId("empty-grid");
      expect(grid.children.length).toBe(0);
    });
  });
});
