import "./htmlSection.css";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Section, SectionFetchRemoteImagesOutput } from "../../lib/commands.gen";
import { htmlKindLabelKey, type HtmlFamilyKind } from "../../lib/sectionKind";
import { useNotesStore } from "../../stores/notes";
import { usePresetsStore } from "../../stores/presets";
import { patchSectionBodyCache } from "../../lib/sectionBodyCache";
import { getSectionToken, isSectionGated, setSectionToken } from "../../lib/sectionTokens";
import { clearSaveFailed, markSaveFailed } from "../../lib/sectionSaveFailures";
import { call, emitNotice, registerFlush } from "../../lib/invoke";
import { reportFallback } from "../../lib/diag";
import { countRemoteImages } from "../../lib/htmlRemoteImages";
import { formatHtml } from "../../lib/htmlFormat";
import { t } from "../../i18n/t";
import { IconChevronsDownUp, IconEye, IconLayoutDashboard, IconSearch, IconWandSparkles, IconWrapText } from "../icons";
import { ToolbarButton } from "../common/toolbar";
import { ErrorBoundary } from "../common/ErrorBoundary";
import { HtmlCodeEditor } from "../../lazySurfaces";
import type { HtmlCodeEditorHandle } from "./HtmlCodeEditor";
import { HtmlSandboxFrame } from "./HtmlSandboxFrame";
import { HtmlStartScreen } from "./HtmlStartScreen";
import { onHtmlCodeModeRequest, onHtmlSectionAction, onPageGoto, useActiveHtmlId, type HtmlSectionAction } from "./htmlSectionEvents";
import { saveHtmlDoc } from "../export/exportSave";
import { standaloneHtml } from "../../lib/htmlSectionExport";
import { useSettingsStore } from "../../stores/settings";
import { useUiStore } from "../../stores/ui";
import { nextZoom, useCtrlWheelZoom, useViewZoom } from "../../lib/viewZoom";
import { useDockScrollHide } from "../editor/dock/useDockScrollHide";
import { BookmarkTool, addFrameBookmark, useHeadingAnchor } from "./BookmarkTool";
import { plantBid } from "../../lib/htmlAnchors";
import { ImportTool, ExportTool, ModeToggle, HtmlAiButton, PageTools, ZoomTool, type HtmlViewMode } from "./HtmlTools";

const SAVE_DEBOUNCE_MS = 700;
const PREVIEW_DEBOUNCE_MS = 350;
const CODE_WRAP_KEY = "brise.htmlCodeWrap";

function readInitialWrap(): boolean {
  try {
    return localStorage.getItem(CODE_WRAP_KEY) !== "0";
  } catch {
    // silent-ok: 저장소 접근이 제한된 환경에서는 기본 줄바꿈(true)으로 동작한다
    return true;
  }
}

export interface HtmlSectionProps {
  section: Section;
  /** 읽기 전용(모바일 오프라인 사본 등). 내용 잠금(`notes.content_locked`)도 함께 반영한다. */
  readOnly?: boolean;
  /** 폰 레이아웃(보기 우선, 좁은 여백). */
  touch?: boolean;
}

/**
 * HTML 계열(page) 섹션 편집·보기 기반(PLAN-2026-12-04-section-kinds-split K1). 옛 slide 행도 이 컴포넌트가 page 로 그린다(sectionKind.isHtmlFamilyKind).
 * - 상단 kind 배지 + "보기 / 코드" 토글. 보기 모드는 `HtmlSandboxFrame`(안 B 샌드박스 + `att:` 치환 + 자동 높이).
 * - 코드 모드는 `diagram/TextPanel.tsx` 패턴의 경량 `<textarea>` + 디바운스 저장 + `registerFlush`.
 * - 원문은 DB 에 그대로 저장하고 렌더 경로에서만 sanitizer 를 거친다(§6).
 */
export function HtmlSection({
  section,
  readOnly: readOnlyProp = false,
  touch = false,
}: HtmlSectionProps) {
  const kind: HtmlFamilyKind = "page";
  const kindLabel = t(htmlKindLabelKey(kind));
  const activeNote = useNotesStore((s) => s.activeNote);
  const contentLocked = activeNote?.note.content_locked ?? false;
  const readOnly = readOnlyProp || contentLocked;
  const attachments = activeNote?.attachments ?? [];
  const noteId = activeNote?.note.id;

  const [mode, setMode] = useState<HtmlViewMode>("view");
  const [wordWrap, setWordWrap] = useState<boolean>(readInitialWrap);
  const [zoom, setZoom] = useViewZoom(section.id); // 섹션마다 기억 — 도구줄 버튼·Ctrl+휠이 같은 값
  const [source, setSource] = useState(section.body_md);
  const [renderedSource, setRenderedSource] = useState(section.body_md);
  const [fetchingRemote, setFetchingRemote] = useState(false);
  const [dismissedRemoteSrc, setDismissedRemoteSrc] = useState<string | null>(null);
  const remoteCount = useMemo(() => countRemoteImages(renderedSource), [renderedSource]);
  const hasStyleBlock = useMemo(() => /<style[\s>]/i.test(source), [source]);
  const editorRef = useRef<HtmlCodeEditorHandle | null>(null);

  useEffect(() => {
    setDismissedRemoteSrc(null);
  }, [section.id]);

  const sourceRef = useRef(source);
  sourceRef.current = source;
  const savedRef = useRef(section.body_md);
  const dirtyRef = useRef(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previewTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => useActiveHtmlId.setState({ id: section.id }), [section.id]);
  // 섹션(탭)을 바꿔 들어오면 헤더를 펼쳐 둔다 — 접힌 채 못 돌아오던 문제(오너 2026-12-06).
  useEffect(() => useUiStore.getState().setEditorChromeCollapsed(false), [section.id]);
  // 도구줄 동작(인쇄·저장). 최신 값을 보도록 ref 로 건다 — 구독은 섹션 id 가 바뀔 때만 다시 한다.
  const actionRef = useRef<(a: HtmlSectionAction) => void>(() => undefined);
  useEffect(() => onHtmlSectionAction(section.id, (a) => actionRef.current(a)), [section.id]);
  // 어시스트 목차 → 보기 안의 N번째 제목으로(iframe 은 allow-same-origin 이라 문서에 닿는다).
  const bodyRef = useRef<HTMLDivElement>(null);
  // 본문 스크롤 칸 — 도크 숨김·헤더 접힘(글과 같은 훅: 맨 위로 올라가면 헤더가 다시 펼쳐진다). 훅 순서: 조기 반환 위.
  const [bodyEl, setBodyEl] = useState<HTMLDivElement | null>(null);
  const setBodyRef = useCallback((el: HTMLDivElement | null) => {
    bodyRef.current = el;
    setBodyEl(el);
  }, []);
  useCtrlWheelZoom(bodyEl, () => zoom, setZoom);
  useDockScrollHide(bodyEl); // 도크는 없지만 같은 훅이 헤더 접힘·펼침(맨 위로 올라오면 다시 펼침)을 맡는다
  useEffect(
    () =>
      onPageGoto(section.id, (i) => {
        const doc = bodyRef.current?.querySelector("iframe")?.contentDocument;
        doc?.querySelectorAll("h1,h2,h3")[i]?.scrollIntoView({ block: "start", behavior: "smooth" });
      }),
    [section.id],
  );

  useHeadingAnchor(section.id, useCallback(() => bodyRef.current?.querySelector("iframe")?.contentDocument ?? null, []));
  useEffect(() => {
    usePresetsStore.getState().setActiveEditorState(kind, source.trim().length === 0);
  }, [kind, source]);

  // 바깥에서 본문이 통째로 바뀐 경우(AI 교체·스냅샷 복원·동기화 뒤 reloadActive) — 저장 대기 편집이 없을 때만 따라간다.
  // 안 따라가면 다음 타이핑·flush 가 교체 전 본문으로 AI 결과를 덮는다. 편집 중(dirty)이면 건드리지 않는다(저장 CONFLICT 가 판정).
  useEffect(() => {
    if (dirtyRef.current || section.body_md === savedRef.current || section.body_md === sourceRef.current) return;
    savedRef.current = section.body_md;
    sourceRef.current = section.body_md;
    setSource(section.body_md);
    setRenderedSource(section.body_md);
  }, [section.body_md]);

  const saveNow = useCallback(
    async (text: string): Promise<void> => {
      const prevSaved = savedRef.current;
      savedRef.current = text;
      dirtyRef.current = false;
      const saved = useNotesStore.getState().updateSectionBody(section.id, text);
      patchSectionBodyCache(section.id, text);
      let rejected = false;
      try {
        await saved;
      } catch {
        rejected = true;
      }
      if (isSectionGated(section.id)) return;
      if (rejected || useNotesStore.getState().savedState === "failed") {
        if (savedRef.current === text) {
          savedRef.current = prevSaved;
          dirtyRef.current = true;
        }
        markSaveFailed(section.id);
      } else {
        clearSaveFailed(section.id);
      }
    },
    [section.id],
  );

  const flushSave = useCallback((): Promise<void> | undefined => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    return dirtyRef.current ? saveNow(sourceRef.current) : undefined;
  }, [saveNow]);

  useEffect(() => {
    const unregister = registerFlush(async () => {
      await flushSave();
    });
    return () => {
      unregister();
      if (previewTimer.current) clearTimeout(previewTimer.current);
      void flushSave();
    };
  }, [flushSave]);

  // 어시스트의 "코드 붙여넣기" — 신호가 실어 온 섹션 id 가 내 것일 때만 코드 모드로.
  useEffect(() => onHtmlCodeModeRequest(section.id, () => setMode("code")), [section.id]);

  const handleCodeChange = (next: string) => {
    setSource(next);
    sourceRef.current = next;
    if (readOnly) return;
    dirtyRef.current = next !== savedRef.current;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      saveTimer.current = null;
      if (dirtyRef.current) void saveNow(sourceRef.current);
    }, SAVE_DEBOUNCE_MS);

    if (previewTimer.current) clearTimeout(previewTimer.current);
    previewTimer.current = setTimeout(() => {
      previewTimer.current = null;
      setRenderedSource(sourceRef.current);
    }, PREVIEW_DEBOUNCE_MS);
  };

  const switchMode = (next: HtmlViewMode) => {
    if (next === "view" || next === "split") {
      if (previewTimer.current) {
        clearTimeout(previewTimer.current);
        previewTimer.current = null;
      }
      setRenderedSource(sourceRef.current);
    }
    setMode(next);
  };

  const toggleWordWrap = () => {
    setWordWrap((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(CODE_WRAP_KEY, next ? "1" : "0");
      } catch {
        // silent-ok: 저장소 접근이 제한된 환경에서는 현재 세션에만 적용한다
      }
      return next;
    });
  };

  const handleFormat = useCallback(async () => {
    const before = sourceRef.current;
    if (readOnly || !before.trim()) return;
    try {
      const formatted = await formatHtml(before);
      // 청크 로드·정리 중 사용자가 이어서 타이핑했으면 새 편집을 덮어쓰지 않는다.
      if (sourceRef.current !== before) return;
      if (formatted !== before) {
        handleCodeChange(formatted);
        setRenderedSource(formatted);
      }
      emitNotice(t("htmlTools.code_formatted"));
    } catch (e) {
      reportFallback("html", "format_failed", e instanceof Error ? e.message.slice(0, 60) : "error");
    }
  }, [readOnly, handleCodeChange]);

  const handleFallback = useCallback(() => {
    // 크기 상한 초과 등 렌더 불가 시 코드 보기로 안전하게 폴백(§5.1).
    setMode("code");
  }, []);

  const handleFetchRemote = useCallback(async () => {
    if (fetchingRemote) return;
    setFetchingRemote(true);
    try {
      await flushSave();
      // flushSave() 가 DB 의 sections.updated_at 과 sectionTokens 를 올리지만 activeNote.sections 는
      // 캐럿 튐 방지로 의도적으로 갱신하지 않는다(CLAUDE.md 함정 4). 최신 토큰을 보내야 편집 직후 거짓 CONFLICT 가 안 난다.
      const expectedUpdatedAt = getSectionToken(section.id) ?? section.updated_at;
      const res = await call<SectionFetchRemoteImagesOutput>("section_fetch_remote_images", {
        section_id: section.id,
        ...(expectedUpdatedAt ? { expected_updated_at: expectedUpdatedAt } : {}),
      });
      setSectionToken(section.id, res.section_updated_at);
      if (res.downloaded > 0) {
        savedRef.current = res.body_md;
        sourceRef.current = res.body_md;
        dirtyRef.current = false;
        setSource(res.body_md);
        setRenderedSource(res.body_md);
        patchSectionBodyCache(section.id, res.body_md);
        await useNotesStore.getState().reloadActive?.({ rewritten: [section.id] });
      }
      const miss = res.failed + res.blocked;
      if (res.downloaded > 0 && miss === 0) {
        emitNotice(t("htmlTools.remote_done", { n: res.downloaded }));
      } else if (res.downloaded > 0) {
        emitNotice(t("htmlTools.remote_partial", { ok: res.downloaded, fail: miss }));
      } else {
        emitNotice(t("htmlTools.remote_none"));
      }
    } catch {
      // silent-ok: call() 이 실패 토스트·진단 로그를 남겼다
    } finally {
      setFetchingRemote(false);
    }
  }, [fetchingRemote, flushSave, section.id, section.updated_at]);

  const hasBody = renderedSource.trim() !== "";
  const showPreviewTools = (mode === "view" || mode === "split") && hasBody;
  const showCodeTools = mode === "code" || mode === "split";
  const codeEditorFallback = (
    <textarea
      className="html-section__code"
      readOnly
      value={source}
      spellCheck={false}
      aria-label={t("editor.html_mode_code")}
    />
  );
  const codeEditorNode = (
    <ErrorBoundary fallbackTitle={t("editor.html_mode_code")}>
      <Suspense fallback={codeEditorFallback}>
        <HtmlCodeEditor
          ref={editorRef}
          value={source}
          readOnly={readOnly}
          wordWrap={wordWrap}
          placeholder={t("editor.html_code_placeholder")}
          onChange={handleCodeChange}
          onBlur={() => void flushSave()}
          onFormat={() => void handleFormat()}
        />
      </Suspense>
    </ErrorBoundary>
  );
  const previewNode =
    renderedSource.trim() === "" ? (
      readOnly ? (
        <div className="html-section__empty" data-testid="html-section-empty">
          <IconLayoutDashboard size={13} strokeWidth={2} />
          <p>{t("editor.html_empty_page")}</p>
        </div>
      ) : (
        <HtmlStartScreen sectionId={section.id} touch={touch} onPaste={() => switchMode("code")} />
      )
    ) : (
      <div style={zoom === 1 ? undefined : ({ zoom } as React.CSSProperties)}>
        <HtmlSandboxFrame
          html={renderedSource}
          kind={kind}
          attachments={attachments}
          noteId={noteId}
          onFallback={handleFallback}
          onZoomWheel={(dy) => setZoom(nextZoom(zoom, dy))}
        />
      </div>
    );
  // 북마크한 요소에만 data-bid 를 심는다(저장은 평소 편집과 같은 길). 심을 곳이 없으면 null → 호출자가 순번 앵커로 물러난다.
  const plantInSource = (index: number): string | null => {
    const r = plantBid(sourceRef.current, index);
    if (!r) return null;
    if (r.source !== sourceRef.current) handleCodeChange(r.source);
    return r.anchor;
  };
  actionRef.current = (a) => {
    if (a === "save") {
      const nid = noteId;
      if (!nid) return;
      const title = [activeNote?.note.title, section.name].filter(Boolean).join(" — ") || kindLabel;
      void saveHtmlDoc({ noteId: nid, fileBase: title.replace(/[\\/:*?"<>|]/g, "_"), html: standaloneHtml({ html: renderedSource, title, attachments, lang: useSettingsStore.getState().uiLang }) });
      return;
    }
    const w = bodyRef.current?.querySelector("iframe")?.contentWindow;
    if (a === "print" && w) {
      w.focus();
      w.print();
    }
  };
  return (
    <div
      className={touch ? "html-section html-section--touch" : "html-section"}
      data-testid="html-section"
      data-section-kind={kind}
    >
      {touch ? (
        // 폰: 얇은 줄 하나(HTML 원문 타이핑은 비현실적 — 코드 모드 없음, 2026-12-05). 편집은 AI·데스크톱.
        <div className="html-section__bar">
          <div className="html-section__seg" role="group" aria-label={kindLabel}>
            <button type="button" className="html-section__seg-btn" aria-pressed={mode === "view"} data-testid="html-mode-view" title={t("editor.html_mode_view")} aria-label={t("editor.html_mode_view")} onClick={() => switchMode("view")}>
              <IconEye size={14} />
            </button>
          </div>
        </div>
      ) : (
        <div className="html-toolbar" role="toolbar" aria-label={kindLabel} data-testid="html-toolbar">
          <div className="html-toolbar__group html-toolbar__group--left">
            <ModeToggle mode={mode} onMode={switchMode} />
            {mode === "view" && hasBody && (
              <PageTools sectionId={section.id} html={renderedSource} getWin={() => bodyRef.current?.querySelector("iframe")?.contentWindow ?? null} />
            )}
            {showCodeTools && (
              <>
                <ToolbarButton
                  testid="html-code-format"
                  title={t("htmlTools.code_format")}
                  disabled={readOnly || !source.trim()}
                  onClick={() => void handleFormat()}
                >
                  <IconWandSparkles size={14} />
                </ToolbarButton>
                {hasStyleBlock && (
                  <ToolbarButton
                    testid="html-code-fold-style"
                    title={t("htmlTools.code_fold_style")}
                    onClick={() => editorRef.current?.foldStyles()}
                  >
                    <IconChevronsDownUp size={14} />
                  </ToolbarButton>
                )}
                <ToolbarButton
                  active={wordWrap}
                  testid="html-code-wrap"
                  title={t("htmlTools.code_wrap")}
                  onClick={toggleWordWrap}
                >
                  <IconWrapText size={14} />
                </ToolbarButton>
                <ToolbarButton
                  testid="html-code-search"
                  title={t("htmlTools.code_search")}
                  onClick={() => editorRef.current?.openSearch()}
                >
                  <IconSearch size={14} />
                </ToolbarButton>
              </>
            )}
          </div>
          <div className="html-toolbar__group html-toolbar__group--right">
            {showPreviewTools && (
              <>
                <BookmarkTool onAdd={() => addFrameBookmark(section.id, bodyRef.current?.querySelector("iframe"), bodyRef.current, readOnly ? undefined : (i) => plantInSource(i))} />
                <ZoomTool zoom={zoom} onChange={setZoom} />
              </>
            )}
            <ImportTool sectionId={section.id} />
            <ExportTool onPrint={() => actionRef.current("print")} onSave={() => actionRef.current("save")} printDisabled={!showPreviewTools} />
            {!readOnly && <HtmlAiButton sectionId={section.id} />}
          </div>
        </div>
      )}

      {remoteCount > 0 && !readOnly && !touch && !!noteId && dismissedRemoteSrc !== renderedSource && (
        <div className="html-remote-banner" role="status" data-testid="html-remote-banner">
          <span className="html-remote-banner__text">{t("htmlTools.remote_notice", { n: remoteCount })}</span>
          <div className="html-remote-banner__actions">
            <button
              type="button"
              className="btn btn--sm btn-primary"
              data-testid="html-remote-fetch"
              disabled={fetchingRemote}
              onClick={() => void handleFetchRemote()}
            >
              {fetchingRemote ? t("htmlTools.remote_fetching") : t("htmlTools.remote_fetch")}
            </button>
            <button
              type="button"
              className="btn btn--sm"
              data-testid="html-remote-dismiss"
              aria-label={t("common.close")}
              disabled={fetchingRemote}
              onClick={() => setDismissedRemoteSrc(renderedSource)}
            >
              ×
            </button>
          </div>
        </div>
      )}

      <div className="html-section__body" ref={setBodyRef}>
        {mode === "view" ? (
          previewNode
        ) : mode === "split" ? (
          <div className="html-section__split" data-testid="html-split-view">
            <div className="html-section__split-code">{codeEditorNode}</div>
            <div className="html-section__split-preview">{previewNode}</div>
          </div>
        ) : (
          codeEditorNode
        )}
      </div>
    </div>
  );
}
