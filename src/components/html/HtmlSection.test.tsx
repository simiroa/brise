import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, act, waitFor } from "@testing-library/react";
import { PageSection } from "./PageSection";
import { HTML_META_CSP, HTML_SECTION_MAX_BYTES } from "./sanitizeHtml";
import { requestHtmlCodeMode } from "./htmlSectionEvents";
import { UnknownSectionFallback } from "../common/UnknownSectionFallback";
import type { Section } from "../../lib/commands.gen";
import type { HtmlFamilyKind } from "../../lib/sectionKind";

const mockUpdateSectionBody = vi.fn().mockResolvedValue(undefined);
const mockReloadActive = vi.fn().mockResolvedValue(undefined);
const mockCall = vi.fn();
const mockEmitNotice = vi.fn();

vi.mock("../../stores/notes", () => ({
  useNotesStore: Object.assign(
    (sel: (s: unknown) => unknown) =>
      sel({
        activeNote: {
          note: { id: "n1", content_locked: false },
          sections: [],
          attachments: [],
        },
      }),
    {
      getState: () => ({
        activeNote: {
          note: { id: "n1", content_locked: false },
          sections: [],
          attachments: [],
        },
        savedState: "saved",
        updateSectionBody: mockUpdateSectionBody,
        reloadActive: mockReloadActive,
      }),
      setState: vi.fn(),
    },
  ),
}));

vi.mock("../../stores/settings", () => {
  const state = { uiLang: "ko", theme: "dark", accent: "#aabbcb", bgDim: 0, bgTone: 0, fontFamily: "pretendard" };
  return {
    useSettingsStore: Object.assign(
      (sel: (s: typeof state) => unknown) => sel(state),
      { getState: () => state },
    ),
  };
});

vi.mock("../../lib/invoke", () => ({
  call: (...args: unknown[]) => mockCall(...args),
  callSilent: vi.fn(),
  emitNotice: (...args: unknown[]) => mockEmitNotice(...args),
  registerFlush: vi.fn(() => () => {}),
}));

vi.mock("../../lib/attachmentsBase", () => ({
  useAttachmentsBase: () => ({ baseDir: null, convert: null }),
}));

vi.mock("../../lazySurfaces", () => {
  const React = require("react");
  const MockEditor = React.forwardRef(
    (
      {
        value,
        readOnly,
        wordWrap,
        placeholder,
        onChange,
        onBlur,
      }: {
        value: string;
        readOnly?: boolean;
        wordWrap?: boolean;
        placeholder?: string;
        onChange: (v: string) => void;
        onBlur?: () => void;
      },
      ref: unknown,
    ) => {
      React.useImperativeHandle(ref, () => ({
        openSearch: () => {},
        foldStyles: () => 0,
        focus: () => {},
      }));
      return React.createElement("textarea", {
        className: "html-section__code",
        "data-testid": "html-code-editor",
        "data-word-wrap": String(Boolean(wordWrap)),
        value,
        readOnly,
        placeholder,
        onChange: (e: { target: { value: string } }) => onChange(e.target.value),
        onBlur,
      });
    },
  );
  return { HtmlCodeEditor: MockEditor };
});

const MALICIOUS_PAYLOAD = [
  `<style>@import url("https://evil.test/x.css"); .ok { color: var(--text); background: url("https://evil.test/bg.png"); }</style>`,
  `<h1>안전 본문</h1>`,
  `<script>alert(1)</script>`,
  `<a href="https://evil.test/phish" target="_blank">링크 텍스트</a>`,
  `<img src="https://evil.test/track.png" onerror="alert(2)">`,
  `<img src="att:att_ok" alt="첨부사진">`,
].join("\n");

const sampleSection = (kind: HtmlFamilyKind | "slide", body_md = MALICIOUS_PAYLOAD): Section => ({
  id: `sec-${kind}-1`,
  name: kind,
  body_md,
  position: 0,
  kind,
});

function renderByKind(kind: HtmlFamilyKind | "slide", body_md?: string) {
  return render(<PageSection section={sampleSection(kind, body_md)} />);
}

describe("HTML family sections (page; 옛 slide 행도 page 로)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each<["page" | "slide", string]>([
    ["page", "페이지"],
    ["slide", "페이지"],
  ])(
    "enforces all security invariants (no allow-scripts, meta CSP, strip a[href] & external URLs) for kind=%s",
    (kind, expectedBadge) => {
      renderByKind(kind);

      const root = screen.getByTestId("html-section");
      expect(root.getAttribute("data-section-kind")).toBe("page");
      expect(screen.getByRole("toolbar", { name: expectedBadge })).toBeTruthy();

      const iframe = screen.getByTestId("html-sandbox-iframe");
      expect(iframe.getAttribute("sandbox")).toBe("allow-same-origin");
      expect(iframe.getAttribute("sandbox")).not.toContain("allow-scripts");

      const srcdoc = iframe.getAttribute("srcdoc") ?? "";
      expect(srcdoc).toContain(`http-equiv="Content-Security-Policy" content="${HTML_META_CSP}"`);
      expect(srcdoc).toContain("<h1>안전 본문</h1>");
      expect(srcdoc).toContain("링크 텍스트");
      expect(srcdoc).toContain("[첨부사진]");
      expect(srcdoc).not.toContain("<script");
      expect(srcdoc).not.toContain("onerror");
      expect(srcdoc).not.toContain("href=");
      expect(srcdoc).not.toContain("@import");
      expect(srcdoc).not.toContain("evil.test");
    },
  );

  it.each<"page" | "slide">(["page", "slide"])(
    "toggles between view and code mode and saves edits on blur for kind=%s",
    (kind) => {
      renderByKind(kind, "<p>초기</p>");
      fireEvent.click(screen.getByTestId("html-mode-code"));
      const area = screen.getByTestId("html-code-editor") as HTMLTextAreaElement;
      expect(area.value).toBe("<p>초기</p>");

      fireEvent.change(area, { target: { value: "<p>수정됨</p>" } });
      fireEvent.blur(area);
      expect(mockUpdateSectionBody).toHaveBeenCalledWith(`sec-${kind}-1`, "<p>수정됨</p>");

      fireEvent.click(screen.getByTestId("html-mode-view"));
      const iframe = screen.getByTestId("html-sandbox-iframe");
      expect(iframe.getAttribute("srcdoc")).toContain("<p>수정됨</p>");
    },
  );

  it.each<"page" | "slide">(["page", "slide"])(
    "falls back to code view when body exceeds 512KB cap for kind=%s",
    (kind) => {
      const huge = "x".repeat(HTML_SECTION_MAX_BYTES + 16);
      renderByKind(kind, huge);
      expect(screen.getByTestId("html-code-editor")).toBeTruthy();
    },
  );

  it.each<"page" | "slide">(["page", "slide"])("빈 본문은 iframe 대신 유형 안내를 보인다 (kind=%s)", (kind) => {
    renderByKind(kind, "");
    expect(screen.getByTestId("html-section-empty").textContent).toContain("무엇을 만들까요?");
    expect(screen.queryByTestId("html-sandbox-iframe")).toBeNull();
  });

  it.each<"page" | "slide">(["page", "slide"])("글이 있으면 시작 화면이 안 나온다 (kind=%s)", (kind) => {
    renderByKind(kind, "<p>있는 글</p>");
    expect(screen.queryByTestId("html-section-empty")).toBeNull();
    expect(screen.queryByTestId("html-start-tpl-compare")).toBeNull();
    expect(screen.getByTestId("html-sandbox-iframe")).toBeTruthy();
  });

  it("바깥(AI 교체·reloadActive)에서 본문이 바뀌면 따라가고, 이어서 친 글은 AI 결과 위에 저장된다", () => {
    const first = sampleSection("page", "<p>old</p>");
    const { rerender } = render(<PageSection section={first} />);
    rerender(<PageSection section={{ ...first, body_md: "<p>AI</p>" }} />);
    expect(screen.getByTestId("html-sandbox-iframe").getAttribute("srcdoc")).toContain("<p>AI</p>");
    fireEvent.click(screen.getByTestId("html-mode-code"));
    const area = screen.getByTestId("html-code-editor") as HTMLTextAreaElement;
    expect(area.value).toBe("<p>AI</p>");
    fireEvent.change(area, { target: { value: "<p>AI</p><p>사람</p>" } });
    fireEvent.blur(area);
    expect(mockUpdateSectionBody).toHaveBeenCalledWith("sec-page-1", "<p>AI</p><p>사람</p>");
  });

  it("편집 중(저장 대기)에는 바깥 본문 변경이 입력을 덮지 않는다", () => {
    const first = sampleSection("page", "<p>old</p>");
    const { rerender } = render(<PageSection section={first} />);
    fireEvent.click(screen.getByTestId("html-mode-code"));
    const area = screen.getByTestId("html-code-editor") as HTMLTextAreaElement;
    fireEvent.change(area, { target: { value: "<p>typing</p>" } });
    rerender(<PageSection section={{ ...first, body_md: "<p>AI</p>" }} />);
    expect((screen.getByTestId("html-code-editor") as HTMLTextAreaElement).value).toBe("<p>typing</p>");
  });

  it("코드 붙여넣기 신호는 대상 섹션만 코드 모드로 바꾼다", () => {
    render(
      <>
        <PageSection section={sampleSection("page", "<p>a</p>")} />
        <PageSection section={{ ...sampleSection("page", "<p>b</p>"), id: "other" }} />
      </>,
    );
    act(() => requestHtmlCodeMode("other"));
    expect(screen.getAllByTestId("html-code-editor")).toHaveLength(1);
    expect(screen.getAllByTestId("html-sandbox-iframe")).toHaveLength(1);
  });

  it("renders UnknownSectionFallback for legacy or unrecognized section kinds", () => {
    render(<UnknownSectionFallback kind="html" />);
    expect(screen.getByTestId("unknown-section-fallback").textContent).toContain("html");
  });

  it("shows remote image banner and downloads images on click", async () => {
    mockCall.mockResolvedValueOnce({
      body_md: `<p>ok</p><img src="att:att_dl" alt="원격">`,
      updated_at: "2026-12-20T00:00:01Z",
      section_updated_at: "2026-12-20T00:00:01Z",
      downloaded: 1,
      failed: 0,
      blocked: 0,
      attachment_ids: ["att_dl"],
    });
    renderByKind("page", `<p>ok</p><img src="https://example.test/a.png" alt="원격">`);
    expect(screen.getByTestId("html-remote-banner").textContent).toContain("1");
    await act(async () => {
      fireEvent.click(screen.getByTestId("html-remote-fetch"));
    });
    expect(mockCall).toHaveBeenCalledWith("section_fetch_remote_images", {
      section_id: "sec-page-1",
    });
    expect(mockReloadActive).toHaveBeenCalledWith({ rewritten: ["sec-page-1"] });
    expect(mockEmitNotice).toHaveBeenCalledWith(expect.stringContaining("1"));
    expect(screen.queryByTestId("html-remote-banner")).toBeNull();
  });

  it("원격 그림 가져오기 직전 flushSave 가 갱신한 sectionToken 을 expected_updated_at 으로 보낸다", async () => {
    const { setSectionToken, __resetSectionTokens } = await import("../../lib/sectionTokens");
    __resetSectionTokens();
    setSectionToken("sec-page-1", "2026-12-25T10:00:05Z");
    mockCall.mockResolvedValueOnce({
      body_md: `<p>ok</p><img src="att:att_dl" alt="원격">`,
      updated_at: "2026-12-25T10:00:06Z",
      section_updated_at: "2026-12-25T10:00:06Z",
      downloaded: 1,
      failed: 0,
      blocked: 0,
      attachment_ids: ["att_dl"],
    });
    render(
      <PageSection
        section={{
          ...sampleSection("page", `<p>ok</p><img src="https://example.test/a.png" alt="원격">`),
          updated_at: "2026-12-25T10:00:00Z",
        }}
      />,
    );
    await act(async () => {
      fireEvent.click(screen.getByTestId("html-remote-fetch"));
    });
    expect(mockCall).toHaveBeenCalledWith("section_fetch_remote_images", {
      section_id: "sec-page-1",
      expected_updated_at: "2026-12-25T10:00:05Z",
    });
    __resetSectionTokens();
  });

  it("hides remote image banner when readOnly or no remote images exist", () => {
    const { rerender } = render(<PageSection section={sampleSection("page", `<img src="https://example.test/a.png">`)} readOnly />);
    expect(screen.queryByTestId("html-remote-banner")).toBeNull();
    rerender(<PageSection section={sampleSection("page", `<img src="att:local">`)} />);
    expect(screen.queryByTestId("html-remote-banner")).toBeNull();
  });

  it("supports split view, code format button, and word-wrap toggle", async () => {
    renderByKind("page", `<div><p>한글</p></div>`);
    fireEvent.click(screen.getByTestId("html-mode-split"));
    expect(screen.getByTestId("html-split-view")).toBeTruthy();
    expect(screen.getByTestId("html-code-editor")).toBeTruthy();
    expect(screen.getByTestId("html-sandbox-iframe")).toBeTruthy();

    const wrapBtn = screen.getByTestId("html-code-wrap");
    expect((screen.getByTestId("html-code-editor") as HTMLTextAreaElement).getAttribute("data-word-wrap")).toBe("true");
    fireEvent.click(wrapBtn);
    expect((screen.getByTestId("html-code-editor") as HTMLTextAreaElement).getAttribute("data-word-wrap")).toBe("false");

    fireEvent.click(screen.getByTestId("html-code-format"));
    await waitFor(() => {
      const area = screen.getByTestId("html-code-editor") as HTMLTextAreaElement;
      expect(area.value).toBe("<div>\n  <p>한글</p>\n</div>");
    });
    expect(mockEmitNotice).toHaveBeenCalled();
  });
});
