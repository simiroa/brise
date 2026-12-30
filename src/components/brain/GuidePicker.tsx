/**
 * 카드의 지침 문서(2026-11-18 오너: 행동마다가 아니라 "위키 가꾸기" 같은 카드에 하나 또는 여럿) — 칩 = 본 창에서 열기 · × 빼기, [+ 지침 문서] = 고르기 메뉴.
 * 후보 = 지침 폴더(성격 guide)의 노트 먼저, 찾기로 다른 노트. 저장은 그룹 규칙 `guide_notes`(엔진은 `nl_actions::load_guide_body` 한 곳에서 읽는다).
 */
import { useEffect, useRef, useState } from "react";
import { t } from "../../i18n/t";
import { callSilent } from "../../lib/invoke";
import { requestOpenNoteInMain } from "../../lib/openNoteInMain";
import type { Folder, FolderListOutput, NoteSummary } from "../../lib/commands.gen";
import { IconScroll } from "../icons";

/** 그룹 규칙 `GUIDE_NOTES_MAX` 와 같은 값. */
export const GUIDE_MAX = 5;

// ponytail: 펼친 카드마다 folder_list 한 번(경량 요약) — 노트가 수만이면 제목 검색 커맨드로 바꾼다.
function useNotes(workspaceId: string, want: boolean) {
  const [notes, setNotes] = useState<NoteSummary[] | null>(null);
  useEffect(() => {
    if (!want || notes) return;
    callSilent<FolderListOutput>("folder_list", { workspace_id: workspaceId })
      .then((r) => setNotes(Object.values(r.notes_by_folder).flat()))
      .catch(() => setNotes([])); // silent-ok: callSilent 가 진단 로그를 남겼다 — 후보 없이 보인다
  }, [workspaceId, want, notes]);
  return notes;
}

export function GuidePicker({ value, folders, workspaceId, onChange }: { value: string[]; folders: Folder[]; workspaceId: string; onChange: (ids: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const notes = useNotes(workspaceId, open || value.length > 0);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  const guideFolders = new Set(folders.filter((f) => f.auto_role === "guide").map((f) => f.id));
  const titleOf = (id: string) => notes?.find((n) => n.id === id)?.title || (notes ? t("roles.fr_guide_missing") : t("roles.fr_guide"));
  // 위키 노트는 AI 가 쓰고 고치는 글이라 지침 후보에서 뺀다(레드팀 J6).
  // ponytail: 수집·AI 가 쓴 노트는 요약(NoteSummary)에 표식이 없어 여기선 못 거른다 — 서버가 `guide_untrusted` 로 거절한다. 자주 부딪히면 요약에 칸을 더한다.
  const wikiFolders = new Set(folders.filter((f) => f.auto_role === "wiki").map((f) => f.id));
  const needle = q.trim().toLowerCase();
  const guides = (notes ?? []).filter((n) => guideFolders.has(n.folder_id) && (!needle || n.title.toLowerCase().includes(needle)));
  const others = needle ? (notes ?? []).filter((n) => !guideFolders.has(n.folder_id) && !wikiFolders.has(n.folder_id) && n.title.toLowerCase().includes(needle)).slice(0, 20) : [];
  const toggle = (id: string) => {
    setQ("");
    if (value.includes(id)) onChange(value.filter((v) => v !== id));
    else if (value.length < GUIDE_MAX) onChange([...value, id]);
    setOpen(false);
  };
  const item = (n: NoteSummary) => (
    <button key={n.id} type="button" className={`fc__mi${value.includes(n.id) ? " fc__mi--on" : ""}`} data-testid="guide-item" onClick={() => toggle(n.id)}>
      <IconScroll size={12} aria-hidden />
      {n.title || t("roles.fr_guide_untitled")}
    </button>
  );
  return (
    <div className="fc__row" data-testid="frame-row-guides" ref={root}>
      <span className="fc__role">{t("roles.fr_guides")}</span>
      <div className="fc__line fc__guiderow">
        {value.map((id) => (
          <span key={id} className="fc__guide" data-testid="frame-guide">
            <button type="button" className="fc__guide-open" title={t("roles.fr_guide_open")} onClick={() => void requestOpenNoteInMain(id)}>
              <IconScroll size={12} aria-hidden />
              {titleOf(id)}
            </button>
            <button type="button" className="fc__guide-x" data-testid="frame-guide-remove" aria-label={t("roles.fr_guide_clear")} title={t("roles.fr_guide_clear")} onClick={() => onChange(value.filter((v) => v !== id))}>
              ×
            </button>
          </span>
        ))}
        {value.length < GUIDE_MAX && (
          <button type="button" className="fc__ibtn" data-testid="frame-guide-pick" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            {t("roles.fr_guide_pick")}
          </button>
        )}
        {open && (
          <div className="overlay fc__menu" data-testid="guide-menu">
            <input className="field" autoFocus value={q} placeholder={t("roles.fr_guide_search")} aria-label={t("roles.fr_guide_search")} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setOpen(false)} />
            <div className="fc__mg">{t("roles.fr_guide_group")}</div>
            {notes === null ? <div className="fc__mq">…</div> : guides.length ? guides.map(item) : <div className="fc__mq">{t("roles.fr_guide_empty")}</div>}
            {others.length > 0 && <div className="fc__mg">{t("roles.fr_guide_others")}</div>}
            {others.map(item)}
          </div>
        )}
      </div>
    </div>
  );
}
