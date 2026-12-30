/**
 * 역할 폼 — 한 틀(GRILL-2026-11-11 Q16′): ①언제 ②어디서 ③무엇을 ④AI ⑤결과 (PLAN-2026-11-10-brain-roles W4 의 폼을 폼 모달 계약으로 옮김). 이 컴포넌트가 ModalShell 까지 그린다.
 *
 * 화면 말은 GLOSSARY "역할": 역할·언제·무엇을·할 일·결과·지침(내부 말 "레지스트리·자리형·일감형"은 쓰지 않는다).
 * 유형 셋 — 옮기기(받은편지함에서 고른 폴더로, 권한표상 원천에서만 꺼낸다) · 메타 붙이기(태그·상태·날짜·지역) ·
 * 질문 답변(W5 — AI 프리셋 하나를 **고르고**(지침 글은 프리셋에 — 복사하지 않는다) 반복 시각에 챗 한 턴으로 돌려 기록 폴더 새 노트 + 챗 카드. 범위·조건·지침·결과 칸이 없다).
 * 범위가 받은편지함(정돈 원천)이면 언제 = "정돈과 함께"(정돈 분류 호출 한 번에 후보로 실린다), 자료·기록이면 들어오면·반복·다른 역할 뒤·수동만.
 * 옮길 곳이 없으면 이 폼에서 새 폴더를 만들고 역할(자료·기록)을 준다 — 만든 폴더는 저장이 실패해도 남아 다음 저장에 그대로 쓰인다(되돌릴 것이 없다).
 * 새 역할은 저장 때 범위 안 기존 노트 수·예상 호출을 보이고, 기본은 새로 들어오는 노트만([지금 한 번 돌리기] 고르면 저장 뒤 바로 실행).
 * 고급 = 동작별 "더 조심"(조이기만)만 — 다시 보기·갈래·흐름 그림(W7)은 없다.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { t } from "../../i18n/t";
import { call, callSilent } from "../../lib/invoke";
import { roleLabel } from "../../lib/brain";
import { folderDisplayName } from "../../lib/folderScope";
import type { Folder, RoleRow, ScopePreview } from "../../lib/commands.gen";
import { SegmentedControl } from "../common/SegmentedControl";
import { Select } from "../Select";
import { TimeField } from "../TimeField";
import { ModalShell } from "../ModalShell";
import { FORM_MODAL_WIDTH, FormFooter, FormGrid, FormRow, FormSpan, FormToggleRow } from "../settings/FormField";
import { FolderRules, NotifyRow, type Notify } from "./RoleEditParts";
import { useAiPresetsStore } from "../../stores/aiPresets";
import { AiProfileSelect } from "../settings/AiProfileSelect";
import { useAiProfiles } from "../settings/useAiProfiles";
import { todayIso } from "../../lib/dateUtils";

const NEW_FOLDER = "__new";
type Kind = "move" | "meta" | "answer";
type Trigger = "arrive" | "repeat" | "after" | "manual";
const FIELDS = ["tags", "status", "date", "region"] as const;

interface Draft {
  kind: Kind;
  name: string;
  condition: string;
  instruction: string;
  folder: string;
  tags: string;
  dest: string;
  newName: string;
  newRole: "material" | "record";
  fields: string[];
  trigger: Trigger;
  settle: string;
  freq: "DAILY" | "WEEKLY";
  time: string;
  afterId: string;
  carefulMove: boolean;
  carefulMeta: boolean;
  /** answer — 참조하는 AI 프리셋 id · 웹 검색 허용. */
  presetId: string;
  allowWeb: boolean;
  /** 사용할 AI — config.profile_id(PLAN-2026-11-11 W2). ""= 기본 프로필. 답변 역할은 역할 > 프리셋 > 기본. */
  profileId: string;
  /** 결과 알림 — result.notify (GRILL Q16′ ⑤). */
  notify: Notify;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

function draftOf(r: RoleRow | undefined, sourceId: string): Draft {
  const scope = (r?.scope ?? {}) as Record<string, unknown>;
  const result = (r?.result ?? {}) as Record<string, unknown>;
  const trig = (r?.trigger ?? {}) as Record<string, unknown>;
  const grades = (r?.grade_overrides ?? {}) as Record<string, unknown>;
  const rrule = str(trig.rrule);
  return {
    kind: (r?.kind as Kind) ?? "move",
    name: r?.name ?? "",
    condition: r?.condition ?? "",
    instruction: r?.instruction ?? "",
    folder: strs(scope.folders)[0] ?? (strs(scope.roles).includes("source") || !r ? sourceId : ""),
    tags: strs(scope.tags).join(", "),
    dest: strs((result.move_to as Record<string, unknown> | undefined)?.folders)[0] ?? "",
    newName: "",
    newRole: "record",
    fields: strs(((r?.config ?? {}) as Record<string, unknown>).fields),
    trigger: (r?.trigger_kind as Trigger) ?? "arrive",
    settle: typeof trig.settle_min === "number" ? String(trig.settle_min) : "",
    freq: rrule.includes("WEEKLY") ? "WEEKLY" : "DAILY",
    time: str(trig.time) || "07:00",
    afterId: str(trig.after_id),
    carefulMove: grades.move_source_to_role === "approve",
    carefulMeta: grades.add_meta === "approve",
    presetId: str(((r?.config ?? {}) as Record<string, unknown>).preset_id),
    allowWeb: ((r?.config ?? {}) as Record<string, unknown>).allow_web === true,
    profileId: str(((r?.config ?? {}) as Record<string, unknown>).profile_id),
    notify: (["chat", "report", "silent"].includes(str(result.notify)) ? str(result.notify) : (r?.kind ?? "move") === "answer" ? "chat" : "silent") as Notify,
  };
}

/** 저장할 rrule — 고치는 역할의 주기(매일·매주)를 안 바꿨으면 원래 규칙 그대로(요일 목록·매월 같은 폼이 못 만드는 규칙을 납작하게 만들지 않는다). */
function rruleOf(initial: RoleRow | undefined, freq: "DAILY" | "WEEKLY"): string {
  const old = str(((initial?.trigger ?? {}) as Record<string, unknown>).rrule);
  const oldFreq = old.includes("WEEKLY") ? "WEEKLY" : old.includes("DAILY") ? "DAILY" : "";
  return old && oldFreq === freq ? old : `FREQ=${freq}`;
}

/** 소제목 한 줄 — 칸 묶음(언제·무엇을·할 일·결과·고급)을 가른다. 역할 폼의 틀(host)이라 수집 소스 폼(설정 › 수집, 들여오기 역할 — W6·GRILL Q4)도 같은 칸으로 그린다. */
export function RoleFormPart({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div style={{ borderTop: "1px solid var(--divider)", paddingTop: "var(--space-4)", marginTop: "var(--space-4)" }}>
      <div style={{ fontWeight: 600, fontSize: "var(--text-sm)", marginBottom: "var(--space-2)" }}>{title}</div>
      {children}
    </div>
  );
}

export function RoleForm({
  workspaceId,
  folders,
  roles,
  initial,
  onSaved,
  onCancel,
  onDelete,
  reloadFolders,
}: {
  workspaceId: string;
  folders: Folder[];
  /** 다른 역할들 — "다른 역할 뒤"의 고를 거리. */
  roles: RoleRow[];
  initial?: RoleRow;
  onSaved: () => void;
  onCancel: () => void;
  /** 고치는 역할의 [삭제] — 푸터 왼쪽(폼 모달 계약). 새 역할엔 없다. */
  onDelete?: () => void;
  reloadFolders: () => Promise<void>;
}) {
  const sources = useMemo(() => folders.filter((f) => f.auto_role === "source"), [folders]);
  const [draft, setDraft] = useState<Draft>(() => draftOf(initial, sources[0]?.id ?? ""));
  const [busy, setBusy] = useState(false);
  // 고치는 중일 때만 — 단계별 토글이 화면에서 빠졌으므로 켜짐 값은 여기서 바꾼다(W7 임시 처리). 새 역할은 저장 뒤 자동으로 켠다.
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  // 새 역할이 저장된 뒤 켜기·지금 돌리기가 실패하면 재시도는 그 역할을 고친다(두 번째 역할을 만들지 않게).
  const [savedId, setSavedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<ScopePreview | null>(null);
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const isAnswer = draft.kind === "answer";
  // 질문 답변이 고를 프리셋 — 내가 만든 텍스트 프리셋(내장 프리셋은 노트에 쓰는 지침이라 혼자 돌리지 않는다).
  const presets = useAiPresetsStore((s) => s.list);
  const presetsLoaded = useAiPresetsStore((s) => s.loaded);
  const loadPresets = useAiPresetsStore((s) => s.load);
  useEffect(() => {
    if (!presetsLoaded) void loadPresets();
  }, [presetsLoaded, loadPresets]);
  const presetOptions = presets.filter((p) => p.kind === "text" && !p.isBuiltin && p.prompt.trim()).map((p) => ({ value: p.id, label: p.name }));

  // 범위 고를 거리 — 옮기기는 받은편지함(원천)만, 메타는 받은편지함·자료·기록.
  const scopeFolders = folders.filter((f) => (draft.kind === "move" ? f.auto_role === "source" : ["source", "material", "record"].includes(f.auto_role ?? "")));
  // 옮길 곳 — 자료·기록 또는 지침이 있는 폴더(권한표 MoveIn).
  const destFolders = folders.filter((f) => ["material", "record"].includes(f.auto_role ?? "") || (!f.auto_role && !!f.rules?.trim()));
  const scopeFolder = folders.find((f) => f.id === draft.folder);
  const ridesTidy = !isAnswer && scopeFolder?.auto_role === "source";
  // 사용할 AI — 자기 호출을 따로 하는 역할만(답변·따로 도는 메타). 옮기기·정돈에 실린 역할은 정돈의 AI 를 쓴다. 외부 전송을 막은 노트북(ai_enabled 꺼짐)은 로컬 프로필만 고를 수 있다.
  const showProfile = isAnswer || (draft.kind === "meta" && !ridesTidy);
  const { aiEnabled } = useAiProfiles();
  const scope = useMemo(() => {
    const tags = draft.tags.split(",").map((s) => s.trim()).filter(Boolean);
    return { folders: draft.folder ? [draft.folder] : [], ...(tags.length ? { tags } : {}) };
  }, [draft.folder, draft.tags]);

  useEffect(() => {
    if (initial || !draft.folder || isAnswer) return;
    let live = true;
    callSilent<ScopePreview>("automation_scope_preview", { workspace_id: workspaceId, scope })
      .then((p) => live && setPreview(p))
      .catch(() => live && setPreview(null));
    return () => {
      live = false;
    };
  }, [initial, workspaceId, scope, draft.folder, isAnswer]);

  // 질문 답변은 반복·수동만(들어오면·다른 역할 뒤는 없다).
  const trigger: Trigger = ridesTidy ? "arrive" : isAnswer && draft.trigger !== "manual" ? "repeat" : draft.trigger;
  const afterOptions = roles.filter((r) => r.id !== initial?.id).map((r) => ({ value: r.id, label: r.name }));

  const submit = async () => {
    if (busy) return;
    if (isAnswer && !draft.presetId) return setError(t("roles.answer_preset_need"));
    if (!isAnswer && !draft.folder) return setError(t("roles.scope_need"));
    if (draft.kind === "move" && (!draft.dest || (draft.dest === NEW_FOLDER && !draft.newName.trim()))) return setError(t("roles.dest_need"));
    if (draft.kind === "meta" && draft.fields.length === 0) return setError(t("roles.fields_need"));
    setError(null);
    setBusy(true);
    try {
      let dest = draft.dest;
      if (draft.kind === "move" && dest === NEW_FOLDER) {
        // 옮길 곳 만들기 — 역할을 줘야 권한표가 받아 준다(역할 없는 폴더로는 자동화가 옮기지 못한다).
        const f = await call<Folder>("folder_create", { name: draft.newName.trim(), workspace_id: workspaceId });
        await call("folder_set_auto_role", { folder_id: f.id, role: draft.newRole });
        dest = f.id;
        set({ dest: f.id, newName: "" });
        await reloadFolders();
      }
      const triggerJson =
        trigger === "arrive" && draft.settle.trim()
          ? { settle_min: Number(draft.settle) }
          : trigger === "repeat"
            ? { rrule: rruleOf(initial, draft.freq), time: draft.time, start: str(((initial?.trigger ?? {}) as Record<string, unknown>).start) || todayIso() }
            : trigger === "after"
              ? { after_id: draft.afterId }
              : {};
      const grades: Record<string, string> = {};
      if (draft.kind === "move" && draft.carefulMove) grades.move_source_to_role = "approve";
      if (draft.kind === "meta" && draft.carefulMeta) grades.add_meta = "approve";
      const r = await call<{ id: string }>("automation_save", {
        workspace_id: workspaceId,
        ...(initial ? { id: initial.id, rank: initial.rank } : savedId ? { id: savedId } : {}),
        kind: draft.kind,
        name: draft.name.trim() || (isAnswer ? (presetOptions.find((p) => p.value === draft.presetId)?.label ?? t("roles.kind_answer")) : t(draft.kind === "move" ? "roles.kind_move" : "roles.kind_meta")),
        // 질문 답변은 글이 프리셋에 있다 — 역할 쪽 글 칸은 비워 둔다(저장 관문이 거부한다).
        instruction: isAnswer ? "" : draft.instruction,
        condition: isAnswer ? "" : draft.condition,
        trigger_kind: trigger,
        trigger: triggerJson,
        scope: isAnswer ? {} : scope,
        result: isAnswer ? { where: "new_note", notify: draft.notify } : { where: "note_itself", notify: draft.notify, ...(draft.kind === "move" ? { move_to: { folders: [dest] } } : {}) },
        config: {
          ...(isAnswer ? { preset_id: draft.presetId, allow_web: draft.allowWeb } : draft.kind === "meta" ? { fields: draft.fields } : {}),
          ...(showProfile && draft.profileId ? { profile_id: draft.profileId } : {}),
        },
        grade_overrides: grades,
      });
      if (initial && enabled !== initial.enabled) await call("automation_set_enabled", { id: r.id, enabled });
      if (!initial) {
        setSavedId(r.id);
        await call("automation_set_enabled", { id: r.id, enabled: true });
      }
      onSaved();
    } catch {
      // silent-ok: call() 이 토스트와 진단 로그를 남겼다 — 폼은 그대로(만든 폴더는 dest 로 남아 다시 저장하면 그걸 쓴다).
    } finally {
      setBusy(false);
    }
  };

  const fieldLabel = (f: string) => t(f === "tags" ? "roles.field_tags" : f === "status" ? "roles.field_status" : f === "date" ? "roles.field_date" : "roles.field_region");
  const textArea = (value: string, onChange: (v: string) => void, label: string, placeholder: string, testId: string) => (
    <textarea className="field" rows={2} value={value} aria-label={label} placeholder={placeholder} data-testid={testId} onChange={(e) => onChange(e.target.value)} style={{ width: "100%", resize: "vertical" }} />
  );
  const muted = { margin: 0, fontSize: "var(--text-sm)", color: "var(--muted)", lineHeight: "var(--lh-ui)" } as const;
  // ② 어디서 아래에 보일 폴더 지침(읽기 전용) — 읽는 폴더와 옮길 곳. 질문 답변은 결과가 가는 기록 폴더.
  const destFolder = folders.find((f) => f.id === draft.dest);
  const rulesFolders = isAnswer ? folders.filter((f) => f.auto_role === "record") : [scopeFolder, draft.kind === "move" ? destFolder : undefined].filter((f): f is Folder => !!f);

  return (
    <ModalShell
      title={t(initial ? "roles.form_edit" : "roles.form_new")}
      onClose={onCancel}
      busy={busy}
      width={FORM_MODAL_WIDTH}
      footer={
        <FormFooter
          start={
            onDelete && (
              <button type="button" className="btn" onClick={onDelete} disabled={busy} data-testid="role-delete">
                {t("roles.delete")}
              </button>
            )
          }
          end={
            <>
              <button type="button" className="btn" onClick={onCancel} disabled={busy} data-testid="role-cancel">
                {t("roles.cancel")}
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void submit()} disabled={busy} data-testid="role-save">
                {t("roles.save")}
              </button>
            </>
          }
        />
      }
    >
      <div data-testid="role-form">
        <FormGrid>
          <FormRow as="label" label={t("roles.name")}>
            <input className="field" data-testid="role-name" aria-label={t("roles.name")} placeholder={t("roles.name_placeholder")} value={draft.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} />
          </FormRow>
          {initial && <FormToggleRow label={t("roles.form_enabled")} checked={enabled} onChange={setEnabled} data-testid="role-form-enabled" />}
        </FormGrid>

        {/* ① 언제 */}
        <RoleFormPart title={t("roles.when")}>
          {ridesTidy ? (
            <p data-testid="role-when-tidy" style={muted}>{t("roles.when_tidy")}</p>
          ) : (
            <FormGrid>
              <FormSpan>
                <SegmentedControl
                  compact
                  fill
                  value={trigger}
                  onChange={(v) => set({ trigger: v })}
                  ariaLabel={t("roles.when")}
                  testId="role-trigger"
                  options={
                    isAnswer
                      ? [
                          { value: "repeat", label: t("roles.when_repeat") },
                          { value: "manual", label: t("roles.when_manual") },
                        ]
                      : [
                          { value: "arrive", label: t("roles.when_arrive") },
                          { value: "repeat", label: t("roles.when_repeat") },
                          { value: "after", label: t("roles.when_after"), disabled: afterOptions.length === 0, title: afterOptions.length === 0 ? t("roles.after_none") : undefined },
                          { value: "manual", label: t("roles.when_manual") },
                        ]
                  }
                />
              </FormSpan>
              {trigger === "arrive" && (
                <FormRow as="label" label={t("roles.settle")}>
                  <input type="number" min={1} max={1440} className="field" aria-label={t("roles.settle")} placeholder="10" value={draft.settle} onChange={(e) => set({ settle: e.target.value })} />
                </FormRow>
              )}
              {trigger === "repeat" && (
                <FormRow label={t("roles.repeat_time")}>
                  <SegmentedControl compact value={draft.freq} onChange={(v) => set({ freq: v })} ariaLabel={t("roles.when_repeat")} options={[{ value: "DAILY", label: t("roles.repeat_daily") }, { value: "WEEKLY", label: t("roles.repeat_weekly") }]} />
                  <TimeField value={draft.time} onCommit={(v) => set({ time: v })} ariaLabel={t("roles.repeat_time")} />
                </FormRow>
              )}
              {trigger === "after" && afterOptions.length > 0 && (
                <FormRow label={t("roles.after_pick")}>
                  <Select value={draft.afterId} onChange={(v) => set({ afterId: v })} options={afterOptions} ariaLabel={t("roles.after_pick")} />
                </FormRow>
              )}
              {isAnswer && (
                <FormSpan>
                  <p style={muted}>{t("roles.answer_active_only")}</p>
                </FormSpan>
              )}
            </FormGrid>
          )}
        </RoleFormPart>

        {/* ② 어디서 — 폴더는 고르기만, 폴더 지침은 읽기 전용 + 열기(Q15″) */}
        <RoleFormPart title={t("roles.where")}>
          <FormGrid>
            {isAnswer ? (
              <FormSpan>
                <p style={muted}>{t("roles.report_where")}</p>
              </FormSpan>
            ) : (
              <>
                {sources.length === 0 && (
                  // 빈 채로 시작한 노트북 — 원천(받은편지함)이 없다. 켜기와 같은 한 걸음으로 받은편지함을 원천으로 정한다(`brain_ensure_source`).
                  <FormSpan>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "var(--space-3)", fontSize: "var(--text-sm)" }}>
                      <span data-testid="role-source-missing">{t("roles.source_missing")}</span>
                      <button
                        type="button"
                        className="btn btn--sm"
                        data-testid="role-source-use-inbox"
                        disabled={busy}
                        onClick={() =>
                          void (async () => {
                            try {
                              const r = await call<{ folder_id: string | null }>("brain_ensure_source", { workspace_id: workspaceId });
                              await reloadFolders();
                              if (r.folder_id) set({ folder: r.folder_id });
                            } catch {
                              // silent-ok: call() 이 토스트와 진단 로그를 남겼다 — 범위는 비어 있는 그대로.
                            }
                          })()
                        }
                      >
                        {t("roles.source_use_inbox")}
                      </button>
                    </div>
                  </FormSpan>
                )}
                <FormRow label={t("roles.scope_folder")}>
                  <Select value={draft.folder} onChange={(v) => set({ folder: v })} options={scopeFolders.map((f) => ({ value: f.id, label: `${folderDisplayName(f)} · ${roleLabel(f.auto_role) ?? ""}` }))} ariaLabel={t("roles.scope_folder")} testid="role-scope-folder" />
                </FormRow>
                <FormRow as="label" label={t("roles.scope_tags")}>
                  <input className="field" aria-label={t("roles.scope_tags")} placeholder={t("roles.tags_placeholder")} value={draft.tags} onChange={(e) => set({ tags: e.target.value })} data-testid="role-scope-tags" />
                </FormRow>
                {draft.kind === "move" && (
                  <>
                    <FormRow label={t("roles.dest")}>
                      <Select
                        value={draft.dest}
                        onChange={(v) => set({ dest: v })}
                        options={[...destFolders.map((f) => ({ value: f.id, label: `${folderDisplayName(f)}${f.auto_role ? ` · ${roleLabel(f.auto_role)}` : ""}` })), { value: NEW_FOLDER, label: t("roles.dest_new") }]}
                        ariaLabel={t("roles.dest")}
                        testid="role-dest"
                      />
                    </FormRow>
                    {draft.dest === NEW_FOLDER && (
                      <FormRow label={t("roles.dest_new_name")}>
                        <input className="field" aria-label={t("roles.dest_new_name")} value={draft.newName} maxLength={80} onChange={(e) => set({ newName: e.target.value })} data-testid="role-dest-new-name" />
                        <SegmentedControl compact value={draft.newRole} onChange={(v) => set({ newRole: v })} ariaLabel={t("roles.dest_new_role")} options={[{ value: "record", label: roleLabel("record") ?? "" }, { value: "material", label: roleLabel("material") ?? "" }]} />
                      </FormRow>
                    )}
                  </>
                )}
              </>
            )}
            <FolderRules folders={rulesFolders} />
          </FormGrid>
        </RoleFormPart>

        {/* ③ 무엇을 */}
        <RoleFormPart title={t("roles.what")}>
          <FormGrid>
            <FormSpan>
              <SegmentedControl
                compact
                fill
                value={draft.kind}
                onChange={(v) => set({ kind: v, notify: draft.notify === (draft.kind === "answer" ? "chat" : "silent") ? (v === "answer" ? "chat" : "silent") : draft.notify, folder: v === "move" && scopeFolder?.auto_role !== "source" ? (sources[0]?.id ?? "") : draft.folder, trigger: v === "answer" && (draft.trigger === "arrive" || draft.trigger === "after") ? "repeat" : draft.trigger })}
                ariaLabel={t("roles.kind")}
                testId="role-kind"
                // 유형은 만든 뒤 못 바꾼다(저장 관문도 거부 — 시험 운행·기준선을 건너뛰게 된다). 다른 유형이면 새 역할로.
                options={(["move", "meta", "answer"] as const).map((k) => ({
                  value: k,
                  label: t(k === "move" ? "roles.kind_move" : k === "meta" ? "roles.kind_meta" : "roles.kind_answer"),
                  disabled: !!(initial || savedId) && k !== draft.kind,
                }))}
              />
            </FormSpan>
            {isAnswer ? (
              <>
                <FormSpan>
                  <p style={muted}>{t("roles.answer_hint")}</p>
                </FormSpan>
                {presetOptions.length === 0 && !presetsLoaded ? null : presetOptions.length === 0 ? (
                  <FormSpan data-testid="role-preset-none">
                    <p style={muted}>{t("roles.answer_preset_none")}</p>
                  </FormSpan>
                ) : (
                  <FormRow label={t("roles.answer_preset")}>
                    <Select value={draft.presetId} onChange={(v) => set({ presetId: v })} options={draft.presetId ? presetOptions : [{ value: "", label: t("roles.answer_preset_pick") }, ...presetOptions]} ariaLabel={t("roles.answer_preset")} testid="role-preset" />
                  </FormRow>
                )}
                <FormSpan>
                  <FormToggleRow label={t("roles.answer_web")} hint={t("roles.answer_web_tip")} checked={draft.allowWeb} onChange={(v) => set({ allowWeb: v })} data-testid="role-allow-web" />
                </FormSpan>
              </>
            ) : (
              <>
                <FormRow label={t("roles.condition")}>{textArea(draft.condition, (v) => set({ condition: v }), t("roles.condition"), t("roles.condition_placeholder"), "role-condition")}</FormRow>
                <FormRow label={t("roles.instruction")}>{textArea(draft.instruction, (v) => set({ instruction: v }), t("roles.instruction"), t("roles.instruction_placeholder"), "role-instruction")}</FormRow>
                {draft.kind === "meta" && (
                  <FormRow label={t("roles.fields")}>
                    <SegmentedControl
                      compact
                      fill
                      value={draft.fields[0] ?? ""}
                      onChange={(v) => set({ fields: draft.fields.includes(v) ? draft.fields.filter((x) => x !== v) : [...draft.fields, v] })}
                      multiple={{ isOn: (v) => draft.fields.includes(v) }}
                      ariaLabel={t("roles.fields")}
                      testId="role-fields"
                      options={FIELDS.map((f) => ({ value: f, label: fieldLabel(f) }))}
                    />
                  </FormRow>
                )}
                {draft.kind === "meta" && draft.fields.includes("status") && (
                  <FormSpan>
                    <p style={muted}>{t("roles.status_record_only")}</p>
                  </FormSpan>
                )}
              </>
            )}
          </FormGrid>
        </RoleFormPart>

        {/* ④ AI — 자기 호출을 하는 역할만 프로필을 고른다. 정돈에 실린 역할은 정돈의 AI. */}
        <RoleFormPart title={t("roles.ai")}>
          {showProfile ? (
            <FormGrid>
              <FormRow label={t("settings.ai_profile_select_label")}>
                <AiProfileSelect value={draft.profileId} onChange={(v) => set({ profileId: v })} localOnly={!aiEnabled} testid="role-profile" />
              </FormRow>
            </FormGrid>
          ) : (
            <p style={muted}>{t("roles.ai_tidy")}</p>
          )}
        </RoleFormPart>

        {/* ⑤ 결과 — 알림 유무 · 더 조심 · (새 역할) 기존 노트 처리 */}
        <RoleFormPart title={t("roles.result")}>
          <FormGrid>
            {/* 질문 답변의 알림은 엔진이 읽지 않는다(배달 = 챗 한 턴) — 고를 칸을 두지 않는다. */}
            {!isAnswer && <NotifyRow value={draft.notify} onChange={(v) => set({ notify: v })} />}
            {!isAnswer && (
              <FormSpan>
                {draft.kind === "move" ? (
                  <FormToggleRow label={t("roles.careful_move")} checked={draft.carefulMove} onChange={(v) => set({ carefulMove: v })} data-testid="role-careful" />
                ) : (
                  <FormToggleRow label={t("roles.careful_meta")} checked={draft.carefulMeta} onChange={(v) => set({ carefulMeta: v })} data-testid="role-careful" />
                )}
              </FormSpan>
            )}
            {!initial && !isAnswer && (
              <FormSpan data-testid="role-existing">
                {preview && (
                  <p data-testid="role-preview" style={{ ...muted, marginBottom: "var(--space-2)" }}>
                    {t("roles.existing", { n: preview.notes })} · {preview.rides_tidy ? t("roles.calls_tidy") : t("roles.calls_n", { n: preview.calls })}
                  </p>
                )}
                <p style={{ ...muted, marginTop: "var(--space-2)" }}>{t("roles.trial_note")}</p>
              </FormSpan>
            )}
          </FormGrid>
        </RoleFormPart>

        {error && (
          <p role="alert" data-testid="role-error" style={{ margin: "var(--space-3) 0 0", fontSize: "var(--text-sm)", color: "var(--danger)" }}>
            {error}
          </p>
        )}
      </div>
    </ModalShell>
  );
}
