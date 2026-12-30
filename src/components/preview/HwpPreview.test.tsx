import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const callMock = vi.fn();
vi.mock("../../lib/invoke", () => ({
  call: (...a: unknown[]) => callMock(...a),
  callSilent: (...a: unknown[]) => callMock(...a),
  emitNotice: vi.fn(),
}));
const reportFallbackMock = vi.fn();
vi.mock("../../lib/diag", () => ({ reportFallback: (...a: unknown[]) => reportFallbackMock(...a) }));

import { HwpPreview } from "./HwpPreview";

const svg = (n: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><text>${n}</text></svg>`;

describe("HwpPreview", () => {
  beforeEach(() => {
    callMock.mockReset();
    reportFallbackMock.mockReset();
    let n = 0;
    globalThis.URL.createObjectURL = vi.fn(() => `blob:p${++n}`);
    globalThis.URL.revokeObjectURL = vi.fn();
  });

  it("쪽 SVG 를 처음 5쪽만 <img> 로 보이고 더 보기로 이어 본다 — 언마운트하면 URL 을 revoke 한다", async () => {
    callMock.mockResolvedValue({ pages: Array.from({ length: 8 }, (_, i) => svg(i)), page_count: 8, truncated: false });
    const { unmount } = render(<HwpPreview path="/base/n1/form.hwp" onOpenExternal={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByTestId("hwp-preview-page")).toHaveLength(5));
    expect(callMock).toHaveBeenCalledWith("doc_render_pages", { file_path: "/base/n1/form.hwp" });
    fireEvent.click(screen.getByTestId("hwp-preview-more"));
    await waitFor(() => expect(screen.getAllByTestId("hwp-preview-page")).toHaveLength(8));
    expect(screen.queryByTestId("hwp-preview-more")).toBeNull();
    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(8);
  });

  it("렌더가 실패하면 진단에 남기고 일반 파일 카드(외부에서 열기)로 물러난다", async () => {
    callMock.mockRejectedValue({ code: "VALIDATION", message: "x" });
    const onOpen = vi.fn();
    const { container } = render(<HwpPreview path="/base/n1/broken.hwpx" onOpenExternal={onOpen} />);
    await waitFor(() => expect(reportFallbackMock).toHaveBeenCalledWith("hwp-preview", "render_failed", "code=VALIDATION"));
    expect(screen.queryByTestId("hwp-preview")).toBeNull();
    const btn = container.querySelector("button");
    expect(btn).toBeTruthy();
    btn!.click();
    expect(onOpen).toHaveBeenCalled();
  });
});
