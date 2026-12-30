/**
 * 시작·추가 제안 모달(PLAN-2026-11-11 W4 · GRILL Q3′·Q4·Q5). 목록 = 역할 정의 배열, 줄 = `roleSentence` 한 문장(AI 는 정의 JSON 만 낸다).
 * × 로 빼기 · "원하는 방법이 있으신가요?" → `brain_propose_roles`(줄마다 저장 관문 드라이런) → 목록을 바꾼다, 여러 번 다듬을 수 있다.
 * 저장은 [이대로 시작]/[빈 채로 시작]/[적용] 때만(`brain_apply_roles`, 한 트랜잭션). 닫으면 저장 0 — 처음 켜던 중이면 스위치는 꺼진 채다(부모가 아무것도 안 쓴다).
 * 할 수 없는 줄이 남아 있으면 적용을 막는다(그대로 보내면 트랜잭션 전체가 거부된다) — 사람이 × 로 고른다. 기존 역할을 고친 줄의 × 는 지우기가 아니라 고치기 전으로 되돌리기.
 */
import { useMemo, useState } from "react";
import { t } from "../../i18n/t";
import { call, callSilent } from "../../lib/invoke";
import { formatFriendlyError } from "../../lib/errorText";
import { folderDisplayName } from "../../lib/folderScope";
import type { Folder, ProposalRow, ProposedRole } from "../../lib/commands.gen";
import { useAiPresetsStore } from "../../stores/aiPresets";
import { useSettingsStore } from "../../stores/settings";
import { ModalShell } from "../ModalShell";
import { AiOffLink } from "../settings/AiOffLink";
import { DEFAULT_SET, roleSentence, type SentenceCtx } from "./roleSentence";

type Row = ProposalRow;

const asRows = (defs: ProposedRole[]): Row[] => defs.map((def) => ({ def, ok: true, status: "same" }));
const lineStyle = { display: "flex", alignItems: "flex-start", gap: "var(--space-3)" } as const;
const badgeStyle = { fontSize: "var(--text-xs)", color: "var(--accent)", fontWeight: 600, flexShrink: 0 } as const;

export function RoleProposalModal({
  workspaceId,
  mode,
  initial,
  folders,
  onClose,
  onApplied,
  onNavigate,
}: {
  workspaceId: string;
  mode: "start" | "add";
  /** 첫 목록 — 생략하면 기본 세트(시작 모드). */
  initial?: ProposedRole[];
  folders: Folder[];
  onClose: () => void;
  /** 적용 성공 뒤 — 적용한 목록. */
  onApplied: (defs: ProposedRole[]) => void;
  onNavigate?: (page: string) => void;
}) {
  const aiEnabled = useSettingsStore((s) => s.aiEnabled);
  const presets = useAiPresetsStore((s) => s.list);
  const [rows, setRows] = useState<Row[]>(() => asRows(initial ?? DEFAULT_SET));
  // 마지막 제안 직전 목록 — 할 수 없는 줄이 기존 역할의 고침이면 × 는 그 역할을 지우지 않고 고치기 전으로 되돌린다.
  const [before, setBefore] = useState<ProposedRole[]>(() => initial ?? DEFAULT_SET);
  const [request, setRequest] = useState("");
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const start = mode === "start";

  const ctx: SentenceCtx = useMemo(
    () => ({
      folderName: (id) => {
        const f = folders.find((x) => x.id === id);
        return f ? folderDisplayName(f) : undefined;
      },
      presetName: (id) => presets.find((p) => p.id === id)?.name,
      roleName: (id) => rows.find((r) => r.def.id === id)?.def.name,
    }),
    [folders, presets, rows],
  );
  const sourceName = folderDisplayName(folders.find((f) => f.auto_role === "source")) || undefined;
  const sentence = (d: ProposedRole) => {
    if (d.builtin === "tidy") return roleSentence({ kind: "tidy", period: "daily", at: "03:00", sourceName });
    if (d.builtin === "report") return roleSentence({ kind: "report", period: "daily", day: 0 });
    if (d.builtin) return d.builtin;
    return roleSentence({ kind: "role", role: d }, ctx);
  };

  const ask = async () => {
    const text = request.trim();
    if (!text || asking) return;
    setAsking(true);
    setError(null);
    try {
      const next = await callSilent<ProposalRow[]>("brain_propose_roles", { workspace_id: workspaceId, current_defs: rows.map((r) => r.def), request: text, start });
      setBefore(rows.map((r) => r.def));
      setRows(next);
      setRequest("");
    } catch (e) {
      // 입력칸 아래에 사유 — 목록은 그대로, 기본 세트로 시작할 수 있다(Q5). callSilent 가 진단 로그를 남겼다.
      const err = e && typeof e === "object" ? (e as { code?: string; message?: string }) : { message: String(e) };
      setError(formatFriendlyError({ code: err.code ?? "", message: err.message ?? "" }).message);
    } finally {
      setAsking(false);
    }
  };

  const apply = async (defs: ProposedRole[]) => {
    setBusy(true);
    try {
      await call("brain_apply_roles", { workspace_id: workspaceId, defs, start });
      onApplied(defs);
    } catch {
      // silent-ok: call() 이 토스트와 진단 로그를 남겼다 — 모달은 열린 채(저장 0, 트랜잭션이 통째로 되돌려졌다).
    } finally {
      setBusy(false);
    }
  };

  const remove = (i: number) => {
    const r = rows[i];
    const prev = !r.ok && r.def.id ? before.find((d) => !d.builtin && d.id === r.def.id) : undefined;
    setRows(prev ? rows.map((x, j) => (j === i ? { def: prev, ok: true, status: "same" } : x)) : rows.filter((_, j) => j !== i));
  };

  // 추가 모드 = 더하기만(서버도 지우지·끄지 않는다). 처음 목록 그대로인 기존 줄은 맥락으로만 보이고 × 도 보내기도 없다 — 새 줄·고친 줄만 적용한다.
  const untouched = (d: ProposedRole) => !start && !!initial?.some((p) => (d.builtin ? p.builtin === d.builtin : !!d.id && p.id === d.id) && JSON.stringify(p) === JSON.stringify(d));
  const blocked = rows.some((r) => !r.ok && !untouched(r.def));
  const defs = rows.map((r) => r.def).filter((d) => !untouched(d));

  return (
    <ModalShell title={start ? t("brain.proposal_title_start") : t("brain.proposal_title_add")} onClose={onClose} width={600} busy={busy}>
      <div data-testid="role-proposal" style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
        <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--muted)", lineHeight: "var(--lh-ui)" }}>{t("brain.proposal_hint")}</p>
        {rows.length === 0 && start && <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--muted)" }}>{t("brain.proposal_empty")}</p>}
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
          {rows.map((r, i) => (
            <li key={i} data-testid="proposal-line" data-ok={r.ok} style={lineStyle}>
              <span style={{ flex: 1, minWidth: 0, fontSize: "var(--text-md)", lineHeight: "var(--lh-ui)" }}>
                <span data-testid="proposal-sentence">{sentence(r.def)}</span>
                {!r.ok && (
                  <span data-testid="proposal-reason" style={{ display: "block", fontSize: "var(--text-sm)", color: "var(--danger)" }}>
                    {t("brain.proposal_failed_line", { reason: r.reason ?? "" })}
                  </span>
                )}
              </span>
              {r.status === "new" && <span style={badgeStyle} data-testid="proposal-badge">{t("brain.proposal_badge_new")}</span>}
              {r.status === "changed" && <span style={badgeStyle} data-testid="proposal-badge">{t("brain.proposal_badge_changed")}</span>}
              {!untouched(r.def) && <button type="button" className="btn btn--sm" data-testid="proposal-remove" aria-label={t("brain.proposal_remove")} title={t("brain.proposal_remove")} onClick={() => remove(i)}>
                ×
              </button>}
            </li>
          ))}
        </ul>

        {aiEnabled ? (
          <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
            <label style={{ fontSize: "var(--text-sm)", fontWeight: 600 }} htmlFor="role-proposal-input">
              {t("brain.proposal_input")}
            </label>
            <div style={{ display: "flex", gap: "var(--space-3)" }}>
              <input
                id="role-proposal-input"
                className="field"
                style={{ flex: 1, minWidth: 0 }}
                data-testid="proposal-input"
                value={request}
                maxLength={2000}
                placeholder={t("brain.proposal_placeholder")}
                disabled={asking}
                onChange={(e) => setRequest(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) void ask();
                }}
              />
              <button type="button" className="btn" data-testid="proposal-ask" disabled={asking || !request.trim()} onClick={() => void ask()}>
                {asking ? t("brain.proposal_asking") : t("brain.proposal_ask")}
              </button>
            </div>
            {error && (
              <p data-testid="proposal-error" role="alert" style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--danger)" }}>
                {error}
              </p>
            )}
          </div>
        ) : (
          <AiOffLink onNavigate={onNavigate} />
        )}

        {blocked && <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--muted)" }}>{t("brain.proposal_blocked")}</p>}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: "var(--space-3)" }}>
          {start && (
            <button type="button" className="btn" data-testid="proposal-start-empty" disabled={busy || asking} onClick={() => void apply([])}>
              {t("brain.proposal_start_empty")}
            </button>
          )}
          <button type="button" className="btn btn-primary" data-testid="proposal-apply" disabled={busy || asking || blocked} onClick={() => void apply(defs)}>
            {start ? t("brain.proposal_start") : t("brain.proposal_apply")}
          </button>
        </div>
      </div>
    </ModalShell>
  );
}
