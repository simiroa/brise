import { useEffect, useState } from "react";
import { t } from "../i18n/t";
import { emitNotice } from "../lib/invoke";
import { useAiPresetsStore, visiblePresets } from "../stores/aiPresets";
import { type AiActionPreset } from "../stores/aiPrompts";
import { useSettingsStore } from "../stores/settings";
import { IconEdit } from "../components/icons";
import { MobileModal } from "./MobileModal";

interface EditingAction {
  id: string | null;
  name: string;
  prompt: string;
  isBuiltin: boolean;
  isMetadata: boolean;
}

/**
 * 설정 탭 · 노트 작업 프리셋 구역 — 공용 `useAiPresetsStore` 를 그대로 써서 데스크톱과 양방향으로 맞물린다.
 */
export function MobileSettingsAiPresets() {
  const aiEnabled = useSettingsStore((s) => s.aiEnabled);
  const aiPresetList = useAiPresetsStore((s) => s.list);
  const aiPresetsLoaded = useAiPresetsStore((s) => s.loaded);
  const loadAiPresets = useAiPresetsStore((s) => s.load);
  const addCustom = useAiPresetsStore((s) => s.addCustom);
  const updateItem = useAiPresetsStore((s) => s.updateItem);
  const deleteItem = useAiPresetsStore((s) => s.deleteItem);
  const resetItem = useAiPresetsStore((s) => s.resetItem);
  const [editingAction, setEditingAction] = useState<EditingAction | null>(null);
  const [savingAction, setSavingAction] = useState(false);

  useEffect(() => {
    if (!aiPresetsLoaded) void loadAiPresets();
  }, [aiPresetsLoaded, loadAiPresets]);

  const openActionEdit = (action?: AiActionPreset) => {
    setEditingAction(
      action
        ? { id: action.id, name: action.name, prompt: action.prompt, isBuiltin: action.isBuiltin, isMetadata: action.kind === "metadata" }
        : { id: null, name: "", prompt: "", isBuiltin: false, isMetadata: false },
    );
  };
  const closeActionEdit = () => setEditingAction(null);

  const saveActionEdit = async () => {
    if (!editingAction) return;
    const name = editingAction.name.trim();
    if (!name || (!editingAction.id && !editingAction.prompt.trim())) return;
    setSavingAction(true);
    try {
      if (editingAction.id) await updateItem(editingAction.id, { name, prompt: editingAction.prompt });
      else await addCustom(name, editingAction.prompt);
      closeActionEdit();
    } catch {
      emitNotice(t("ai.action_save_failed"));
    } finally {
      setSavingAction(false);
    }
  };

  const runOnEditingItem = async (run: (id: string) => Promise<unknown>) => {
    if (!editingAction?.id) return;
    setSavingAction(true);
    try {
      await run(editingAction.id);
      closeActionEdit();
    } catch {
      emitNotice(t("ai.action_save_failed"));
    } finally {
      setSavingAction(false);
    }
  };

  return (
    <>
      <section className="mobile-settings-sec" aria-label={t("mobile.settings_presets")}>
        <h2 className="mobile-settings-sec-title">{t("mobile.settings_presets")}</h2>
        {aiEnabled ? (
          <>
            {visiblePresets(aiPresetList).map((action) => (
              <button
                key={action.id}
                type="button"
                className="mobile-row mobile-settings-row"
                data-testid={`mobile-settings-ai-edit-${action.id}`}
                onClick={() => openActionEdit(action)}
              >
                <span className="mobile-row-title">{action.name}</span>
                <IconEdit size={16} strokeWidth={2} />
                <svg className="mobile-icon mobile-icon--small" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="m9 5 7 7-7 7" />
                </svg>
              </button>
            ))}
            <button
              type="button"
              className="mobile-row mobile-settings-row mobile-settings-row--add"
              data-testid="mobile-settings-ai-add"
              onClick={() => openActionEdit()}
            >
              <span className="mobile-row-title">{t("ai.action_add")}</span>
            </button>
          </>
        ) : (
          <p className="mobile-hint" data-testid="mobile-settings-presets-off">
            {t("mobile.settings_presets_off_hint")}
          </p>
        )}
      </section>

      {editingAction && (
        <MobileModal
          title={editingAction.id ? editingAction.name || t("ai.actions_section") : t("ai.action_add")}
          onClose={closeActionEdit}
          footer={
            <>
              {editingAction.id && editingAction.isBuiltin && (
                <button type="button" className="mobile-text-btn mobile-modal-footer-lead" disabled={savingAction} onClick={() => void runOnEditingItem(resetItem)}>
                  {t("ai.action_reset_default")}
                </button>
              )}
              {editingAction.id && !editingAction.isBuiltin && (
                <button type="button" className="mobile-text-btn mobile-modal-footer-lead" disabled={savingAction} onClick={() => void runOnEditingItem(deleteItem)}>
                  {t("ai.action_delete")}
                </button>
              )}
              <button type="button" className="mobile-text-btn" disabled={savingAction} onClick={closeActionEdit}>
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="mobile-text-btn mobile-text-btn--accent"
                disabled={savingAction || !editingAction.name.trim() || (!editingAction.id && !editingAction.prompt.trim())}
                onClick={() => void saveActionEdit()}
              >
                {t("mobile.save_button")}
              </button>
            </>
          }
        >
          <input
            className="mobile-modal-input"
            value={editingAction.name}
            placeholder={t("ai.action_name_placeholder")}
            onChange={(e) => setEditingAction((cur) => (cur ? { ...cur, name: e.target.value } : cur))}
          />
          {editingAction.isMetadata && <div className="mobile-ai-disabled-hint">{t("ai.action_metadata_guidance_hint")}</div>}
          <textarea
            className="mobile-settings-prompt"
            rows={4}
            value={editingAction.prompt}
            placeholder={t("ai.action_prompt_placeholder")}
            onChange={(e) => setEditingAction((cur) => (cur ? { ...cur, prompt: e.target.value } : cur))}
          />
        </MobileModal>
      )}
    </>
  );
}
