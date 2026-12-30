import { beforeEach, describe, expect, it, vi } from "vitest";

const callMock = vi.fn();
vi.mock("./invoke", () => ({
  call: (...a: unknown[]) => callMock(...a),
  callSilent: (...a: unknown[]) => callMock(...a),
  flushAll: vi.fn(async () => undefined),
  emitNotice: vi.fn(),
}));
const importOne = vi.fn();
vi.mock("./docImport", async (orig) => ({ ...(await orig<typeof import("./docImport")>()), importOneFile: (...a: unknown[]) => importOne(...a) }));
const reload = vi.fn(async () => undefined);
vi.mock("../stores/notes", () => ({ useNotesStore: { getState: () => ({ reloadActive: reload }) } }));

import { importIntoSection } from "./importIntoSection";

const target = { id: "t", kind: "page", body_md: "<p>원본</p>" };

beforeEach(() => {
  callMock.mockReset();
  importOne.mockReset();
  reload.mockClear();
  callMock.mockImplementation(async (cmd: string) => {
    if (cmd === "section_import_scan") return { files: ["a.docx"], skipped: 0 };
    if (cmd === "note_get") return { sections: [target] };
    return undefined;
  });
});

describe("importIntoSection", () => {
  it("이어 붙일 수 있는 섹션은 본문을 합치고 임시 섹션을 지운다", async () => {
    importOne.mockResolvedValue({ sections: [{ id: "tmp", kind: "page", body_md: "<p>새 글</p>" }], truncated: false, dropped: [] });
    await importIntoSection("n", "t", ["a.docx"]);
    expect(callMock).toHaveBeenCalledWith("section_delete", { id: "tmp" });
    expect(callMock).toHaveBeenCalledWith("section_update", { id: "t", body_md: "<p>원본</p>\n<p>새 글</p>" });
  });

  it("못 붙이는 종류(글 섹션)는 새 섹션으로 남기고 지금 섹션은 건드리지 않는다", async () => {
    importOne.mockResolvedValue({ sections: [{ id: "tx", kind: "text", body_md: "글" }], truncated: false, dropped: [] });
    await importIntoSection("n", "t", ["a.pdf"]);
    expect(callMock).not.toHaveBeenCalledWith("section_delete", expect.anything());
    expect(callMock).not.toHaveBeenCalledWith("section_update", expect.anything());
    expect(reload).toHaveBeenCalled();
  });
});
