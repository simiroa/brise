import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { t } from "../../i18n/t";
import { createNoteIn } from "../../lib/createNote";
import { IconCheckMark } from "../../components/icons";
import { Select } from "../../components/Select";
import { folderOptions, liveFolderId, useFolderMeta } from "../../lib/folderOptions";
import { useSettingsStore } from "../../stores/settings";
import { useNow } from "../hooks/useNow";
import { CardShell } from "./CardShell";
// 칩 줄이 노트 헤더 메타 칩 규칙(.tb-meta .tb-quiet-chip)을 그대로 쓴다 — 브리핑 창은 TitleBar 를 싣지 않아 직접 들인다.
import "../../styles/titleBar.css";

/** 기본 제목 — "11월 26일 14:32". 고스트(placeholder)와 저장값이 같은 함수라 보이는 그대로 저장된다. */
export function quickNoteDefaultTitle(d: Date, lang: string): string {
  return new Intl.DateTimeFormat(lang || "en", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
}

/**
 * 빠른 노트 — 노트를 열지 않고 바로 만든다(PLAN-2026-11-26 W3). 제목 / 내용 / [위치 칩 … 등록].
 * 저장은 펫과 같은 관문 `createNoteIn`(→ `pet_note_create`) — 위치만 더 넘긴다(마지막 선택을 기억, 노트북 키). 상태 칩은 오너
 * 실기(2026-11-26)로 뺐다 — 명령의 `status` 인자는 펫용으로 남아 있다. 제목을 비우면 고스트에 보이던 날짜·시각이 제목이 된다(D1b).
 */
export function QuickNoteCard({ onSaved, afterWrite }: {
  onSaved: () => void;
  /** 만든 뒤 이 창의 재조회 — 브리프가 창에 맞게 준다(createNoteIn). */
  afterWrite?: () => void;
}) {
  const uiLang = useSettingsStore((s) => s.uiLang);
  const folderPref = useSettingsStore((s) => s.quickNoteFolderId);
  const setFolderPref = useSettingsStore((s) => s.setQuickNoteFolderId);
  const now = useNow(60_000);
  const folders = useFolderMeta(); // 브리핑 창은 트리·분류 스토어를 싣지 않는다
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [saved, setSaved] = useState(false);
  const busy = useRef(false);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const savedTimer = useRef<number>(0);
  useEffect(() => () => window.clearTimeout(savedTimer.current), []);

  // 기억한 폴더가 지워졌으면 인박스로 보인다(서버도 인박스로 폴백한다).
  const folderId = liveFolderId(folders, folderPref);

  const submit = async () => {
    const text = body.trim();
    if (!text || busy.current) return;
    busy.current = true;
    try {
      await createNoteIn({ body: text, title: title.trim() || quickNoteDefaultTitle(new Date(), uiLang), folderId, afterWrite });
      setTitle("");
      setBody("");
      setSaved(true); // 짧은 확인 — CSS 가 서서히 나타났다 사라지고, 이 타이머가 DOM 에서 거둔다
      window.clearTimeout(savedTimer.current);
      savedTimer.current = window.setTimeout(() => setSaved(false), 1600);
      onSaved();
    } catch {
      // silent-ok: createNoteIn 안의 call() 이 토스트를 띄웠다 — 쓴 글은 그대로 둔다.
    } finally {
      busy.current = false;
      bodyRef.current?.focus();
    }
  };
  const composing = (e: KeyboardEvent) => e.nativeEvent.isComposing || e.keyCode === 229;
  const onTitleKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter" || composing(e)) return;
    e.preventDefault();
    bodyRef.current?.focus();
  };
  const onBodyKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== "Enter" || e.shiftKey || composing(e)) return;
    e.preventDefault();
    void submit();
  };

  // 위치·등록 = 노트 헤더 메타 칩과 같은 모양(tag-btn tb-quiet-chip, 줄은 .tb-meta 규칙 — titleBar.css). Select 는 트리거 클래스·스타일만 갈아 끼운다.
  const chip = { width: "auto", minWidth: 0, maxWidth: "100%", height: "var(--tb-chip-h)", padding: "var(--tb-chip-pt) var(--space-4) 0", fontFamily: "var(--font-body)", fontSize: "var(--text-xs)", fontWeight: 400 } as const;

  return (
    <CardShell testId="brf-quick-note-card" className="brf-quick-card" title={t("briefing.quick_note_title")}>
      <input
        className="field brf-quick-title"
        data-testid="brf-quick-title"
        value={title}
        // 고스트 = "자동 제목: 11월 26일 18:31" — 비워 두면 이 제목이 붙는다는 걸 말로 밝힌다(날짜만 있으면 입력값처럼 보였다).
        placeholder={t("briefing.quick_note_auto_title", { title: quickNoteDefaultTitle(now, uiLang) })}
        aria-label={t("briefing.quick_note_title_label")}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={onTitleKey}
      />
      <textarea
        ref={bodyRef}
        className="field brf-quick-note"
        data-testid="brf-quick-note"
        rows={4}
        value={body}
        placeholder={t("briefing.quick_note_body_placeholder")}
        aria-label={t("briefing.quick_note_body_placeholder")}
        title={t("briefing.quick_note_hint")}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={onBodyKey}
      />
      <div className="tb-meta brf-quick-chips">
        <Select
          className="tag-btn tb-quiet-chip"
          style={chip}
          value={folderId}
          onChange={(v) => void setFolderPref(v)}
          options={folderOptions(folders, { inbox: t("briefing.draft_folder_default") })}
          ariaLabel={t("briefing.quick_note_folder")}
          testid="brf-quick-folder"
        />
        <span className="brf-quick-saved-slot" aria-live="polite">
          {saved && (
            <span className="brf-quick-saved">
              <IconCheckMark size={12} aria-hidden />
              {t("briefing.quick_note_saved")}
            </span>
          )}
        </span>
        <button
          type="button"
          className="tag-btn tb-quiet-chip brf-quick-submit"
          style={chip}
          data-testid="brf-quick-submit"
          title={t("briefing.quick_note_hint")}
          disabled={!body.trim()}
          onClick={() => void submit()}
        >
          {t("briefing.quick_note_submit")}
        </button>
      </div>
    </CardShell>
  );
}
