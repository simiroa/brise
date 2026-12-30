import { useEffect, useRef } from "react";
import { getAiDisabledHint, selectAiAvailability, useAiStore, type AiAvailability } from "../stores/ai";
import { useSettingsStore } from "../stores/settings";

export const DEFAULT_AI_PROBE_COOLDOWN_MS = 180_000;
let lastProbeFailAt = 0;

/** 테스트·재연결 시 AI 프로브 실패 쿨다운을 초기화한다. */
export function resetMobileAiProbeCooldown(): void {
  lastProbeFailAt = 0;
}

/**
 * 모바일 AI 활성화/연결 상태·비활성 안내·선택적 프로브(쿨다운 포함)를 한 곳에서 제공한다.
 */
export function useMobileAiAvailability(opts?: {
  probe?: boolean;
  offline?: boolean;
  cooldownMs?: number;
}): {
  aiEnabled: boolean;
  aiReachable: boolean | null;
  availability: AiAvailability;
  ready: boolean;
  hint: string;
  probeNow: () => void;
} {
  const probe = opts?.probe ?? false;
  const offline = opts?.offline ?? false;
  const cooldownMs = opts?.cooldownMs ?? DEFAULT_AI_PROBE_COOLDOWN_MS;

  const aiEnabled = useSettingsStore((s) => s.aiEnabled);
  const aiReachable = useAiStore((s) => s.aiReachable);
  const ensureAiReachable = useAiStore((s) => s.ensureAiReachable);
  const prevOfflineRef = useRef(offline);

  const probeNow = () => {
    void Promise.resolve(ensureAiReachable?.()).then(() => {
      const st = useAiStore.getState?.();
      if (st?.aiReachable === false) lastProbeFailAt = Date.now();
    });
  };

  useEffect(() => {
    const wasOffline = prevOfflineRef.current;
    prevOfflineRef.current = offline;
    if (wasOffline && !offline) lastProbeFailAt = 0;
    if (!probe || offline || !aiEnabled) return;
    const ai = useAiStore.getState?.();
    if (ai?.aiReachable === false && cooldownMs > 0 && Date.now() - lastProbeFailAt < cooldownMs) return;
    void Promise.resolve(ensureAiReachable?.()).then(() => {
      const st = useAiStore.getState?.();
      if (st?.aiReachable === false) lastProbeFailAt = Date.now();
    });
  }, [probe, offline, aiEnabled, cooldownMs, ensureAiReachable]);

  const availability = selectAiAvailability({ aiEnabled }, { aiReachable });
  const ready = availability === "ready";
  const hint = getAiDisabledHint(availability, "mobile");

  return { aiEnabled, aiReachable, availability, ready, hint, probeNow };
}
