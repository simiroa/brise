import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  PetPositionPicker,
  calculateZonePosition,
  resolveZoneFromPosition,
  toLogicalRect,
} from "./PetPositionPicker";
import { useSettingsStore } from "../../../stores/settings";

const callMock = vi.fn();
vi.mock("../../../lib/invoke", () => ({
  call: (...args: unknown[]) => callMock(...args),
  callSilent: (...args: unknown[]) => callMock(...args),
  emitNotice: vi.fn(),
}));

vi.mock("@tauri-apps/api/window", () => ({
  availableMonitors: async () => [
    { position: { x: 0, y: 0 }, size: { width: 1920, height: 1080 }, scaleFactor: 1 },
    // 보조 모니터: 물리 2560x1440 @1.25 → 논리 2048x1152, 주 모니터 왼쪽 (-2048, 0).
    { position: { x: -2560, y: 0 }, size: { width: 2560, height: 1440 }, scaleFactor: 1.25 },
  ],
  getCurrentWindow: () => ({ label: "main" }),
}));

describe("PetPositionPicker (W6+W7: 9-Zone Coordinate Pure Functions & Dropdown)", () => {
  beforeEach(() => {
    callMock.mockReset().mockImplementation((cmd: string) => {
      if (cmd === "pet_position_reset") return Promise.resolve({ x: 1744, y: 884 });
      return Promise.resolve({ ok: true });
    });
    useSettingsStore.setState({ uiLang: "en" } as never);
  });

  describe("Pure functions: calculateZonePosition & resolveZoneFromPosition", () => {
    const monitor1920 = { x: 0, y: 0, width: 1920, height: 1080 };
    const secondaryMonitor = { x: -2048, y: 0, width: 2048, height: 1152 };

    it("toLogicalRect normalizes physical px + scaleFactor into logical px", () => {
      expect(
        toLogicalRect({
          position: { x: -2560, y: 0 },
          size: { width: 2560, height: 1440 },
          scaleFactor: 1.25,
        }),
      ).toEqual({
        x: -2048,
        y: 0,
        width: 2048,
        height: 1152,
      });

      expect(
        toLogicalRect({
          position: { x: 0, y: 0 },
          size: { width: 1920, height: 1080 },
          workArea: { position: { x: 0, y: 0 }, size: { width: 1920, height: 1032 } },
          scaleFactor: 1,
        }),
      ).toEqual({ x: 0, y: 0, width: 1920, height: 1032 });
    });

    it("calculateZonePosition returns exact coordinates for all 9 zones on 1920x1080", () => {
      expect(calculateZonePosition(monitor1920, "top_left")).toEqual({ x: 16, y: 16 });
      expect(calculateZonePosition(monitor1920, "top_center")).toEqual({ x: 880, y: 16 });
      expect(calculateZonePosition(monitor1920, "top_right")).toEqual({ x: 1744, y: 16 });
      expect(calculateZonePosition(monitor1920, "middle_left")).toEqual({ x: 16, y: 450 });
      expect(calculateZonePosition(monitor1920, "middle_center")).toEqual({ x: 880, y: 450 });
      expect(calculateZonePosition(monitor1920, "middle_right")).toEqual({ x: 1744, y: 450 });
      expect(calculateZonePosition(monitor1920, "bottom_left")).toEqual({ x: 16, y: 884 });
      expect(calculateZonePosition(monitor1920, "bottom_center")).toEqual({ x: 880, y: 884 });
      expect(calculateZonePosition(monitor1920, "bottom_right")).toEqual({ x: 1744, y: 884 });
    });

    it("calculateZonePosition supports hyphenated zone strings (e.g. top-left)", () => {
      expect(calculateZonePosition(monitor1920, "top-left")).toEqual({ x: 16, y: 16 });
      expect(calculateZonePosition(monitor1920, "bottom-right")).toEqual({ x: 1744, y: 884 });
    });

    it("calculateZonePosition works with secondary monitor with negative origin", () => {
      expect(calculateZonePosition(secondaryMonitor, "top_left")).toEqual({ x: -2032, y: 16 });
      expect(calculateZonePosition(secondaryMonitor, "bottom_right")).toEqual({ x: -176, y: 956 });
    });

    it("resolveZoneFromPosition returns exact or snapped zone within tolerance", () => {
      expect(resolveZoneFromPosition(monitor1920, { x: 16, y: 16 })).toBe("top_left");
      expect(resolveZoneFromPosition(monitor1920, { x: 20, y: 22 })).toBe("top_left"); // within snap 24
      expect(resolveZoneFromPosition(monitor1920, { x: 1744, y: 884 })).toBe("bottom_right");
      expect(resolveZoneFromPosition(monitor1920, { x: 1750, y: 880 })).toBe("bottom_right");
    });

    it("resolveZoneFromPosition returns 'custom' when outside tolerance and 'bottom_right' when null", () => {
      expect(resolveZoneFromPosition(monitor1920, null)).toBe("bottom_right");
      expect(resolveZoneFromPosition(monitor1920, { x: 500, y: 300 })).toBe("custom");
      expect(resolveZoneFromPosition(monitor1920, { x: 100, y: 100 })).toBe("custom");
    });
  });

  describe("Component UI & interactions", () => {
    it("renders position dropdown with testid settings-pet-position-select", async () => {
      render(<PetPositionPicker current={null} onCurrentChange={vi.fn()} />);
      const select = await screen.findByTestId("settings-pet-position-select");
      expect(select).toBeTruthy();
      expect(screen.getByTestId("settings-pet-position-reset")).toBeTruthy();
    });

    it("selecting a zone calls pet_set_position with calculated coordinates and calls onCurrentChange", async () => {
      const onChange = vi.fn();
      render(<PetPositionPicker current={{ x: 1744, y: 884 }} onCurrentChange={onChange} />);
      const select = await screen.findByTestId("settings-pet-position-select");

      await userEvent.click(select);
      const topLeftOption = await screen.findByRole("option", { name: "Top left" });
      await userEvent.click(topLeftOption);

      expect(callMock).toHaveBeenCalledWith("pet_set_position", { x: 16, y: 16 });
      expect(onChange).toHaveBeenCalledWith({ x: 16, y: 16 });
    });

    it("when position is arbitrary/free, shows 'Custom' option in dropdown", async () => {
      render(<PetPositionPicker current={{ x: 500, y: 300 }} onCurrentChange={vi.fn()} />);
      const select = await screen.findByTestId("settings-pet-position-select");
      expect(select.textContent).toContain("Custom");
    });

    it("rolls back position on pet_set_position error", async () => {
      const onChange = vi.fn();
      callMock.mockRejectedValueOnce(new Error("IPC failure"));
      render(<PetPositionPicker current={{ x: 1744, y: 884 }} onCurrentChange={onChange} />);
      const select = await screen.findByTestId("settings-pet-position-select");

      await userEvent.click(select);
      const topLeftOption = await screen.findByRole("option", { name: "Top left" });
      await userEvent.click(topLeftOption);

      await waitFor(() => {
        expect(onChange).toHaveBeenLastCalledWith({ x: 1744, y: 884 });
      });
    });

    it("clicking 'Default position' button calls pet_position_reset", async () => {
      const onChange = vi.fn();
      render(<PetPositionPicker current={{ x: 500, y: 300 }} onCurrentChange={onChange} />);
      const resetBtn = await screen.findByTestId("settings-pet-position-reset");

      await userEvent.click(resetBtn);
      expect(callMock).toHaveBeenCalledWith("pet_position_reset", {});
      await waitFor(() => {
        expect(onChange).toHaveBeenCalledWith({ x: 1744, y: 884 });
      });
    });

    it("computes zone coordinates for secondary monitor when pet is located there", async () => {
      const onChange = vi.fn();
      // Secondary monitor is at x: -2048, y: 0, width: 2048, height: 1152
      render(<PetPositionPicker current={{ x: -1000, y: 500 }} onCurrentChange={onChange} />);
      const select = await screen.findByTestId("settings-pet-position-select");

      await userEvent.click(select);
      const topLeftOption = await screen.findByRole("option", { name: "Top left" });
      await userEvent.click(topLeftOption);

      // -2048 + 16 = -2032, y = 16
      expect(callMock).toHaveBeenCalledWith("pet_set_position", { x: -2032, y: 16 });
      expect(onChange).toHaveBeenCalledWith({ x: -2032, y: 16 });
    });
  });
});
