import type { AskAiTarget } from "../AskAiModal";
import { t } from "../../i18n/t";
import { STARTER_IDS, starterBody } from "../diagram/starters";
import { IconGraph, IconSparkles } from "../icons";
import { AssistRow } from "../presets/AssistRow";
import { RowIconBtn } from "../presets/PresetRow";
import { getAssistPresets, runAssistPreset, assistTestId } from "./rows";
import { tileIcon } from "../ai/askAiPresets";
import { useAiPresetsStore } from "../../stores/aiPresets";
import type { AiActionPreset } from "../../stores/aiPrompts";
import { AiActionsGroupHeader } from "./AssistPanel";
import type { usePresetEntries } from "./usePresetEntries";

type Entries = ReturnType<typeof usePresetEntries>;

/**
 * 관계도 어시스트 (PLAN-2026-10-30 W4).
 *   start(blank): 시작 템플릿 3행(mind·concept·pipeline) — 클릭 = 새 섹션, 호버 = 고스트,
 *                 우측 반짝이 = AI 로 채우기(AI 켜짐+도달일 때만 존재).
 *   work(!blank): AI 행들만. 배치 바꾸기(베타)는 폐기됐다(배치는 관계도 안 보기 전환이 맡는다).
 */
export function DiagramAssist({
  blank,
  entries,
  glowOf,
  setAskAiTarget,
  presets,
  autorun,
  onToggleAutorun,
}: {
  blank: boolean;
  entries: Entries;
  glowOf: Record<string, import("../../stores/ai").AiGlowPhase | false>;
  setAskAiTarget: (target: AskAiTarget) => void;
  presets?: AiActionPreset[];
  autorun?: boolean;
  onToggleAutorun?: (v: boolean) => void;
}) {
  if (!blank) {
    const list = presets ?? useAiPresetsStore.getState().list;
    const rows = getAssistPresets("diagram", false, list);
    return (
      <div className="assist-list" style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }} data-testid="note-assist">
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}>
          <AiActionsGroupHeader autorun={autorun} onToggleAutorun={onToggleAutorun} />
          {rows.map((preset) => {
            const Icon = tileIcon(preset.icon, preset.kind);
            return (
              <AssistRow
                key={preset.id}
                testid={assistTestId(preset.id)}
                icon={<Icon size={15} strokeWidth={1.8} style={{ color: "var(--accent)", flex: "none" }} />}
                label={preset.name}
                isGlow={glowOf[preset.id]}
                onClick={() => runAssistPreset(preset, "diagram", !!autorun, setAskAiTarget)}
              />
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div className="assist-list" style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
      <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }} data-testid="diagram-starters">
        {STARTER_IDS.map((id) => (
          <div key={id} style={{ display: "flex", alignItems: "center", gap: "var(--space-1)" }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <AssistRow
                testid={`diagram-starter-${id}`}
                icon={<IconGraph size={15} strokeWidth={1.8} style={{ color: "var(--accent)", flex: "none" }} />}
                label={t(`diagram.starter_${id}`)}
                title={t(`diagram.starter_${id}_hint`)}
                onClick={() => entries.applyDiagramType(id)}
                {...entries.hoverProps(id, () => starterBody(id))}
              />
            </div>
            {entries.showDiagramAiFill && (
              <RowIconBtn
                testid={`diagram-starter-ai-${id}`}
                label={t("presets.diagram_ai_fill")}
                disabled={entries.aiFillPending !== null}
                onClick={() => void entries.fillDiagramWithAi(id)}
              >
                <IconSparkles size={13} strokeWidth={1.8} style={{ color: "var(--accent)" }} />
              </RowIconBtn>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
