/**
 * 브레인 화면의 역할 목록(PLAN-2026-11-10-brain-roles W4) — 사용자 역할(옮기기·메타·질문 답변)을 순위순으로. 끌어서 순위, 켜기, [지금 실행], 고치기, 지우기.
 * 같은 범위 폴더의 역할은 이 순서대로 정돈 분류 후보에 실린다(GRILL Q7 — 좁은 규칙 위, 넓은 규칙 아래). 폼은 `RoleForm`.
 */
import { useState, type DragEvent } from "react";
import { t } from "../../i18n/t";
import { call, emitNotice } from "../../lib/invoke";
import type { Folder } from "../../lib/commands.gen";
import { Pill } from "../common/Pill";
import { SettingsCard } from "../settings/SettingsCard";
import { Toggle } from "../settings/Toggle";
import { IconFolder } from "../icons";
import { useAiPresetsStore } from "../../stores/aiPresets";
import { RoleForm } from "./RoleForm";
import { useRoles } from "./useRoles";

export function RolesCard({ workspaceId, folders, reloadFolders, aiEnabled }: { workspaceId: string; folders: Folder[]; reloadFolders: () => Promise<void>; aiEnabled: boolean }) {
  const { roles, paused, reload, setEnabled, reorder, remove, runNow } = useRoles(workspaceId);
  // 폼: null = 닫힘, "new" = 새 역할, 그 밖 = 고칠 역할 id.
  const [editing, setEditing] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const presets = useAiPresetsStore((s) => s.list);

  const onDrop = (e: DragEvent, targetId: string) => {
    e.preventDefault();
    if (!dragId || dragId === targetId) return setDragId(null);
    const ids = roles.map((r) => r.id).filter((id) => id !== dragId);
    ids.splice(ids.indexOf(targetId), 0, dragId);
    setDragId(null);
    void reorder(ids);
  };
  const scopeName = (scope: unknown) => {
    const ids = ((scope as { folders?: string[] })?.folders ?? []) as string[];
    return ids.map((id) => folders.find((f) => f.id === id)?.name ?? "?").join(", ");
  };
  // 질문 답변 역할의 줄 설명 — 참조한 프리셋 이름(지워졌으면 그렇게 말한다).
  const presetName = (config: unknown) => {
    const id = (config as { preset_id?: string })?.preset_id;
    return presets.find((p) => p.id === id)?.name ?? t("roles.answer_preset_missing");
  };
  const [enabling, setEnabling] = useState(false);
  /** [기본 세트 넣기] — 브레인 켜기와 같은 관문(`brain_enable`). 성공한 뒤 폴더·상태·역할을 다시 읽는다(낙관적 갱신 없음). */
  const addDefaultSet = async () => {
    setEnabling(true);
    try {
      await call("brain_enable", { workspace_id: workspaceId });
      await reloadFolders();
      await reload();
    } catch {
      // silent-ok: call() 이 토스트와 진단 로그를 남겼다 — 멈춤 안내는 그대로.
    } finally {
      setEnabling(false);
    }
  };
  const done = () => {
    setEditing(null);
    emitNotice(t("roles.saved"));
    void reload();
  };

  return (
    <SettingsCard
      title={t("roles.title")}
      hint={t("roles.hint")}
      icon={<IconFolder size={14} strokeWidth={2} />}
      testId="brain-roles-card"
      actions={
        editing === null ? (
          <button type="button" className="btn btn--sm" data-testid="role-add" onClick={() => setEditing("new")}>
            {t("roles.add")}
          </button>
        ) : undefined
      }
    >
      {paused && (
        // 정돈이 없거나 꺼져 역할이 멈춤 — 빈 채로 시작한 노트북은 위 카드에 스위치가 없으므로 여기서 기본 세트(정돈·보고서 + 폴더)를 넣는다.
        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", margin: "0 0 var(--space-3)" }}>
          <p data-testid="roles-paused" style={{ margin: 0, flex: 1, fontSize: "var(--text-sm)", color: "var(--muted)" }}>
            {t("roles.paused")}
          </p>
          <button type="button" className="btn btn--sm" data-testid="roles-add-default-set" disabled={enabling} onClick={() => void addDefaultSet()}>
            {t("brain.add_default_set")}
          </button>
        </div>
      )}
      {roles.length === 0 && editing === null && <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--muted)" }}>{t("roles.empty")}</p>}
      {roles.length > 0 && (
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
          {roles.map((r) => (
            <li
              key={r.id}
              data-testid="role-row"
              data-role-id={r.id}
              draggable
              title={t("roles.drag")}
              onDragStart={() => setDragId(r.id)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => onDrop(e, r.id)}
              onDragEnd={() => setDragId(null)}
              style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", cursor: "grab", opacity: dragId === r.id ? 0.5 : 1 }}
            >
              <span aria-hidden style={{ color: "var(--muted)" }}>⋮⋮</span>
              <span style={{ fontSize: "var(--text-md)", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.name}</span>
              <Pill tone="muted">{t(r.kind === "move" ? "roles.kind_move" : r.kind === "answer" ? "roles.kind_answer" : "roles.kind_meta")}</Pill>
              <span style={{ fontSize: "var(--text-sm)", color: "var(--muted)", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {r.kind === "answer" ? presetName(r.config) : scopeName(r.scope)}
                {r.rides_tidy ? ` · ${t("roles.rides_tidy")}` : ""}
                {r.trial_left > 0 ? ` · ${t("roles.trial_left", { n: r.trial_left })}` : ""}
              </span>
              <span style={{ flex: 1 }} />
              <button
                type="button"
                className="btn btn--sm"
                data-testid="role-run-now"
                disabled={!aiEnabled || !r.enabled || (paused && r.kind !== "answer")}
                onClick={() => void runNow(r.id).then((ok) => ok && emitNotice(t("roles.run_now_started")))}
              >
                {t("roles.run_now")}
              </button>
              <button type="button" className="btn btn--sm" data-testid="role-edit" onClick={() => setEditing(r.id)}>
                {t("roles.edit")}
              </button>
              <button type="button" className="btn btn--sm" data-testid="role-delete" onClick={() => void remove(r.id)}>
                {t("roles.delete")}
              </button>
              <Toggle checked={r.enabled} onChange={(v) => void setEnabled(r.id, v)} aria-label={t("roles.enabled")} data-testid="role-enabled" />
            </li>
          ))}
        </ul>
      )}
      {editing !== null && (
        <RoleForm
          key={editing}
          workspaceId={workspaceId}
          folders={folders}
          roles={roles}
          initial={roles.find((r) => r.id === editing)}
          onSaved={done}
          onCancel={() => setEditing(null)}
          reloadFolders={reloadFolders}
        />
      )}
    </SettingsCard>
  );
}
