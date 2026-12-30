import type { ReactNode } from "react";
import { t } from "../../i18n/t";
import { IconCopy } from "../icons";
import { IconAction } from "./IconAction";
import { SettingsRow } from "./SettingsRow";

/** 읽는 값 + 복사 아이콘 한 줄 — 긴 값은 줄임표(전체는 title), 선택·복사 가능. */
export function CopyRow({ label, value, testId, copyTestId, onCopy, extra }: {
  label: string;
  value: string;
  testId: string;
  copyTestId?: string;
  onCopy: () => void;
  extra?: ReactNode;
}) {
  return (
    <SettingsRow
      label={label}
      control={
        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", minWidth: 0 }}>
          <span
            data-testid={testId}
            title={value}
            style={{ fontFamily: "monospace", fontSize: "var(--text-xs)", color: "var(--muted)", maxWidth: 260, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", userSelect: "text" }}
          >
            {value}
          </span>
          <IconAction
            icon={<IconCopy size={14} />}
            label={t("iconActions.copy_value", { label })}
            size="sm"
            data-testid={copyTestId ?? `${testId}-copy`}
            onClick={onCopy}
          />
          {extra}
        </div>
      }
    />
  );
}
