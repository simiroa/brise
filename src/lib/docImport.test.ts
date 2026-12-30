import { beforeEach, describe, expect, it, vi } from "vitest";

// importOneFile(파일 하나 -> 섹션들) · addDropped/droppedNotice(옮기지 못한 요소 알림) 단위 테스트.
// 배치(스캔 · 진행 토스트 · 되돌리기)는 noteActions.test.ts 의 importFilesAsSections 가 지킨다 - 여기는 갈래만.
// 직렬화 규칙 자체는 docImportHtmlContract.test.ts 가 진짜 함수로 지키므로 여기서는 결정적인 가짜로 바꾼다.

const callMock = vi.fn();
const callSilentMock = vi.fn();
const emitNoticeMock = vi.fn();
vi.mock("./invoke", () => ({
  emitNotice: (...args: unknown[]) => emitNoticeMock(...args),
  call: (...args: unknown[]) => callMock(...args),
  callSilent: (...args: unknown[]) => callSilentMock(...args),
}));

const reportFallbackMock = vi.fn();
vi.mock("./diag", () => ({
  reportFallback: (...args: unknown[]) => reportFallbackMock(...args),
}));

import { addDropped, droppedNotice, importOneFile, oversizeNotice } from "./docImport";
import { t } from "../i18n/t";

const richOut = (over: Record<string, unknown> = {}) => ({
  name: "문서",
  html: "<p>본문</p>",
  image_count: 0,
  dropped: [],
  images: [],
  ...over,
});

const created = { id: "s-rich", name: "문서" };

/** call() 쪽: 섹션 생성과 텍스트 추출 가져오기. callSilent() 쪽 doc_import_html 은 테스트가 정한다. */
function setupCall() {
  callMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === "section_create_with_body") return { ...created, name: args?.name, body_md: args?.body_md };
    if (cmd === "section_import_file") {
      return { sections: [{ id: `text-${args?.file_path}` }], truncated: false };
    }
    return undefined;
  });
}

const callCmds = () => callMock.mock.calls.map((c) => c[0]);

describe("importOneFile", () => {
  beforeEach(() => {
    callMock.mockReset();
    callSilentMock.mockReset();
    reportFallbackMock.mockReset();
    setupCall();
  });

  describe.each(["hwpx", "docx"])("%s - 서식형", (ext) => {
    it("doc_import_html(callSilent) -> section_create_with_body(kind page), 텍스트 추출은 부르지 않는다", async () => {
      callSilentMock.mockResolvedValue(
        richOut({ name: "회의록", html: "<p>안녕</p>", dropped: [{ kind: "equation", count: 2 }] }),
      );

      const out = await importOneFile("n1", `C:/docs/회의록.${ext}`);

      expect(callSilentMock).toHaveBeenCalledWith("doc_import_html", {
        note_id: "n1",
        file_path: `C:/docs/회의록.${ext}`,
      });
      expect(callMock).toHaveBeenCalledWith("section_create_with_body", {
        note_id: "n1",
        name: "회의록",
        body_md: "<p>안녕</p>",
        kind: "page",
      });
      expect(callCmds()).toEqual(["section_create_with_body"]);
      expect(out.sections.map((s) => s.name)).toEqual(["회의록"]);
      expect(out.truncated).toBe(false);
      expect(out.dropped).toEqual([{ kind: "equation", count: 2 }]);
      expect(reportFallbackMock).not.toHaveBeenCalled();
    });

    it("확장자는 대소문자를 가리지 않는다", async () => {
      callSilentMock.mockResolvedValue(richOut());
      await importOneFile("n1", `C:\\docs\\REPORT.${ext.toUpperCase()}`);
      expect(callSilentMock).toHaveBeenCalledTimes(1);
      expect(callCmds()).toEqual(["section_create_with_body"]);
    });

    it("dropped 가 응답에 없어도 만든 섹션을 실패로 세지 않는다 (빈 배열)", async () => {
      callSilentMock.mockResolvedValue({ name: "문서", html: "<p>x</p>", image_count: 0 });
      const out = await importOneFile("n1", `a.${ext}`);
      expect(out.dropped).toEqual([]);
      expect(out.sections).toHaveLength(1);
    });

    it("doc_import_html 이 거절하면 형식별 코드 <ext>_rich_failed + 확장자·에러 코드만 남기고 텍스트 추출로 후퇴한다", async () => {
      // 메시지에 경로가 들어 있어도 진단 기록에는 확장자와 코드만 가야 한다.
      callSilentMock.mockRejectedValue({ code: "VALIDATION", message: `C:/secret/암호.${ext}: 암호화된 문서` });

      const out = await importOneFile("n1", `C:/secret/암호.${ext}`);

      expect(reportFallbackMock).toHaveBeenCalledTimes(1);
      expect(reportFallbackMock).toHaveBeenCalledWith("doc-import", `${ext}_rich_failed`, `ext=${ext} code=VALIDATION`);
      expect(JSON.stringify(reportFallbackMock.mock.calls)).not.toContain("secret");
      expect(callMock).toHaveBeenCalledWith("section_import_file", { note_id: "n1", file_path: `C:/secret/암호.${ext}` });
      expect(callCmds()).not.toContain("section_create_with_body");
      expect(out.sections.map((s) => s.id)).toEqual([`text-C:/secret/암호.${ext}`]);
      expect(out.dropped).toEqual([]); // 텍스트 추출로 만든 섹션에는 보고할 누락 정보가 없다
      expect(out.fellBackToText).toBe(true); // U-1: 배치가 끝에 알린다
    });

    it("암호화된 문서는 후퇴하지 않고 사유를 알리고 던진다 (U-1)", async () => {
      emitNoticeMock.mockReset();
      callSilentMock.mockRejectedValue({ code: "VALIDATION", message: "encrypted hwpx is not supported" });

      await expect(importOneFile("n1", `a.${ext}`)).rejects.toBeTruthy();

      expect(emitNoticeMock).toHaveBeenCalledWith(t("export.import_encrypted"));
      expect(callCmds()).toEqual([]);
      expect(reportFallbackMock).not.toHaveBeenCalled();
    });

    it("AppError 모양이 아닌 거절(맨 문자열)은 'unknown' 코드로 남기고 후퇴한다", async () => {
      callSilentMock.mockRejectedValue("invalid args `file_path` for command doc_import_html");
      await importOneFile("n1", `a.${ext}`);
      expect(reportFallbackMock).toHaveBeenCalledWith("doc-import", `${ext}_rich_failed`, `ext=${ext} code=unknown`);
      expect(callCmds()).toEqual(["section_import_file"]);
    });

    it("본문이 비면(글자도 그림도 없음) 빈 섹션을 만들지 않고 <ext>_rich_empty 뒤 후퇴하고 첨부를 정리한다", async () => {
      callSilentMock.mockImplementation(async (cmd: string) => {
        if (cmd === "doc_import_html") return richOut({ html: "<p> </p>", attachment_ids: ["att1"] });
        return { removed: true };
      });

      await importOneFile("n1", `a.${ext}`);

      expect(reportFallbackMock).toHaveBeenCalledWith("doc-import", `${ext}_rich_empty`, expect.stringContaining(`ext=${ext}`));
      expect(callCmds()).toEqual(["section_import_file"]);
      expect(callSilentMock).toHaveBeenCalledWith("attachment_remove", { id: "att1" });
    });

    it("그림은 att:<id> 로 바꿔 page 섹션 본문에 싣는다", async () => {
      callSilentMock.mockResolvedValue(
        richOut({ html: '<p>가</p><img src="n/0-a.png" data-rel-path="n/0-a.png">', images: [{ rel_path: "n/0-a.png", attachment_id: "att9" }] }),
      );
      await importOneFile("n1", `a.${ext}`);
      const args = callMock.mock.calls.find((c) => c[0] === "section_create_with_body")![1] as { body_md: string; kind: string };
      expect(args.kind).toBe("page");
      expect(args.body_md).toContain('src="att:att9"');
      expect(args.body_md).not.toContain("data-rel-path");
    });

    it("section_create_with_body 가 실패하면 후퇴하지 않고 그대로 던진다 (call() 이 이미 토스트를 띄웠다)", async () => {
      callSilentMock.mockResolvedValue(richOut());
      callMock.mockImplementation(async (cmd: string) => {
        if (cmd === "section_create_with_body") throw new Error("create failed");
        return { sections: [], truncated: false };
      });

      await expect(importOneFile("n1", `a.${ext}`)).rejects.toThrow("create failed");

      expect(callCmds()).toEqual(["section_create_with_body"]);
      expect(reportFallbackMock).not.toHaveBeenCalled();
    });

    it("section_create_with_body 실패 시에도 생성된 첨부들을 정리하고 던진다 (R-4)", async () => {
      callSilentMock.mockImplementation(async (cmd: string) => {
        if (cmd === "doc_import_html") return richOut({ attachment_ids: ["att1"] });
        return { removed: true };
      });
      callMock.mockImplementation(async (cmd: string) => {
        if (cmd === "section_create_with_body") throw new Error("create failed");
        return { sections: [], truncated: false };
      });

      await expect(importOneFile("n1", `a.${ext}`)).rejects.toThrow("create failed");

      expect(callSilentMock).toHaveBeenCalledWith("attachment_remove", { id: "att1" });
    });
  });

  describe("그 밖의 확장자", () => {
    it.each(["a.md", "a.txt", "a.pdf", "a.csv", "noext", "a.docx.bak"])(
      "%s - section_import_file 그대로, doc_import_html 도 직렬화도 진단도 건드리지 않는다",
      async (path) => {
        const out = await importOneFile("n1", path);

        expect(callMock).toHaveBeenCalledWith("section_import_file", { note_id: "n1", file_path: path });
        expect(callCmds()).toEqual(["section_import_file"]);
        expect(callSilentMock).not.toHaveBeenCalled();
        expect(reportFallbackMock).not.toHaveBeenCalled();
        expect(out.dropped).toEqual([]);
      },
    );

    it("pptx·pdf - 곧바로 글자 추출(section_import_file) — 슬라이드·쪽 그림 섹션을 만들지 않는다", async () => {
      callMock.mockImplementation(async (_c: string, a: { file_path: string }) => ({ sections: [{ id: `text-${a.file_path}` }], truncated: false }));
      for (const f of ["C:\\덱\\분기 보고.pptx", "C:/x/a.pdf"]) {
        const out = await importOneFile("n1", f);
        expect(out.sections.map((s) => s.id)).toEqual([`text-${f}`]);
        expect(out.fellBackToText).toBeUndefined();
      }
      expect(callMock.mock.calls.map((c) => c[0])).toEqual(["section_import_file", "section_import_file"]);
    });

    it("텍스트 추출 결과(여러 섹션 · truncated)를 그대로 돌려준다", async () => {
      callMock.mockResolvedValue({ sections: [{ id: "w1" }, { id: "w2" }], truncated: true });
      const out = await importOneFile("n1", "book.xlsx");
      expect(out.sections.map((s) => s.id)).toEqual(["w1", "w2"]);
      expect(out.truncated).toBe(true);
    });
  });
});

describe("addDropped / droppedNotice", () => {
  const notice = (parts: string[], n: number) => t("editor.doc_import_dropped", { n, detail: parts.join(", ") });

  it("아무것도 못 옮기지 않았으면 알림이 없다 (0개 항목은 무시)", () => {
    const acc = new Map<string, number>();
    addDropped(acc, []);
    addDropped(acc, [{ kind: "equation", count: 0 }]);
    expect(acc.size).toBe(0);
    expect(droppedNotice(acc)).toBeNull();
  });

  it("파일들을 합산한다 - 같은 종류는 더하고 라벨은 종류별 문구", () => {
    const acc = new Map<string, number>();
    addDropped(acc, [
      { kind: "header_footer", count: 1 },
      { kind: "equation", count: 2 },
    ]);
    addDropped(acc, [{ kind: "equation", count: 1 }]);

    expect(droppedNotice(acc)).toBe(
      notice([`${t("editor.doc_import_kind_header_footer")} 1`, `${t("editor.doc_import_kind_equation")} 3`], 4),
    );
  });

  it("docx 메모(comment)는 전용 라벨로 모인다 - 기타가 아니다", () => {
    const acc = new Map<string, number>();
    addDropped(acc, [{ kind: "comment", count: 3 }]);
    addDropped(acc, [{ kind: "comment", count: 1 }]);
    expect(t("editor.doc_import_kind_comment")).not.toBe("editor.doc_import_kind_comment"); // 키가 실제로 번역된다
    expect(t("editor.doc_import_kind_comment")).not.toBe(t("editor.doc_import_kind_other"));
    expect(droppedNotice(acc)).toBe(notice([`${t("editor.doc_import_kind_comment")} 4`], 4));
    expect(acc.has("editor.doc_import_kind_other")).toBe(false);
  });

  it("라벨이 있는 모든 종류(hwpx·docx 공통)가 기타로 새지 않는다", () => {
    const kinds = [
      "header_footer", "equation", "shape", "ole", "chart", "image_format", "field", "image_missing", "image_limit", "comment",
    ];
    const acc = new Map<string, number>();
    addDropped(acc, kinds.map((kind) => ({ kind, count: 1 })));
    expect(acc.size).toBe(kinds.length);
    expect(acc.has("editor.doc_import_kind_other")).toBe(false);
  });

  it("모르는 종류는 '기타' 하나로 모아 맨 뒤에 둔다 (객체 프로토타입 이름도 안전하게)", () => {
    const acc = new Map<string, number>();
    addDropped(acc, [
      { kind: "weird_kind", count: 1 },
      { kind: "equation", count: 1 },
      { kind: "constructor", count: 2 },
      { kind: "shape", count: 1 },
    ]);

    expect(droppedNotice(acc)).toBe(
      notice(
        [
          `${t("editor.doc_import_kind_equation")} 1`,
          `${t("editor.doc_import_kind_shape")} 1`,
          `${t("editor.doc_import_kind_other")} 3`,
        ],
        5,
      ),
    );
  });
});

describe.each(["html", "htm"])(".%s - 그림만 첨부로 꺼내는 갈래", (ext) => {
  beforeEach(() => {
    callMock.mockReset();
    callSilentMock.mockReset();
    reportFallbackMock.mockReset();
    setupCall();
  });

  it("Rust 가 돌려준 본문을 그대로 넣는다 — importedDocHtml 을 거치지 않아 att: 그림이 남고 표 스타일이 안 바뀐다", async () => {
    const html = '<table><tr><td>가</td></tr></table><img src="att:a1">';
    callSilentMock.mockResolvedValue(richOut({ html, image_count: 1, attachment_ids: ["a1"] }));
    const out = await importOneFile("n1", `C:/docs/보고서.${ext}`);
    expect(callSilentMock).toHaveBeenCalledWith("doc_import_html", { note_id: "n1", file_path: `C:/docs/보고서.${ext}` });
    expect(callMock).toHaveBeenCalledWith("section_create_with_body", { note_id: "n1", name: "문서", body_md: html, kind: "page" });
    expect(out.imagesImported).toBe(1);
    expect(out.oversizeKb).toBeUndefined();
  });

  it("거절하면 지금처럼 텍스트 가져오기(section_import_file)로 물러난다", async () => {
    callSilentMock.mockRejectedValue({ code: "IO", message: "x" });
    const out = await importOneFile("n1", `C:/docs/a.${ext}`);
    expect(callCmds()).toEqual(["section_import_file"]);
    expect(out.fellBackToText).toBe(true);
  });

  it("그림을 꺼낸 뒤에도 512KB 를 넘으면 크기를 알린다", async () => {
    callSilentMock.mockResolvedValue(richOut({ html: `<p>${"가".repeat(200 * 1024)}</p>` }));
    const out = await importOneFile("n1", `a.${ext}`);
    expect(out.oversizeKb).toBeGreaterThan(512);
    expect(oversizeNotice(out.oversizeKb!)).toContain(String(out.oversizeKb));
  });
});

describe("droppedNotice — .html 그림 알림", () => {
  it("가져온 것과 빠진 것을 한 문장으로", () => {
    const acc = new Map<string, number>();
    addDropped(acc, [
      { kind: "image_remote", count: 2 },
      { kind: "image_missing", count: 1 },
    ]);
    const msg = droppedNotice(acc, 3)!;
    expect(msg).toContain("3");
    expect(msg).toContain(`${t("editor.doc_import_kind_image_remote")} 2`);
    expect(msg).toContain(`${t("editor.doc_import_kind_image_missing")} 1`);
  });

  it("빠진 것이 없으면 가져온 수만", () => {
    expect(droppedNotice(new Map(), 2)).toBe(t("editor.doc_import_images", { n: 2 }));
    expect(droppedNotice(new Map(), 0)).toBeNull();
  });
});
