import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, fireEvent } from "@testing-library/react";
import { ErrorBoundary, isChunkLoadError } from "./ErrorBoundary";

const callMock = vi.fn();
const emitNoticeMock = vi.fn();
const flushAllMock = vi.fn(async () => {});
vi.mock("../../lib/invoke", () => ({
  call: (...args: unknown[]) => callMock(...args),
  callSilent: (...args: unknown[]) => callMock(...args),
  emitNotice: (...args: unknown[]) => emitNoticeMock(...args),
  flushAll: () => flushAllMock(),
}));

const reportDiagMock = vi.fn();
vi.mock("../../lib/diag", () => ({
  reportDiag: (...args: unknown[]) => reportDiagMock(...args),
}));

function ProblemChild({ shouldThrow }: { shouldThrow: boolean }) {
  if (shouldThrow) {
    throw new Error("Test explosion");
  }
  return <div>Normal Content</div>;
}

describe("ErrorBoundary", () => {
  const consoleError = console.error;
  beforeEach(() => {
    // Suppress console.error output during deliberate throw test
    console.error = vi.fn();
    reportDiagMock.mockClear();
  });
  afterEach(() => {
    console.error = consoleError;
  });

  describe("지연 청크 실패의 재시도", () => {
    const reload = vi.fn();
    const realLocation = window.location;
    function ChunkFail(): never {
      throw new TypeError("Failed to fetch dynamically imported module: http://x/assets/a.js");
    }
    beforeEach(() => {
      reload.mockClear();
      flushAllMock.mockClear();
      emitNoticeMock.mockClear();
      Object.defineProperty(window, "location", { configurable: true, value: { ...realLocation, reload } });
    });
    afterEach(() => {
      Object.defineProperty(window, "location", { configurable: true, value: realLocation });
      vi.restoreAllMocks();
    });

    it("다시 마운트가 소용없으니 미저장을 비운 뒤 새로고침한다", async () => {
      const order: string[] = [];
      flushAllMock.mockImplementationOnce(async () => void order.push("flush"));
      reload.mockImplementationOnce(() => void order.push("reload"));
      const { getByTestId } = render(<ErrorBoundary><ChunkFail /></ErrorBoundary>);
      fireEvent.click(getByTestId("error-boundary-retry"));
      await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
      expect(order).toEqual(["flush", "reload"]);
    });

    it("오프라인이면 새로고침하지 않고 화면에 남아 안내한다", () => {
      vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
      const { getByTestId } = render(<ErrorBoundary><ChunkFail /></ErrorBoundary>);
      emitNoticeMock.mockClear();
      fireEvent.click(getByTestId("error-boundary-retry"));
      expect(reload).not.toHaveBeenCalled();
      expect(emitNoticeMock).toHaveBeenCalledTimes(1);
      expect(getByTestId("error-boundary-fallback")).not.toBeNull();
    });

    it("다른 오류는 예전처럼 다시 마운트한다", () => {
      expect(isChunkLoadError(new Error("Test explosion"))).toBe(false);
      expect(isChunkLoadError(new TypeError("Importing a module script failed."))).toBe(true);
      expect(isChunkLoadError(null)).toBe(false);
    });
  });

  it("renders fallback UI when a child throws and resets on retry", () => {
    let shouldThrow = true;
    const { getByTestId, queryByTestId, queryByText, rerender } = render(
      <ErrorBoundary>
        <ProblemChild shouldThrow={shouldThrow} />
      </ErrorBoundary>
    );

    expect(getByTestId("error-boundary-fallback")).not.toBeNull();
    expect(queryByText("Test explosion")).not.toBeNull();
    expect(queryByText("Normal Content")).toBeNull();

    // Now fix the child condition and click retry
    shouldThrow = false;
    rerender(
      <ErrorBoundary>
        <ProblemChild shouldThrow={shouldThrow} />
      </ErrorBoundary>
    );

    fireEvent.click(getByTestId("error-boundary-retry"));

    expect(queryByTestId("error-boundary-fallback")).toBeNull();
    expect(queryByText("Normal Content")).not.toBeNull();
  });

  it("renders fallbackTitle when provided (EditorPanel / root boundary wiring)", () => {
    const { getByTestId, getByText } = render(
      <ErrorBoundary fallbackTitle="Editor crashed">
        <ProblemChild shouldThrow={true} />
      </ErrorBoundary>,
    );
    expect(getByTestId("error-boundary-fallback")).not.toBeNull();
    expect(getByText("Editor crashed")).not.toBeNull();
  });

  // G4 (AUDIT-2026-09-26-fallback-observability.md §3): "ErrorBoundary가 프로덕션에서 에러를
  // 버린다" — the stack log used to be dev-only, so a release-build crash left no trace anywhere.
  it("reports the crash to the diag sink unconditionally (not gated on NODE_ENV === development)", () => {
    render(
      <ErrorBoundary>
        <ProblemChild shouldThrow={true} />
      </ErrorBoundary>,
    );

    expect(reportDiagMock).toHaveBeenCalledTimes(1);
    const [level, feature, code, message] = reportDiagMock.mock.calls[0];
    expect(level).toBe("error");
    expect(feature).toBe("render");
    expect(code).toBe("boundary_caught");
    expect(message).toContain("Test explosion");
  });
});
