import { useState } from "react";
import { t } from "../../i18n/t";
import { Select } from "../../components/Select";
import { folderOptions, liveFolderId, useFolderMeta } from "../../lib/folderOptions";
import { readResumeFolder, writeResumeFolder } from "../../lib/resumeFolder";
import { useSettingsStore } from "../../stores/settings";
import { useResume } from "../hooks/useBriefingData";
import { NoteRow } from "./NoteRow";

const LABEL = {
  last_work: "briefing.resume_last_work",
  recent_change: "briefing.resume_recent_change",
  decision: "briefing.resume_decision",
  open_item: "briefing.resume_open_item",
} as const;


/**
 * 이어서 보기(PLAN-2026-12-14-brain-reuse W3) — 최근 작업 카드 위. 폴더를 고르면 근거가 있는 줄(마지막 작업/최근 변경 · 확정한 결정 · 남은 일)을
 * 최대 3개 보인다. 행 = 그 노트 열기(브리프 호스트 관문 useOpenNote). 섹션 이동 경로는 아직 없어 노트까지만 연다.
 * 폴더가 없거나 줄이 없으면 선택 줄만 남아 기존 최근 목록이 그대로 보인다.
 */
export function ResumeSection() {
  const ws = useSettingsStore((s) => s.activeWorkspaceId);
  const folders = useFolderMeta();
  const [pref, setPref] = useState(() => readResumeFolder(ws));
  const folderId = liveFolderId(folders, pref);
  const { rows } = useResume(folderId);
  if (!folders || folders.length === 0) return null;

  const choose = (id: string) => {
    setPref(id);
    writeResumeFolder(ws, id);
  };
  return (
    <div className="brf-resume" data-testid="brf-resume">
      <Select
        value={folderId}
        onChange={choose}
        options={[{ value: "", label: t("briefing.resume_pick") }, ...folderOptions(folders)]}
        ariaLabel={t("briefing.resume_folder")}
        testid="brf-resume-folder"
        style={{ width: "100%" }}
      />
      {rows.length > 0 && (
        <ul className="brf-overdue-list" aria-label={t("briefing.resume_title")}>
          {rows.map((r) => (
            <NoteRow
              key={r.kind}
              noteId={r.note_id}
              title={`${t(LABEL[r.kind])} · ${r.text ?? r.title}`}
              sub={r.text ? r.title : null}
              at={r.at}
              testId={`brf-resume-${r.kind}`}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
