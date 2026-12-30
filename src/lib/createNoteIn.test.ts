import { beforeEach, describe, expect, it, vi } from "vitest";

const call = vi.fn();
vi.mock("./invoke", async (importOriginal) => ({ ...(await importOriginal<object>()), call: (...a: unknown[]) => call(...a) }));

import { createNoteIn } from "./createNote";
import { useNotesStore } from "../stores/notes";

describe("createNoteIn — 노트 만들기 관문", () => {
  const loadTree = vi.fn();
  beforeEach(() => {
    call.mockReset().mockResolvedValue({ note: { id: "n1", title: "" } });
    loadTree.mockReset().mockRejectedValue(new Error("tree"));
    useNotesStore.setState({ inboxId: "inbox", loadTree });
  });

  it("본문이 없으면 받은편지함에 만들고, 새로고침이 실패해도 만든 id 를 돌려준다", async () => {
    await expect(createNoteIn({ title: "  " })).resolves.toEqual({ id: "n1", title: "" });
    expect(call).toHaveBeenCalledWith("note_create", { folder_id: "inbox" });
    expect(loadTree).toHaveBeenCalledTimes(1);
  });

  it("afterWrite 를 주면 트리를 읽지 않고, 본문이 있으면 폴더 해석은 서버 몫이다", async () => {
    call.mockResolvedValue({ note_id: "n2", title: "첫 줄" });
    const afterWrite = vi.fn();
    await expect(createNoteIn({ body: "첫 줄", afterWrite })).resolves.toEqual({ id: "n2", title: "첫 줄", sections: [] });
    expect(call).toHaveBeenCalledWith("pet_note_create", { text: "첫 줄" });
    expect(afterWrite).toHaveBeenCalledTimes(1);
    expect(loadTree).not.toHaveBeenCalled();
  });
});
