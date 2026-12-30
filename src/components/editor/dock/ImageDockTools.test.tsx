import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Image from "@tiptap/extension-image";
import { ImageDockTools } from "./ImageDockTools";
import { t } from "../../../i18n/t";

afterEach(() => {
  cleanup();
});

describe("ImageDockTools", () => {
  it("renders width label, copy button, and trash button with proper titles and accessibility", () => {
    const editor = new Editor({
      extensions: [StarterKit, Image.configure({ inline: true })],
      content: '<p><img src="test.png" width="40%" /></p>',
    });
    editor.commands.setNodeSelection(1);

    render(<ImageDockTools editor={editor} />);

    const widthEl = screen.getByTitle(t("editor.image_resize_handle"));
    expect(widthEl.textContent).toBe("40%");
    expect(screen.getByTitle(t("editor.image_copy"))).toBeDefined();
    const deleteBtn = screen.getByTitle(t("ctx.remove"));
    expect(deleteBtn.getAttribute("aria-label")).toBe(t("ctx.remove"));

    editor.destroy();
  });
});
