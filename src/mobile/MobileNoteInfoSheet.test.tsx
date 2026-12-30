import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("./useBackClosable", () => ({ useBackClosable: () => {} }));
import { countNoteChars, MobileNoteInfoSheet } from "./MobileNoteInfoSheet";

const sec = (kind: string, body_md: string) => ({ id: body_md, name: "s", body_md, position: 0, kind }) as never;

describe("MobileNoteInfoSheet — 숫자 타일 셋", () => {
  it("글자 수는 글 섹션만 센다(관계도·시트 제외, 공백 접기)", () => {
    expect(countNoteChars([sec("text", "안녕  하세요"), sec("diagram", "{\"nodes\":[]}"), sec("text", "<p>둘</p>")])).toBe("안녕 하세요".length + 1);
  });

  it("고친 날 · 섹션 n개 · 글자 n자를 같은 숫자로 보여 준다", () => {
    const detail = { note: { updated_at: "2026-12-02T09:00:00" }, sections: [sec("text", "가나다"), sec("sheet", "x")] } as never;
    render(<MobileNoteInfoSheet detail={detail} onClose={() => {}} />);
    expect(screen.getByText("12/2")).toBeTruthy();
    expect(screen.getByText("2")).toBeTruthy(); // 섹션 2 (en: "{{n}}")
    expect(screen.getByText("3")).toBeTruthy(); // 글자 3
  });
});
