import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Editor } from "@tiptap/core";
import { PREVIEW_EXTENSIONS } from "../../../lib/editorExtensions";
import { t } from "../../../i18n/t";

const notice = vi.fn();
const removeBookmark = vi.fn(async (_a: unknown) => undefined);
const att = { id: "a1", kind: "bookmark", name: "점", url: "s1#pt-p1" };
vi.mock("../../../lib/invoke", async (orig) => ({ ...(await orig<typeof import("../../../lib/invoke")>()), emitNotice: (m: string) => notice(m) }));
vi.mock("../../../lib/bookmarks", async (orig) => ({ ...(await orig<typeof import("../../../lib/bookmarks")>()), removeBookmark: (a: unknown) => removeBookmark(a), createPoint: vi.fn(async () => false) }));
vi.mock("../../../stores/notes", async (orig) => {
  const real = await orig<typeof import("../../../stores/notes")>();
  const useNotesStore = Object.assign((s: unknown) => (real.useNotesStore as never as (x: unknown) => unknown)(s), real.useNotesStore, {
    getState: () => ({ ...real.useNotesStore.getState(), activeNote: { note: { id: "n1" }, attachments: [att], sections: [] } }),
  });
  return { ...real, useNotesStore };
});

import { MdDock } from "./MdDock";

afterEach(() => {
  cleanup();
  notice.mockClear();
  removeBookmark.mockClear();
});

const dock = (e: Editor) => render(<MdDock editor={e} noteId="n1" sectionRef={{ current: { id: "s1" } }} dockRef={{ current: null }} onOpenNote={() => {}} />);

describe("MdDock 포인트 버튼", () => {
  it("선택이 비어 포인트를 못 만들면 알린다", async () => {
    const e = new Editor({ extensions: PREVIEW_EXTENSIONS, content: "<p>본문</p>" });
    dock(e);
    fireEvent.click(screen.getByTestId("html-tool-bookmark"));
    await waitFor(() => expect(notice).toHaveBeenCalledWith(t("points.needs_selection")));
    e.destroy();
  });

  it("이미 포인트인 글 위에서 누르면 지운다(켜져 있다)", async () => {
    const e = new Editor({ extensions: PREVIEW_EXTENSIONS, content: '<p><span data-point="p1">중요</span> 뒤</p>' });
    e.commands.setTextSelection({ from: 1, to: 3 });
    dock(e);
    expect(screen.getByTestId("html-tool-bookmark").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByTestId("html-tool-bookmark"));
    await waitFor(() => expect(removeBookmark).toHaveBeenCalledWith(att));
    e.destroy();
  });
});
