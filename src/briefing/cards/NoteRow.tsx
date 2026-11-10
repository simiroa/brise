import type { ReactNode } from "react";
import { displayTitleOf } from "../../lib/noteTitle";
import { formatRelativeTime } from "../../lib/dateUtils";
import { useSettingsStore } from "../../stores/settings";
import { useNow } from "../hooks/useBriefingData";
import { useOpenNote } from "../openNote";

/**
 * 브리프 카드의 "노트 한 줄" 행 한 벌(감사 2026-11-09 D10) — [시각] 제목 [부가 · 상대 시각] (+ 끝 단추). 최근 노트·수집 검토·지난 알림·다가오는 일정·알림·일정 카드가
 * 같은 마크업·CSS(.brf-overdue-*)를 각자 복사해 쓰던 것을 한 곳으로. 제목 폴백·상대 시각 서식은 여기서만 부른다.
 * 행 = 노트 열기(`onOpen` 없으면 호스트 관문 useOpenNote). `noteId` 가 없으면 눌리지 않는 행(예: 노트 없는 반복 일정).
 */
export function NoteRow({
  noteId,
  title,
  time,
  sub,
  at,
  overdue,
  testId,
  timeTestId,
  atTestId,
  onOpen,
  trailing,
}: {
  noteId?: string | null;
  title: string | null | undefined;
  /** 앞쪽 시각 문구("14:30") — 이미 서식이 된 문자열. */
  time?: string;
  /** 제목 뒤 부가 문구(폴더·출처 이름). */
  sub?: string | null;
  /** 상대 시각의 기준(ms·ISO 문자열). 없으면 안 그린다. */
  at?: number | string | null;
  /** 지난 알림 — 시각을 강조색으로. */
  overdue?: boolean;
  testId?: string;
  timeTestId?: string;
  atTestId?: string;
  onOpen?: (noteId: string) => void;
  /** 행 끝 단추(예: ✓ 끄기) — 해석된 제목을 받아 aria-label 에 쓴다. */
  trailing?: (title: string) => ReactNode;
}) {
  const hostOpen = useOpenNote();
  const open = onOpen ?? hostOpen;
  const lang = useSettingsStore((s) => s.uiLang) || "en";
  const now = useNow(60_000);
  const shown = displayTitleOf(title);
  const main = (
    <>
      {time && (
        <span className="brf-overdue-time" data-testid={timeTestId}>
          {time}
        </span>
      )}
      <span className="brf-overdue-title">{shown}</span>
      {sub && <span className="brf-recent-folder">{sub}</span>}
      {at != null && (
        <span className="brf-recent-when" data-testid={atTestId}>
          {formatRelativeTime(at, lang, now)}
        </span>
      )}
    </>
  );
  return (
    <li className={`brf-overdue-row${overdue ? " is-overdue" : ""}`} data-testid={testId}>
      {noteId ? (
        <button type="button" className="brf-overdue-main" onClick={() => void open(noteId)}>
          {main}
        </button>
      ) : (
        <div className="brf-overdue-main">{main}</div>
      )}
      {trailing?.(shown)}
    </li>
  );
}
