import { Suspense, useState } from "react";
import { useSettingsStore } from "../../stores/settings";
import { t } from "../../i18n/t";
import { IconHistory } from "../icons";
import { SettingsRow } from "./SettingsRow";
import { Toggle } from "./Toggle";
import { useFeatureBriefTrigger } from "../../lib/useFeatureBrief";
import { SettingsCard } from "./SettingsCard";
import { NotebookContextModal } from "../../lazySurfaces";
import { preloadIntentProps } from "../../lib/lazyPreload";

const contextIntent = preloadIntentProps(NotebookContextModal);

/**
 * 챗 기억 — 자동 추출 토글 + "AI 가 기억하는 것" 모달을 여는 줄 하나(장기 유지 L4, 2026-11-03 오너 결정).
 * 기억 자체는 노트북 맥락(notebook_context)에 산다 — 목록·추가·삭제는 그 모달에서(고칠 수 있다).
 * 토글이 켜져 있으면 챗 턴마다 기억 후보를 뽑아 칩으로 제안한다(저장은 칩을 누를 때만, R2).
 */
export function ChatMemorySection() {
  const aiChatMemory = useSettingsStore((s) => s.aiChatMemory);
  const setAiChatMemory = useSettingsStore((s) => s.setAiChatMemory);
  const notifyFeatureBrief = useFeatureBriefTrigger();
  const [open, setOpen] = useState(false);

  return (
    <SettingsCard
      title={t("settings.chat_memory_title")}
      hint={t("settings.chat_memory_hint")}
      icon={<IconHistory size={14} strokeWidth={2} />}
      testId="settings-chat-memory-section"
    >
      <SettingsRow
        anchor="ai_chat_memory"
        label={t("aiCapabilities.ai_chat_memory_name")}
        hint={t("aiCapabilities.ai_chat_memory_reads")}
        control={
          <Toggle
            checked={aiChatMemory}
            onChange={(next) => {
              notifyFeatureBrief("ai_chat_memory", aiChatMemory, next);
              void setAiChatMemory(next);
            }}
            aria-label={t("aiCapabilities.ai_chat_memory_name")}
            data-testid="settings-ai-chat-memory-toggle"
          />
        }
      />
      <SettingsRow
        label={t("settings.context_title")}
        control={
          <button type="button" className="btn" data-testid="settings-open-context" {...contextIntent} onClick={() => setOpen(true)}>
            {t("settings.context_open")}
          </button>
        }
      />
      {open && (
        <Suspense fallback={null}>
          <NotebookContextModal onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </SettingsCard>
  );
}
