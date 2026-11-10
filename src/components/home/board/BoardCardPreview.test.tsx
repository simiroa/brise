import { beforeEach, describe, it, expect, vi } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { BoardCardPreview, previewText } from "./BoardCardPreview";

const callSilentMock = vi.fn();
vi.mock("../../../lib/invoke", () => ({
  callSilent: (...a: unknown[]) => callSilentMock(...a),
}));
vi.mock("../../../lib/attachmentsBase", () => ({
  useAttachmentsBase: () => ({ baseDir: "/base", convert: (p: string) => `asset://${p}` }),
}));

describe("previewText", () => {
  it("reads text sections without Markdown symbols, skipping todos, tables, rules and other kinds", () => {
    const md = [
      "# 제목",
      "- [ ] 할 일",
      "**굵게** 그리고 [링크](https://x.y) ![그림](a.png)",
      "| a | b |",
      "---",
      "> 인용",
    ].join("\n");
    expect(previewText([{ kind: "sheet", body_md: "{\"v\":1}" }, { kind: "text", body_md: md }])).toBe("제목 굵게 그리고 링크 인용");
  });
});

describe("BoardCardPreview", () => {
  beforeEach(() => callSilentMock.mockReset());
  it("shows the cover thumbnail and the excerpt of the expanded note", async () => {
    callSilentMock.mockImplementation((cmd: string) =>
      Promise.resolve(
        cmd === "note_get"
          ? { sections: [{ kind: "text", body_md: "첫 줄\n둘째 줄" }] }
          : { note_id: "n1", rel_path: "n1/a.png.thumb.jpg", attachment_id: "a1" },
      ),
    );
    const { findByTestId } = render(<BoardCardPreview noteId="n1" />);
    expect((await findByTestId("board-card-excerpt")).textContent).toBe("첫 줄 둘째 줄");
    await waitFor(async () => expect((await findByTestId("board-card-thumb")).getAttribute("src")).toBe("asset:///base/n1/a.png.thumb.jpg"));
  });

  it("renders nothing for an empty note without images", async () => {
    callSilentMock.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === "note_get" ? { sections: [] } : { note_id: "n1", rel_path: null, attachment_id: null }),
    );
    const { container } = render(<BoardCardPreview noteId="n1" />);
    await waitFor(() => expect(callSilentMock).toHaveBeenCalledTimes(2));
    expect(container.innerHTML).toBe("");
  });
});
