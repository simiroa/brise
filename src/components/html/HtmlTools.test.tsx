import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { FindBox } from "./HtmlTools";

describe("FindBox", () => {
  it("Enter 로 찾고 n/m 을 보이며, Escape 로 닫는다", () => {
    const run = vi.fn(() => ({ count: 3 }));
    render(<FindBox run={run} />);
    fireEvent.click(screen.getByTestId("html-tool-search-btn"));
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "가나" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(run).toHaveBeenLastCalledWith("가나", 1, true);
    expect(screen.getByTestId("html-tool-search-stepper-count").textContent).toMatch(/1.*3/);
    fireEvent.click(screen.getByTestId("html-tool-search-stepper-next"));
    expect(run).toHaveBeenLastCalledWith("가나", 1, false);
    expect(screen.getByTestId("html-tool-search-stepper-count").textContent).toMatch(/2.*3/);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByTestId("html-tool-search")).toBeNull();
  });
});
