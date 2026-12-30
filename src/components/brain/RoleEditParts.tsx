/**
 * [수정] 모달 한 틀의 공용 칸(GRILL-2026-11-11 Q16′) — 사용자 역할(`RoleForm`)이 ②어디서·⑤결과를 그리는 부품(내장 줄의 옛 모달은 2026-11-12 삭제 — 줄 드롭다운·ActionDetailModal 로).
 * 폼 모달 계약(`FormGrid`/`FormRow`/`FormSpan`/`FormFooter`, docs/DESIGN.md "폼 모달")을 따른다 — 스타일은 formModal.css 한 곳.
 */
import { t } from "../../i18n/t";
import { openFolderRulesInMain } from "../../lib/brain";
import { folderDisplayName } from "../../lib/folderScope";
import type { Folder } from "../../lib/commands.gen";
import { SegmentedControl } from "../common/SegmentedControl";
import { FormRow, FormSpan } from "../settings/FormField";
import { linkBtn } from "../settings/shared";

export type Notify = "chat" | "report" | "silent";

/** ⑤ 결과 — 알림 유무(`result.notify`). `value` 가 비면(내장 줄이 아직 값을 안 줌) 아무것도 고르지 않은 채 보인다. */
export function NotifyRow({ value, onChange }: { value: Notify | ""; onChange: (v: Notify) => void }) {
  return (
    <FormRow label={t("roles.notify")}>
      <SegmentedControl
        compact
        fill
        value={value}
        onChange={(v) => onChange(v as Notify)}
        ariaLabel={t("roles.notify")}
        testId="role-notify"
        options={[
          { value: "chat", label: t("roles.notify_chat") },
          { value: "report", label: t("roles.notify_report") },
          { value: "silent", label: t("roles.notify_silent") },
        ]}
      />
    </FormRow>
  );
}

/** ② 어디서 아래 — 고른 폴더의 폴더 지침(`folders.rules`)을 읽기 전용으로, 고치기는 본 창의 폴더 정책으로(Q15″·Q17). */
export function FolderRules({ folders }: { folders: Folder[] }) {
  if (folders.length === 0) return null;
  return (
    <FormSpan data-testid="role-folder-rules">
      <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
        {folders.map((f) => (
          <div key={f.id} style={{ display: "flex", alignItems: "baseline", gap: "var(--space-3)", fontSize: "var(--text-sm)", minWidth: 0 }}>
            <span style={{ fontWeight: 600, flexShrink: 0, maxWidth: "35%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{folderDisplayName(f)}</span>
            <span style={{ flex: 1, minWidth: 0, color: "var(--muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={f.rules ?? undefined}>
              {f.rules?.trim() ? f.rules.trim().split("\n")[0] : t("roles.rules_none")}
            </span>
            <button type="button" style={{ ...linkBtn, flexShrink: 0 }} data-testid="role-rules-open" data-folder-id={f.id} onClick={() => void openFolderRulesInMain(f.id)}>
              {t("roles.rules_open")}
            </button>
          </div>
        ))}
      </div>
    </FormSpan>
  );
}
