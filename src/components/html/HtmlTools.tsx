import { useMemo, useRef, useState } from "react";
import { SearchStepper } from "../common/SearchStepper";
import { ToolbarButton } from "../common/toolbar";
import { Select } from "../Select";
import "../../i18n/lazyNamespaces";
import { t } from "../../i18n/t";
import { pageHeadings } from "../../lib/htmlOutline";
import { IconCode, IconColumns2, IconEye, IconFileExport, IconSearch, IconFileImport, IconSparkles } from "../icons";
import { preloadIntentProps } from "../../lib/lazyPreload";
import { HtmlCodeEditor } from "../../lazySurfaces";

const codeEditorIntent = preloadIntentProps(HtmlCodeEditor);
import { ContextMenuShell } from "../common/ContextMenuShell";
import { useNotesStore } from "../../stores/notes";
import { VIEW_ZOOM_MAX, VIEW_ZOOM_MIN } from "../../lib/viewZoom";
import { importIntoSection } from "../../lib/importIntoSection";
import { fileExt } from "../../lib/fileKinds";
import { requestHtmlAskAi, requestPageGoto } from "./htmlSectionEvents";

/** 상단 도구줄 공용 — 보기/코드 옆에 두는 작은 도구들(오너 2026-12-05: 하단·어시스트보다 눈이 잘 간다). */
export function HtmlAiButton({ sectionId }: { sectionId: string }) {
  return (
    <ToolbarButton data-testid="html-tool-ai" title={t("htmlTools.ai_tip")} aria-label={t("htmlTools.ai_tip")} onClick={() => requestHtmlAskAi(sectionId)}>
      <IconSparkles size={14} style={{ color: "var(--accent)" }} />
    </ToolbarButton>
  );
}

/** 확대·축소·원래대로 — 페이지 섹션. 값은 호출자가 든다(섹션 안에서만 유효, 저장하지 않는다). */
export function ZoomTool({ zoom, onChange, onReset }: { zoom: number; onChange: (z: number) => void; onReset?: () => void }) {
  const step = (d: number) => onChange(Math.min(VIEW_ZOOM_MAX, Math.max(VIEW_ZOOM_MIN, Math.round((zoom + d) * 10) / 10)));
  return (
    <span className="html-tool-zoom" data-testid="html-tool-zoom">
      <ToolbarButton data-testid="html-zoom-out" title={t("htmlTools.zoom_out")} aria-label={t("htmlTools.zoom_out")} disabled={zoom <= VIEW_ZOOM_MIN} onClick={() => step(-0.1)}>−</ToolbarButton>
      <ToolbarButton className="toolbar-btn--text" data-testid="html-zoom-reset" title={t("htmlTools.zoom_reset")} aria-label={t("htmlTools.zoom_reset")} onClick={() => (onReset ?? (() => onChange(1)))()}>{Math.round(zoom * 100)}%</ToolbarButton>
      <ToolbarButton data-testid="html-zoom-in" title={t("htmlTools.zoom_in")} aria-label={t("htmlTools.zoom_in")} disabled={zoom >= VIEW_ZOOM_MAX} onClick={() => step(0.1)}>+</ToolbarButton>
    </span>
  );
}

/** 보기 | 분할 | 코드 — 아이콘 토글. 도구가 늘고 줄어도 줄 맨 앞이라 제자리다. */
export type HtmlViewMode = "view" | "split" | "code";
export function ModeToggle({ mode, onMode }: { mode: HtmlViewMode; onMode: (m: HtmlViewMode) => void }) {
  return (
    <>
      <ToolbarButton active={mode === "view"} testid="html-mode-view" title={t("editor.html_mode_view")} onClick={() => onMode("view")}>
        <IconEye size={15} />
      </ToolbarButton>
      <ToolbarButton active={mode === "split"} testid="html-mode-split" title={t("htmlTools.mode_split")} onClick={() => onMode("split")} {...codeEditorIntent}>
        <IconColumns2 size={15} />
      </ToolbarButton>
      <ToolbarButton active={mode === "code"} testid="html-mode-code" title={t("editor.html_mode_code")} onClick={() => onMode("code")} {...codeEditorIntent}>
        <IconCode size={15} />
      </ToolbarButton>
    </>
  );
}

// 이어 붙일 수 있는 파일만 고르게 한다 — 문서·웹 파일(.hwp 는 변환기가 없어 섹션으로 못 가져온다).
const IMPORT_EXTS = ["docx", "hwpx", "pdf", "html", "htm"];

/** 파일 선택창 → 고른 파일을 이 섹션에 불러온다. 도구줄 "불러오기"와 시작 화면 "HTML 파일 가져오기"가 같은 길. */
export async function pickAndImportInto(noteId: string, sectionId: string, exts: string[] = IMPORT_EXTS): Promise<void> {
  try {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const picked = await open({ multiple: true, filters: [{ name: t("htmlTools.import_filter"), extensions: exts }] });
    if (!picked) return;
    const paths = (Array.isArray(picked) ? picked : [picked]).filter((p) => exts.includes(fileExt(p)));
    if (paths.length) await importIntoSection(noteId, sectionId, paths);
  } catch {
    // silent-ok: 가져오기 실패는 call() 이 알림으로 알렸고, 대화상자 플러그인이 없는 환경은 조용히 넘어간다.
  }
}

/** 불러오기 — 파일을 골라 이 노트에 **새 섹션**으로 가져온다(지금 섹션을 덮어쓰지 않는다). 가져오기 갈래는 드롭·메뉴와 같은 한 길(importFilesAsSections). */
export function ImportTool({ sectionId }: { sectionId: string }) {
  const noteId = useNotesStore((s) => s.activeNote?.note.id);
  return (
    <ToolbarButton testid="html-tool-import" title={t("htmlTools.import_tip")} onClick={() => noteId && void pickAndImportInto(noteId, sectionId)}>
      <IconFileImport size={15} />
    </ToolbarButton>
  );
}

/** 내보내기 — 인쇄(= PDF 저장) · HTML 파일로 저장. 슬라이드 인쇄는 전체 장 한 장 한 쪽. */
export function ExportTool({ onPrint, onSave, printDisabled = false }: { onPrint: () => void; onSave: () => void; printDisabled?: boolean }) {
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  const row = (id: string, label: string, run: () => void, disabled = false) => (
    <button type="button" role="menuitem" className="menu-row menu-item" data-testid={id} disabled={disabled} onClick={() => { setAnchor(null); run(); }} style={{ color: "inherit" }}>
      <span>{label}</span>
    </button>
  );
  return (
    <>
      <ToolbarButton
        testid="html-tool-export"
        title={t("htmlTools.export_tip")}
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAnchor(anchor ? null : { x: r.left, y: r.bottom + 4 });
        }}
      >
        <IconFileExport size={15} />
      </ToolbarButton>
      <ContextMenuShell anchor={anchor} onClose={() => setAnchor(null)} minWidth={180} testId="html-export-menu" ariaLabel={t("htmlTools.export_tip")}>
        {row("html-export-print", t("htmlTools.export_print"), onPrint, printDisabled)}
        {row("html-export-html", t("htmlTools.save_html"), onSave)}
      </ContextMenuShell>
    </>
  );
}

/** 보기 안 찾기 — 관계도 찾기(DiagramSection)와 같은 모양: 입력 + n/m ◀ ▶ + ×. 일치 판정·이동은 호출자(run)가 한다. */
type FindRun = (q: string, dir: 1 | -1, fresh: boolean) => { count: number };
export function FindBox({ run, testId = "html-tool-search", always = false }: { run: FindRun; testId?: string; /** 왼쪽 위 버블처럼 입력창이 늘 보이는 형태(닫기 버튼 없음, Esc 는 지우기). */ always?: boolean }) {
  const [open, setOpen] = useState(always);
  const [q, setQ] = useState("");
  const [state, setState] = useState({ index: 0, count: 0 });
  const fresh = useRef(true);
  const input = useRef<HTMLInputElement>(null);
  const step = (dir: 1 | -1) => {
    if (!q.trim()) return;
    const { count } = run(q.trim(), dir, fresh.current);
    setState((s) => ({ count, index: !count ? 0 : fresh.current ? (dir > 0 ? 1 : count) : ((s.index - 1 + dir + count) % count) + 1 }));
    fresh.current = false;
  };
  const close = () => { if (!always) setOpen(false); setQ(""); setState({ index: 0, count: 0 }); fresh.current = true; };
  if (!open) {
    return (
      <ToolbarButton data-testid={`${testId}-btn`} title={t("htmlTools.search_tip")} aria-label={t("htmlTools.search_tip")} onClick={() => setOpen(true)}>
        <IconSearch size={14} />
      </ToolbarButton>
    );
  }
  const miss = fresh.current === false && state.count === 0;
  return (
    <span className="html-tool-search" data-testid={testId}>
      <input
        ref={input}
        autoFocus
        className="field field--sm"
        style={miss ? { outline: "1px solid var(--danger)" } : undefined}
        value={q}
        placeholder={t("htmlTools.search_ph")}
        aria-label={t("htmlTools.search_tip")}
        onChange={(e) => { setQ(e.target.value); fresh.current = true; setState({ index: 0, count: 0 }); }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.nativeEvent.isComposing) return; // 한글 조합 중 Enter 는 글자 확정이다
          if (e.key === "Enter") { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
          else if (e.key === "Escape") { e.preventDefault(); close(); }
        }}
      />
      {q.trim() !== "" && !fresh.current && <SearchStepper index={state.index} count={state.count} onPrev={() => step(-1)} onNext={() => step(1)} testId={`${testId}-stepper`} />}
      {!always && <ToolbarButton data-testid={`${testId}-close`} title={t("htmlTools.search_close")} aria-label={t("htmlTools.search_close")} onClick={close}>×</ToolbarButton>}
    </span>
  );
}

/** 렌더된 문서(iframe) 안 찾기 — 페이지·문서 공용. 개수는 보이는 글자에서 세고, 이동은 브라우저 find 가 한다(래핑 포함). */
function frameFindRun(getWin: () => Window | null): FindRun {
  return (q, dir, fresh) => {
    const w = getWin() as (Window & { find?: (...a: unknown[]) => boolean }) | null;
    const text = (w?.document.body?.innerText ?? w?.document.body?.textContent ?? "").toLowerCase();
    const needle = q.toLowerCase();
    let count = 0;
    for (let i = text.indexOf(needle); i >= 0; i = text.indexOf(needle, i + needle.length)) count++;
    if (!w?.find || !count) return { count: 0 };
    if (fresh) w.getSelection()?.removeAllRanges();
    w.find(q, false, dir < 0, true, false, false, false);
    return { count };
  };
}

/** 코드 보기 안 찾기 — textarea 에서 일치 위치를 골라 놓는다(입력 포커스는 돌려준다). */
export function textareaFindRun(getTa: () => HTMLTextAreaElement | null): FindRun {
  return (q, dir, fresh) => {
    const ta = getTa();
    if (!ta) return { count: 0 };
    const v = ta.value.toLowerCase();
    const n = q.toLowerCase();
    let count = 0;
    for (let i = v.indexOf(n); i >= 0; i = v.indexOf(n, i + n.length)) count++;
    if (!count) return { count: 0 };
    const from = fresh ? -1 : dir > 0 ? ta.selectionEnd - 1 : ta.selectionStart;
    let at = dir > 0 ? v.indexOf(n, from + 1) : v.lastIndexOf(n, from - 1);
    if (at < 0) at = dir > 0 ? v.indexOf(n) : v.lastIndexOf(n);
    const prev = document.activeElement as HTMLElement | null;
    ta.focus();
    ta.setSelectionRange(at, at + n.length);
    prev?.focus();
    return { count };
  };
}

export function FrameFind({ getWin }: { getWin: () => Window | null }) {
  const run = useMemo(() => frameFindRun(getWin), [getWin]);
  return <FindBox run={run} always />;
}

/** 페이지 — 제목 바로가기 + 페이지 안 찾기. getWin: 보기 iframe 의 window(allow-same-origin 이라 닿는다). */
export function PageTools({ sectionId, html, getWin }: { sectionId: string; html: string; getWin: () => Window | null }) {
  const heads = useMemo(() => pageHeadings(html), [html]);
  return (
    <>
      {heads.length > 1 && (
        <Select
          testid="html-tool-toc"
          ariaLabel={t("htmlTools.toc_tip")}
          value=""
          onChange={(v) => v !== "" && requestPageGoto(sectionId, +v)}
          options={[
            { value: "", label: t("htmlTools.toc") },
            ...heads.map((h, i) => ({ value: String(i), label: "\xa0\xa0".repeat(h.level - 1) + h.text })),
          ]}
          className="field-select html-jump"
        />
      )}
      <FrameFind getWin={getWin} />
    </>
  );
}

