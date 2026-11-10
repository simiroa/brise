import { useState } from "react";
import { t } from "../i18n/t";
import { MobileModal } from "./MobileModal";
import { STARTER_IDS, starterBody } from "../components/diagram/starters";
import { parseText } from "../components/diagram/text";
import { serializeMap } from "../components/diagram/model";

/**
 * 관계도 시작하기 — 폰에서 kind:'diagram' 섹션을 만드는 입구(AI 관계도 만들기 말고는 이것뿐).
 * 빈 소스 상자는 최악의 시작이라 시작 템플릿 몇 줄(`starters.ts`)을 고르거나, 텍스트 몇 줄을 직접 적는다.
 * 고른 결과는 `onPick(name, body)` — MobileNote 의 insertSection 이 AI 액션과 같은 길로 섹션을 만든다.
 * 중앙 `MobileModal` 이라 Esc/백드롭/포커스 트랩은 거기 있다.
 */

interface Props {
  open: boolean;
  onClose: () => void;
  /** MobileNote's section inserter — same one the AI actions use. */
  onPick: (name: string, source: string) => Promise<void> | void;
}

export function MobileDiagramSheet({ open, onClose, onPick }: Props) {
  const [textOpen, setTextOpen] = useState(false);
  const [text, setText] = useState("");
  const [err, setErr] = useState<number | null>(null);
  if (!open) return null;

  const submit = () => {
    if (!text.trim()) return;
    const res = parseText(text);
    if (!res.ok) {
      setErr(res.line);
      return;
    }
    void onPick(t("diagram.starter_text"), serializeMap(res.diagram));
    onClose();
  };

  return (
    <MobileModal
      title={t("diagram.starter_title")}
      onClose={onClose}
      footer={
        <button type="button" className="mobile-text-btn" onClick={onClose}>
          {t("common.close")}
        </button>
      }
    >
      {textOpen ? (
        <div>
          <textarea
            className="field"
            data-testid="diagram-text-input"
            value={text}
            placeholder={t("diagram.text_placeholder")}
            onChange={(e) => setText(e.target.value)}
            style={{ width: "100%", minHeight: 120, fontFamily: "var(--font-mono)" }}
          />
          <button type="button" className="btn btn--sm" data-testid="diagram-text-apply" onClick={submit}>
            {t("diagram.text_apply")}
          </button>
          {err !== null && (
            <div data-testid="diagram-text-error" role="alert" style={{ color: "var(--danger)", fontSize: "var(--text-xs)" }}>
              {err}
            </div>
          )}
        </div>
      ) : (
        <div className="mobile-modal-options">
          <button type="button" className="menu-row mobile-ai-action" data-testid="mobile-diagram-text-start" onClick={() => setTextOpen(true)}>
            {t("diagram.starter_text")}
          </button>
          {STARTER_IDS.map((id) => (
            <button
              key={id}
              type="button"
              className="menu-row mobile-ai-action"
              data-testid={`mobile-diagram-tpl-${id}`}
              onClick={() => {
                void onPick(t(`diagram.starter_${id}`), starterBody(id));
                onClose();
              }}
            >
              <span style={{ display: "flex", flexDirection: "column", gap: "var(--space-2xs)", alignItems: "flex-start" }}>
                {t(`diagram.starter_${id}`)}
                <span style={{ fontSize: "var(--text-sm)", fontWeight: 400, color: "var(--muted)" }}>{t(`diagram.starter_${id}_hint`)}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </MobileModal>
  );
}
