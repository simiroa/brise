import { describe, expect, it, vi } from "vitest";
import { render, waitFor } from "@testing-library/react";

const resolveMock = vi.fn();
vi.mock("../../lib/viewBlock/resolve", () => ({ resolveViewBlocks: (...a: unknown[]) => resolveMock(...a) }));

import { HtmlSandboxFrame } from "./HtmlSandboxFrame";

const SRC = '<p>합계</p><div data-b="view">view: sheet\nsheet: 표 (s1)\nshow: value\nrange: B3</div>';

describe("HtmlSandboxFrame — K6 데이터 블록", () => {
  it("치환 결과가 srcdoc 에 들어가고, 치환 전에는 조건 글이 비치지 않는다", async () => {
    let done: (h: string) => void = () => {};
    resolveMock.mockReturnValue(new Promise<string>((r) => (done = r)));
    const { getByTestId, queryByTestId } = render(<HtmlSandboxFrame html={SRC} noteId="n1" />);
    expect(queryByTestId("html-sandbox-iframe")?.getAttribute("srcdoc") ?? "").not.toContain("view: sheet");
    done('<p>합계</p><div data-b="view"><span>200</span></div>');
    await waitFor(() => expect(getByTestId("html-sandbox-iframe").getAttribute("srcdoc")).toContain("<span>200</span>"));
    const f = getByTestId("html-sandbox-iframe");
    expect(f.getAttribute("srcdoc")).not.toContain("view: sheet");
    expect(f.getAttribute("sandbox")).toBe("allow-same-origin");
    expect(resolveMock).toHaveBeenCalledWith(expect.stringContaining('data-b="view"'), "n1");
  });

  it("블록이 없는 본문은 치환 청크를 부르지 않는다", () => {
    resolveMock.mockClear();
    render(<HtmlSandboxFrame html="<p>그냥 글</p>" />);
    expect(resolveMock).not.toHaveBeenCalled();
  });
});
