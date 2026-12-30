import { t } from "../../i18n/t";

/** 구버전/알 수 없는 섹션 kind 폴백(PLAN-2026-12-04-html-section §5.4). 에러로 터뜨리지 않고 안내만 띄운다. */
export function UnknownSectionFallback({ kind }: { kind: string }) {
  return (
    <div
      data-testid="unknown-section-fallback"
      style={{
        padding: "var(--space-4)",
        color: "var(--muted)",
        fontSize: "var(--text-sm)",
      }}
    >
      {t("editor.section_unsupported_kind", { kind })}
    </div>
  );
}
