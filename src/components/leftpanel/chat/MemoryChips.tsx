import { useState } from "react";
import { IconCheck, IconUndo } from "../../icons";
import { t } from "../../../i18n/t";
import { isBrowser } from "../../../lib/env";
import { restoreContextSection, saveChatMemories } from "../../../lib/chatMemoryExtractor";

/**
 * 배경 추출이 낸 기억 후보(장기 유지 L4·GRILL R2 "제안만, 저장은 클릭") — 문장마다 [맥락에 추가] 한 번 클릭 →
 * 노트북 맥락 "나와 내 일" 끝에 한 줄. 누른 자리는 "추가됨 · 되돌리기"(되돌리면 붙이기 전 본문으로). 세션 한정.
 * 섹션을 바꾸거나 고치는 것은 "AI 가 기억하는 것" 모달에서.
 */
export function MemoryChips({ texts }: { texts: string[] }) {
  const [done, setDone] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  if (isBrowser()) return null;
  const add = async (text: string) => {
    setBusy(true);
    try {
      const { before } = await saveChatMemories([text]);
      setDone((d) => ({ ...d, [text]: before }));
    } catch {
      // silent-ok: call() 이 이미 토스트 — 칩은 그대로 남아 다시 누를 수 있다.
    } finally {
      setBusy(false);
    }
  };
  const undo = async (text: string) => {
    setBusy(true);
    try {
      await restoreContextSection("me", done[text]);
      setDone((d) => {
        const next = { ...d };
        delete next[text];
        return next;
      });
    } catch {
      // silent-ok: call() 이 이미 토스트 — "추가됨"이 남는다(맥락은 그대로).
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="chat-msg__chips" data-testid="chat-memory">
      {texts.map((text) =>
        text in done ? (
          <span key={text} className="chat-msg__done" data-testid="chat-memory-done">
            <span className="chat-msg__done-ok">
              <IconCheck size={13} strokeWidth={2} aria-hidden /> {text}
            </span>
            <button type="button" className="pet-chat__icon-btn" data-testid="chat-memory-undo" disabled={busy} aria-label={t("search.chat_section_undo")} title={t("search.chat_section_undo")} onClick={() => void undo(text)}>
              <IconUndo size={13} strokeWidth={2} />
            </button>
          </span>
        ) : (
          <button key={text} type="button" className="pet-chip" data-testid="chat-memory-add" disabled={busy} title={t("search.chat_memory_add_context")} onClick={() => void add(text)}>
            + {text}
          </button>
        ),
      )}
    </div>
  );
}
