import { useEffect, useState, type MouseEvent } from "react";
import { callSilent } from "../../../lib/invoke";
import { t } from "../../../i18n/t";
import type { PetSessionHit, PetSessionSummary } from "../../../lib/commands.gen";
import { IconBookmark, IconCheckMark, IconHistory, IconPlus, IconSettings, IconTrash, IconWrench } from "../../icons";
import { ContextMenuShell } from "../../common/ContextMenuShell";
import { ModalShell } from "../../ModalShell";
import { FeatureIntroHelpButton } from "../../common/FeatureIntro";
import { formatDateTime } from "../../../lib/dateUtils";
import { useSettingsStore } from "../../../stores/settings";

// 새 세션은 상단 막대의 자기 버튼으로 나갔다(오너 2026-10-16 side-chat) — 도구 메뉴엔 나머지만.
export const CHAT_TOOLS = [
  { id: "save_session", label: "search.chat_tool_save_session" },
  { id: "copy_session", label: "search.chat_tool_copy_session" },
  { id: "regen_last", label: "search.chat_tool_regen_last" },
  { id: "extract_memory", label: "search.chat_tool_extract_memory" },
  { id: "refresh_suggestions", label: "search.chat_tool_refresh_suggestions" },
] as const;

export type ChatToolId = (typeof CHAT_TOOLS)[number]["id"];

/** 세션 기록 드롭다운에 바로 보이는 개수 — 나머지는 "더보기" 모달. */
const RECENT_SESSIONS = 3;

function sessionPreviewOrDate(session: PetSessionSummary): string {
  const preview = session.preview.trim();
  if (preview) return preview;
  const raw = session.closed_at || session.created_at;
  return formatDateTime(raw, useSettingsStore.getState().uiLang) || raw;
}

export interface ChatToolMenuProps {
  sessions: PetSessionSummary[];
  pending: boolean;
  newSessionDisabled: boolean;
  onRunTool: (toolId: ChatToolId) => void;
  onNewSession: () => void;
  /** 세션 기록을 열 때 목록을 새로 읽는다. */
  onLoadSessions: () => void;
  onOpenSession: (session: PetSessionSummary) => void;
  /** 세션을 지운다(복구 없음 — 이 메뉴가 확인 한 번을 받는다). 지워졌으면 true. */
  onDeleteSession: (session: PetSessionSummary) => Promise<boolean>;
  /** 없으면 설정 바로가기 버튼을 숨긴다(브라우저/폰 — OS 설정 창이 없다). */
  onOpenSettings?: () => void;
  /** 없으면 "AI 가 기억하는 것"(노트북 맥락, 장기 유지 L4) 버튼을 숨긴다(브라우저 — 맥락 쓰기는 데스크톱만). */
  onOpenContext?: () => void;
  /** 의도(마우스 올림 등)에 지연 모달을 미리 받는 핸들러 — preloadIntentProps. */
  contextIntent?: Record<string, unknown>;
  /** 있으면 기능 안내(?) 버튼 — 첫 진입 안내를 다시 연다(FeatureIntro). */
  onHelp?: () => void;
  /** 이 막대의 메뉴가 열릴 때 — 호스트가 다른 팝오버(프리셋)를 닫는다. */
  onMenuOpen?: () => void;
  isToolDisabled: (toolId: ChatToolId) => boolean;
}

type Anchor = { x: number; y: number };

function anchorBelow(e: MouseEvent<HTMLElement>): Anchor {
  const r = e.currentTarget.getBoundingClientRect();
  return { x: r.left, y: r.bottom + 4 };
}

export function ChatToolMenu({
  sessions,
  pending,
  newSessionDisabled,
  onRunTool,
  onNewSession,
  onLoadSessions,
  onOpenSession,
  onDeleteSession,
  onOpenSettings,
  onOpenContext,
  contextIntent,
  onHelp,
  onMenuOpen,
  isToolDisabled,
}: ChatToolMenuProps) {
  // 메뉴는 ContextMenuShell(포털 + 화면 경계 뒤집기)로 띄운다 — 예전엔 사이드바 안 absolute 라
  // 본문 영역 아래로 깔려 오른쪽이 잘렸다(오너 2026-10-16).
  const [toolsAt, setToolsAt] = useState<Anchor | null>(null);
  const [historyAt, setHistoryAt] = useState<Anchor | null>(null);
  const [allOpen, setAllOpen] = useState(false);
  // 대화 기록 검색 — 대화 기록 화면 안에서만(사이드바 검색과 섞지 않는다). 2자부터, 입력이 멈추면 한 번.
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<PetSessionHit[] | null>(null);
  useEffect(() => {
    const q = query.trim();
    if ([...q].length < 2) {
      setHits(null);
      return;
    }
    let alive = true;
    const timer = setTimeout(() => {
      void callSilent<{ hits: PetSessionHit[] }>("pet_session_search", { query: q })
        .then((r) => alive && setHits(r?.hits ?? []))
        .catch(() => {
          // silent-ok: callSilent 가 진단을 남겼다 — 검색이 안 되면 결과 없음으로 보인다.
          if (alive) setHits([]);
        });
    }, 250);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [query]);
  const searching = hits !== null;
  const searchBox = (
    <input
      type="search"
      className="field pet-chat__session-search"
      data-testid="chat-history-search"
      value={query}
      placeholder={t("search.chat_session_search_ph")}
      aria-label={t("search.chat_session_search_ph")}
      autoFocus
      onChange={(e) => setQuery(e.target.value)}
      onKeyDown={(e) => e.stopPropagation()}
    />
  );
  /** 검색 결과 = 일치한 세션 행 + 일치한 줄 스니펫. 세션 목록에 없는 id(그새 지워진 세션)는 건너뛴다. */
  const resultRows = () => {
    const rows = (hits ?? []).flatMap((h) => {
      const session = sessions.find((s) => s.id === h.session_id);
      return session ? [{ session, hit: h }] : [];
    });
    if (!rows.length) return <div className="pet-chat__menu-empty" data-testid="chat-history-search-empty">{t("search.chat_session_search_empty")}</div>;
    return rows.map(({ session, hit }) => sessionRow(session, hit));
  };

  const pick = (session: PetSessionSummary) => {
    setHistoryAt(null);
    setAllOpen(false);
    setQuery("");
    onOpenSession(session);
  };

  // 삭제는 두 단계 — 첫 누름은 확인 상태(체크 아이콘·툴팁), 같은 행에서 한 번 더 누르면(또는 Delete 를 한 번 더) 지운다.
  const [armed, setArmed] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const removeSession = async (session: PetSessionSummary) => {
    if (deleting) return;
    if (armed !== session.id) {
      setArmed(session.id);
      return;
    }
    setDeleting(session.id);
    try {
      await onDeleteSession(session);
    } finally {
      setDeleting(null);
      setArmed(null);
    }
  };

  const sessionRow = (session: PetSessionSummary, hit?: PetSessionHit) => {
    const isArmed = armed === session.id;
    // 진행 중인 답이 있는 동안엔 지금 대화를 지울 수 없다(답이 지운 세션에 저장되는 걸 막는다).
    const lockedByTurn = pending && session.live;
    return (
      <div
        key={session.id}
        className="pet-chat__session-row"
        data-armed={isArmed || undefined}
        onMouseLeave={() => armed === session.id && setArmed(null)}
        onBlur={(e) => {
          if (armed === session.id && !e.currentTarget.contains(e.relatedTarget as Node | null)) setArmed(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "Delete" && !lockedByTurn && e.target === e.currentTarget.querySelector("button")) {
            e.preventDefault();
            e.stopPropagation();
            void removeSession(session);
          } else if (e.key === "Escape" && armed === session.id) {
            e.stopPropagation();
            setArmed(null);
          }
        }}
      >
        <button
          type="button"
          className="menu-row menu-item pet-chat__menu-item"
          data-testid={`chat-session-${session.id}`}
          disabled={pending && !session.live}
          onClick={() => pick(session)}
          style={{ display: "flex", flexDirection: "column", alignItems: "stretch" }}
        >
          <span className="pet-chat__menu-session-head">
            <span className="pet-chat__menu-session-title">{session.title}</span>
            {session.live ? (
              <span className="pet-chat__menu-session-live">{t("search.chat_session_live")}</span>
            ) : null}
          </span>
          {hit ? (
            hit.snippets.map((snip, i) => (
              <span key={i} className="pet-chat__menu-session-preview" data-testid="chat-session-snippet">
                {snip}
              </span>
            ))
          ) : (
            <span className="pet-chat__menu-session-preview">{sessionPreviewOrDate(session)}</span>
          )}
        </button>
        <button
          type="button"
          className="pet-chat__icon-btn pet-chat__session-del"
          data-testid={`chat-del-session-${session.id}`}
          aria-label={t(isArmed ? "search.chat_session_delete_confirm" : "search.chat_session_delete")}
          title={t(isArmed ? "search.chat_session_delete_confirm" : "search.chat_session_delete")}
          disabled={lockedByTurn || deleting === session.id}
          onClick={() => void removeSession(session)}
        >
          {isArmed ? <IconCheckMark size={13} strokeWidth={2} /> : <IconTrash size={13} strokeWidth={2} />}
        </button>
      </div>
    );
  };

  const empty = <div className="pet-chat__menu-empty">{t("search.chat_session_empty")}</div>;

  return (
    <div className="pet-chat__session-bar">
      <div className="pet-chat__session-actions">
        <button
          type="button"
          className="icon-btn icon-btn--sm icon-btn--glow"
          data-testid="chat-tools-btn"
          aria-label={t("search.chat_tools")}
          title={t("search.chat_tools")}
          aria-expanded={!!toolsAt}
          onClick={(e) => {
            onMenuOpen?.();
            setToolsAt(toolsAt ? null : anchorBelow(e));
          }}
        >
          <IconWrench size={14} strokeWidth={2} />
        </button>
        <button
          type="button"
          className="icon-btn icon-btn--sm icon-btn--glow"
          data-testid="chat-new-session"
          aria-label={t("search.chat_new_session")}
          title={t("search.chat_new_session")}
          disabled={newSessionDisabled}
          onClick={onNewSession}
        >
          <IconPlus size={14} strokeWidth={2} />
        </button>
        <button
          type="button"
          className="icon-btn icon-btn--sm icon-btn--glow"
          data-testid="chat-history-btn"
          aria-label={t("search.chat_session_history")}
          title={t("search.chat_session_history")}
          aria-expanded={!!historyAt}
          onClick={(e) => {
            onMenuOpen?.();
            if (historyAt) {
              setHistoryAt(null);
              return;
            }
            onLoadSessions();
            setHistoryAt(anchorBelow(e));
          }}
        >
          <IconHistory size={14} strokeWidth={2} />
        </button>
        {onOpenContext ? (
          <button
            type="button"
            className="icon-btn icon-btn--sm icon-btn--glow"
            data-testid="chat-context-btn"
            aria-label={t("settings.context_title")}
            title={t("settings.context_title")}
            {...contextIntent}
            onClick={onOpenContext}
          >
            <IconBookmark size={14} strokeWidth={2} />
          </button>
        ) : null}
        {onOpenSettings ? (
          <button
            type="button"
            className="icon-btn icon-btn--sm icon-btn--glow"
            data-testid="chat-settings-btn"
            aria-label={t("search.chat_open_settings")}
            title={t("search.chat_open_settings")}
            onClick={onOpenSettings}
          >
            <IconSettings size={14} strokeWidth={2} />
          </button>
        ) : null}
        {onHelp ? <FeatureIntroHelpButton onClick={onHelp} className="icon-btn icon-btn--sm icon-btn--glow" /> : null}
      </div>
      <ContextMenuShell
        anchor={toolsAt}
        onClose={() => setToolsAt(null)}
        testId="chat-tools-list"
        minWidth={188}
        ariaLabel={t("search.chat_tools")}
      >
        {CHAT_TOOLS.map((tool) => (
          <button
            key={tool.id}
            type="button"
            className="menu-row menu-item pet-chat__menu-item"
            data-testid={`chat-tool-${tool.id}`}
            disabled={isToolDisabled(tool.id)}
            onClick={() => {
              setToolsAt(null);
              onRunTool(tool.id);
            }}
          >
            {t(tool.label)}
          </button>
        ))}
      </ContextMenuShell>

      <ContextMenuShell
        anchor={historyAt}
        onClose={() => {
          setHistoryAt(null);
          setQuery("");
        }}
        testId="chat-history-list"
        minWidth={220}
        ariaLabel={t("search.chat_session_history")}
        style={{ maxWidth: 300 }}
      >
        {sessions.length ? searchBox : null}
        {searching ? resultRows() : sessions.length ? sessions.slice(0, RECENT_SESSIONS).map((s) => sessionRow(s)) : empty}
        {!searching && sessions.length > RECENT_SESSIONS ? (
          <>
            <div className="pet-chat__menu-divider menu-sep" role="separator" />
            <button
              type="button"
              className="menu-row menu-item pet-chat__menu-item"
              data-testid="chat-history-more"
              onClick={() => {
                setHistoryAt(null);
                setAllOpen(true);
              }}
            >
              {t("search.chat_session_more")}
            </button>
          </>
        ) : null}
      </ContextMenuShell>

      {allOpen ? (
        <ModalShell
          title={t("search.chat_session_all_title")}
          onClose={() => {
            setAllOpen(false);
            setQuery("");
          }}
          width={440}
        >
          <div data-testid="chat-history-all" style={{ display: "flex", flexDirection: "column" }}>
            {sessions.length ? searchBox : null}
            {searching ? resultRows() : sessions.length ? sessions.map((s) => sessionRow(s)) : empty}
          </div>
        </ModalShell>
      ) : null}
    </div>
  );
}
