/**
 * 설정 › 세컨드 브레인 페이지의 카드 셋(PLAN-2026-11-18-brain-methods M1, 시안 `docs/mockups/2026-11-17-card-frame/settings-brain.html`) —
 * 방식 · 사용법(내가 할 일) · 세컨드 브레인 폴더. 「브레인이 하는 일」은 `RolesCard`(접힌 줄 = 칩 줄), 「쓸 때 지침」은 내부 지침 카드.
 * 엔진은 바꾸지 않는다(M1): 방식은 지금 있는 "기본" 하나, 폴더의 "들어오는 것" = `folders.rules`(분류가 이미 목적지 설명으로 읽는다 — run.rs `Dest.label`).
 */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { t } from "../../i18n/t";
import { call, callSilent, emitNotice } from "../../lib/invoke";
import { folderIconComp } from "../../lib/noteIcons";
import { folderDisplayName } from "../../lib/folderScope";
import { showUndoToast } from "../../lib/undo";
import type { AutomationGroup, BrainMethodInfo, BrainMethodMapRow, BrainMethodPreview, BrainResortStatusOutput, Folder } from "../../lib/commands.gen";
import { triggerText } from "../brain/actionModel";
import type { BrainSettings } from "./useBrain";
import { ModalShell } from "../ModalShell";
import methodsData from "../../../specs/brain/methods.json";
import { IconEdit, IconFolder, IconNotebookPen } from "../icons";
import { SettingsCard } from "./SettingsCard";
import "./brainPage.css";
import { SegmentedControl } from "../common/SegmentedControl";
import "../brain/actionList.css";

/** 번역문 속 `{{f}}` 자리에 칩을 끼운다(문장 어순은 로케일이 정한다). */
function withChip(key: string, chip: ReactNode): ReactNode {
  const mark = "\u0000";
  const [a, b = ""] = t(key, { f: mark }).split(mark);
  return (
    <>
      {a}
      {chip}
      {b}
    </>
  );
}


type MethodSkel = [string, string, string, number, string, number];
export const METHODS = methodsData.methods as unknown as Record<string, { name: string; skel: MethodSkel[]; inbox_keep?: string }>;
export const LAYERS = methodsData.layers as unknown as Record<string, MethodSkel>;
/** 방식 id — 화면 이름은 번역 키(`brain.bp_method_<id>`), 골격 폴더 이름은 데이터(사용자가 바꿀 수 있는 폴더 이름이라 번역하지 않는다). */
export const METHOD_IDS = ["basic", "para", "zettel", "llm", "gtd", "jd", "lyt", "daily"] as const;
// 키는 리터럴로(미사용 키 검사가 동적 키를 못 본다).
const methodLabel = (id: string): string =>
  ({
    basic: t("brain.bp_method_basic"),
    para: t("brain.bp_method_para"),
    zettel: t("brain.bp_method_zettel"),
    llm: t("brain.bp_method_llm"),
    gtd: t("brain.bp_method_gtd"),
    jd: t("brain.bp_method_jd"),
    lyt: t("brain.bp_method_lyt"),
    daily: t("brain.bp_method_daily"),
  })[id] ?? id;

/** 사용법 「하기」 줄(PLAN-2026-11-18-method-presets P9) — 내장 방식마다 하나. 내 프리셋은 body 의 글(W3). */
export const methodUse = (id: string): string | null =>
  ({
    basic: t("brain.bp_do_basic"),
    para: t("brain.bp_do_para"),
    zettel: t("brain.bp_do_zettel"),
    llm: t("brain.bp_do_llm"),
    gtd: t("brain.bp_do_gtd"),
    jd: t("brain.bp_do_jd"),
    lyt: t("brain.bp_do_lyt"),
    daily: t("brain.bp_do_daily"),
  })[id] ?? null;

// ponytail: 번역문이 모두 "이름 — 약속" 꼴이라 칩 이름을 그 구분자로 자른다. 꼴이 다른 로케일이 생기면 키를 둘로 나눈다.
export const methodName = (id: string) => methodLabel(id).split(" — ")[0];

/** 새 방식의 골격(엔진 `methods::effective` 와 같은 모양) — 고르기 목록용: 방식 골격 + 기록 층 + 위키 층 + 지침. */
function targetSkel(id: string): MethodSkel[] {
  const m = METHODS[id];
  if (!m) return [];
  const out = [...m.skel];
  if (!out.some((s) => s[0] === "r")) out.push(LAYERS.r);
  if (!out.some((s) => s[2] === "wiki")) out.push(LAYERS.w);
  out.push(LAYERS.g);
  return out;
}

/**
 * 방식 고르기(PLAN-2026-11-18-brain-methods M3) — 폴더 카드 안에서 쓴다(2026-11-18 오너: 방식 = 폴더 골격이라 한 카드로).
 * 칩을 고르면 미리 보기(`brain_method_preview`)가 폴더 줄마다 갈 자리를 붙이고, [바꾸기] = `brain_method_apply`(한 트랜잭션). 노트는 지우지 않는다. 마지막 바꾸기는 [되돌리기].
 */
function useBrainMethod(workspaceId: string, reloadFolders: () => Promise<void>) {
  const [info, setInfo] = useState<BrainMethodInfo | null>(null);
  const [pick, setPick] = useState<{ method: string; rows: BrainMethodMapRow[]; map: Record<string, string>; cards: Omit<BrainMethodPreview, "rows"> } | null>(null);
  const [busy, setBusy] = useState(false);
  const [keepActs, setKeepActs] = useState(true);
  const load = useCallback(async () => {
    try {
      setInfo(await callSilent<BrainMethodInfo>("brain_method_info", { workspace_id: workspaceId }));
    } catch {
      // silent-ok: callSilent 가 진단 로그를 남겼다 — 카드는 "기본"으로 보인다
    }
  }, [workspaceId]);
  useEffect(() => void load(), [load]);
  const current = info?.method ?? "basic";
  // 같은 방식은 새 판이 있을 때만 다시 적용(W4 · P3) — 같은 미리 보기·확인 창을 지난다.
  const choose = async (method: string) => {
    if (method === current && !info?.update) return setPick(null);
    try {
      const { rows, ...cards } = await call<BrainMethodPreview>("brain_method_preview", { workspace_id: workspaceId, method });
      setPick({ method, rows, map: Object.fromEntries(rows.map((r) => [r.folder_id, r.suggested])), cards });
    } catch {
      // silent-ok: call() 이 토스트·진단 로그를 남겼다 — 미리 보기를 열지 않는다
    }
  };
  /** 반환: 성공했나(확인 창이 이어서 다시 나누기를 걸지 정한다). */
  const run = async (cmd: "brain_method_apply" | "brain_method_undo" | "brain_preset_save" | "brain_preset_delete", args: Record<string, unknown>) => {
    setBusy(true);
    try {
      await call(cmd, { workspace_id: workspaceId, ...args });
      setPick(null);
      await Promise.all([load(), reloadFolders()]);
      return true;
    } catch {
      // silent-ok: call() 이 토스트·진단 로그를 남겼다 — 한 트랜잭션이라 아무것도 바뀌지 않았다
      return false;
    } finally {
      setBusy(false);
    }
  };
  // 방식 파일(W5) — 저장·열기 대화상자는 여기, 파일 읽기·쓰기는 Rust(themeTransfer 와 같은 모양). 가져오면 바로 그 방식 미리 보기(적용은 확인 창).
  const exportFile = async (method: string) => {
    let path: string | null = null;
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      path = await save({ defaultPath: `${(preset(method)?.name ?? method).replace(/[\/:*?"<>|]/g, "_")}.json`, filters: [{ name: t("brain.bp_preset_file"), extensions: ["json"] }] });
    } catch {
      return; // silent-ok: 대화상자를 쓸 수 없는 환경
    }
    if (!path) return;
    try {
      await call("brain_preset_export", { workspace_id: workspaceId, method, path });
      emitNotice(t("brain.bp_preset_exported"));
    } catch {
      // silent-ok: call() 이 토스트·진단 로그를 남겼다
    }
  };
  const importFile = async () => {
    let path: string | null = null;
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const picked = await open({ multiple: false, filters: [{ name: t("brain.bp_preset_file"), extensions: ["json"] }] });
      if (typeof picked === "string") path = picked;
    } catch {
      return; // silent-ok: 대화상자를 쓸 수 없는 환경
    }
    if (!path) return;
    setBusy(true);
    try {
      // callSilent: 엔진의 영어 원문 대신 번역된 이유(themeTransfer 와 같은 이유).
      const r = await callSilent<{ method: string; name: string; unmatched_folders: string[] }>("brain_preset_import", { workspace_id: workspaceId, path });
      const parts = [t("brain.bp_preset_imported", { name: r.name })];
      if (r.unmatched_folders.length) parts.push(t("brain.bp_preset_import_unmatched", { names: r.unmatched_folders.join(", ") }));
      emitNotice(parts.join(" "));
      await load();
      setBusy(false);
      await choose(r.method);
    } catch (e) {
      const msg = (e as { message?: string })?.message ?? String(e);
      emitNotice(msg.includes("brain_method_file_newer") ? t("brain.bp_preset_file_newer") : t("brain.bp_preset_file_bad"));
    } finally {
      setBusy(false);
    }
  };
  // 내 방식(W3) — 이름·「하기」 줄은 표에서, 고르기 목록 골격은 출발한 내장 방식의 것.
  // ponytail: 내 방식의 골격 이름(내가 고친 것)이 아니라 출발 방식 이름으로 보인다 — 키가 같아 바꾸기는 맞다. 이름까지 필요해지면 info 에 skel 을 싣는다.
  const preset = (id: string) => info?.presets?.find((p) => p.id === id);
  const label = (id: string) => preset(id)?.name ?? methodLabel(id);
  const name = (id: string) => preset(id)?.name ?? methodName(id);
  const use = (id: string) => (preset(id) ? preset(id)!.use || null : methodUse(id));
  return { info, current, pick, setPick, busy, keepActs, setKeepActs, choose, run, exportFile, importFile, label, name, use, skel: pick ? targetSkel(preset(pick.method)?.base ?? pick.method) : [] };
}

/** 승인 대기 모아 보기 시각(M4 `brain_review_digest_at`) — 시안의 고를 거리 그대로(아침 7시 · 오전 9시 · 밤 9시) + 끔. 그 밖의 값이면 그 값도 보인다. */
const DIGEST_TIMES = ["07:00", "09:00", "21:00"];

export function BrainUsageCard({ folders, groups, settings, reviewCount, onReview, digestAt, onDigestAt, method }: { folders: Folder[]; groups: AutomationGroup[] | null; settings: BrainSettings; reviewCount: number; onReview: () => void; digestAt: string; onDigestAt: (v: string) => void; method?: BrainMethodShown }) {
  // 2026-11-18 오너: "나는 …" 문장·읽기 줄(위키·기록은 아래 카드에 보인다)을 걷고 결과 두 줄만 — 어디에 쓰나 / 언제 무엇을 받나.
  const inbox = folders.find((f) => f.auto_role === "source");
  // 실제로 켜진 액션만 말한다(PLAN-2026-12-14 W0) — 빈 구성에서 자동 처리·정시 보고서를 약속하지 않는다. 목록을 못 읽었으면(null) 아무 말도 더하지 않는다.
  const live = groups?.filter((g) => g.enabled) ?? [];
  const reports = live.filter((g) => g.step_rows[0]?.kind === "report" && g.trigger_kind !== "manual");
  const noSchedule = groups !== null && !live.some((g) => g.trigger_kind !== "manual");
  const ctx = { folders, groups: groups ?? [], settings, presetName: () => undefined };
  const times = digestAt && !DIGEST_TIMES.includes(digestAt) ? [...DIGEST_TIMES, digestAt] : DIGEST_TIMES;
  const at = (
    <select className="fc__slot fc__slot--cond bp-at" data-testid="brain-digest-at" aria-label={t("brain.bp_appr_at")} title={t("brain.bp_appr_at")} value={digestAt} onChange={(e) => onDigestAt(e.target.value)}>
      {times.map((v) => (
        <option key={v} value={v}>
          {v}
        </option>
      ))}
      <option value="">{t("brain.bp_appr_off")}</option>
    </select>
  );
  return (
    <SettingsCard title={t("brain.bp_usage_title")} hint={t("brain.bp_usage_hint")} icon={<IconNotebookPen size={14} strokeWidth={2} />} testId="brain-usage-card">
      {/* 「브레인이 하는 일」과 같은 줄 모양(2026-11-18 오너) — [라벨 | 칩 든 문장], 칩 색·아이콘도 같은 종류 규칙(폴더 · 시점). */}
      <div className="fc__row" data-testid="brain-usage-row">
        <span className="fc__role">{t("brain.bp_use_write")}</span>
        <span className="fc__line bp-use-line">{withChip("brain.bp_use_inbox", inbox ? <span className="fc__slot fc__slot--subj">{(() => { const I = folderIconComp(inbox); return <I size={14} aria-hidden className="fc__slot-ic" />; })()}{folderDisplayName(inbox)}</span> : null)}</span>
      </div>
      <div className="fc__row" data-testid="brain-usage-row">
        <span className="fc__role">{t("brain.bp_use_get")}</span>
        <span className="fc__line bp-use-line">
          {withChip("brain.bp_use_appr", at)}
          {reviewCount > 0 && (
            <button type="button" className="chip-btn chip--warn chip--strong" data-testid="brain-usage-review" onClick={onReview}>
              {t("brain.bp_appr_pill", { n: reviewCount })}
            </button>
          )}
        </span>
      </div>
      {reports.map((g) => (
        <div className="fc__row" data-testid="brain-usage-report" key={g.id}>
          <span className="fc__role" />
          <span className="fc__line bp-use-line">{t("brain.bp_use_report", { name: g.name, when: triggerText(g, ctx) })}</span>
        </div>
      ))}
      {noSchedule && (
        <div className="fc__row" data-testid="brain-usage-none">
          <span className="fc__role" />
          <span className="fc__line bp-use-line bp-faint">{t("brain.bp_use_none")}</span>
        </div>
      )}
      {/* 하기 = 방식(프리셋)이 정한 줄(PLAN-2026-11-18-method-presets P9). 미리 보기 중이면 바꿀 방식의 줄 + 「바꾸면」(P8). */}
      {method?.use && (
        <div className={`fc__row${method.preview ? " bp-use-row--next" : ""}`} data-testid="brain-usage-do" data-method={method.id}>
          <span className="fc__role">{t("brain.bp_use_do")}</span>
          <span className="fc__line bp-use-line">
            {method.preview && <span className="bp-faint">{t("brain.bp_use_next")} </span>}
            {method.use}
          </span>
        </div>
      )}
    </SettingsCard>
  );
}

const ROLE_LABEL: Record<string, string> = {
  source: "brain.bp_role_source",
  material: "brain.bp_role_material",
  record: "brain.bp_role_record",
  wiki: "brain.bp_role_wiki",
  work: "brain.bp_role_work",
  guide: "brain.bp_role_guide",
  archive: "brain.bp_role_archive",
};

/**
 * 폴더 카드 — 받은편지함(원천) · 묶음 안 역할 폴더 · 지침이 있는 내 폴더(분류가 받는 목적지). 줄 = 폴더 │ 들어오는 것(지침 첫 줄) │ 역할.
 * ✎ = 지침 전문을 고친다(첫 줄만 고치는 칸이면 역할 지침 본문이 잘린다). 저장은 `folder_set_rules` — 낙관적, 거절되면 되돌린다(함정 9).
 */
/** 사용법 카드가 그리는 방식 — 지금(또는 미리 보는) 방식과 그 「하기」 줄. */
export type BrainMethodShown = { id: string; preview: boolean; use: string | null };

export function BrainFoldersCard({ folders, reloadFolders, workspaceId, onMethod }: { folders: Folder[]; reloadFolders: () => Promise<void>; workspaceId: string; onMethod?: (m: BrainMethodShown) => void }) {
  const m = useBrainMethod(workspaceId, reloadFolders);
  // 사용법 카드가 지금(또는 미리 보기 중인) 방식의 「하기」 줄을 그린다 — 방식 상태의 주인은 이 카드 하나.
  const shown = m.pick?.method ?? m.current;
  const shownUse = m.use(shown);
  useEffect(() => onMethod?.({ id: shown, preview: !!m.pick, use: shownUse }), [shown, m.pick, shownUse, onMethod]);
  /** 펼친 칩 — 그 아래에 설명(분류 기준) · 이름 · 권한 빼기. 한 번에 하나. */
  const [sel, setSel] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [rename, setRename] = useState<string | null>(null);
  const [local, setLocal] = useState<Record<string, string | null>>({});
  const [names, setNames] = useState<Record<string, string>>({});
  /** [+ 맡기기]로 고른, 아직 설명을 저장하지 않은 폴더 — 설명을 저장해야 브레인이 맡는다. */
  const [pending, setPending] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  /** 바꾸기 확인 창(PLAN-2026-11-18-method-presets P5) — [바꾸기]는 곧장 적용하지 않고 이 창을 연다. */
  const [confirming, setConfirming] = useState(false);
  /** 다시 나누기(W6 · P10) — 걸고 나면 진행 줄이 상태를 다시 읽게. */
  const [resortNonce, setResortNonce] = useState(0);
  const startResort = async (resume: boolean) => {
    try {
      await call("brain_resort_start", { workspace_id: workspaceId, resume });
      setResortNonce((n) => n + 1);
    } catch {
      // silent-ok: call() 이 토스트·진단 로그를 남겼다 — 방식은 이미 바뀌었고 다시 나누기만 안 걸렸다
    }
  };
  const bundle = folders.find((f) => f.brain_bundle);
  const inBundle = folders.filter((f) => bundle && f.parent_id === bundle.id);
  const inside = new Set(inBundle.flatMap((f) => [f.id, ...folders.filter((g) => g.parent_id === f.id).map((g) => g.id)]));
  const rulesOf = (f: Folder) => (f.id in local ? local[f.id] : f.rules) ?? "";
  const mine = (f: Folder) => !f.auto_role && !f.brain_bundle && !f.effective_ai_excluded && !f.ai_excluded && !inside.has(f.id);
  const sources = folders.filter((f) => f.auto_role === "source");
  const skeleton = inBundle.flatMap((f) => [f, ...folders.filter((g) => g.parent_id === f.id)]);
  const owned = folders.filter((f) => mine(f) && (rulesOf(f).trim() || f.id === pending));
  const listed = new Set([...sources, ...skeleton, ...owned].map((f) => f.id));
  // 맡길 수 있는 폴더 — 내 폴더 중 아직 없는 것(AI 제외 폴더는 뺀다: 브레인이 읽지 못한다).
  const candidates = folders.filter((f) => mine(f) && !listed.has(f.id));
  const roleKey = (f: Folder): string | null => {
    const parentRole = f.parent_id && f.parent_id !== bundle?.id ? folders.find((p) => p.id === f.parent_id)?.auto_role : null;
    return f.auto_role ? ROLE_LABEL[f.auto_role] : parentRole ? ROLE_LABEL[parentRole] : "brain.bp_role_rules";
  };
  const firstLine = (f: Folder) => {
    const r = rulesOf(f).trim();
    return (r.split("\n").find((l) => l.trim()) ?? "") || (f.auto_role === "source" ? t("brain.bp_inbox_default") : "");
  };
  const open = (f: Folder) => {
    setRename(null);
    if (sel === f.id) return setSel(null);
    setSel(f.id);
    setText(rulesOf(f));
  };
  const saveRules = async (f: Folder, next: string) => {
    if (pending === f.id) setPending(null);
    if (next === rulesOf(f)) return;
    setLocal((x) => ({ ...x, [f.id]: next }));
    try {
      await call("folder_set_rules", { id: f.id, rules: next.trim() ? next : null });
      await reloadFolders();
    } catch {
      // silent-ok: call() 이 토스트·진단 로그를 남겼다 — 화면만 되돌린다
    } finally {
      setLocal((x) => {
        const { [f.id]: _, ...rest } = x;
        return rest;
      });
    }
  };
  /** 브레인 권한 빼기 — 설명(분류 기준)을 비우면 분류가 더는 이 폴더로 보내지 않는다. 노트·폴더는 그대로, 되돌리기로 설명이 돌아온다. */
  const revoke = (f: Folder) => {
    const before = rulesOf(f);
    setSel(null);
    void saveRules(f, "");
    showUndoToast(t("brain.bp_revoked", { name: folderDisplayName(f) }), () => void saveRules({ ...f, rules: null }, before));
  };
  const commitRename = async (f: Folder, next: string) => {
    setRename(null);
    const v = next.trim();
    if (!v || v === f.name) return;
    setNames((x) => ({ ...x, [f.id]: v }));
    try {
      await call("folder_rename", { id: f.id, name: v });
      await reloadFolders();
    } catch {
      // silent-ok: call() 이 토스트·진단 로그를 남겼다 — 이름을 되돌린다
    } finally {
      setNames((x) => {
        const { [f.id]: _, ...rest } = x;
        return rest;
      });
    }
  };

  const chip = (f: Folder) => {
    const I = folderIconComp(f);
    const mapRow = m.pick?.rows.find((r) => r.folder_id === f.id);
    const desc = firstLine(f);
    return (
      <span className="bp-fchip-wrap" key={f.id}>
        <button type="button" className={`fc__slot fc__slot--subj bp-fchip${sel === f.id ? " bp-fchip--on" : ""}${desc ? "" : " bp-fchip--bare"}`} data-testid="brain-folder-row" data-folder={f.id} aria-expanded={sel === f.id} title={desc || t("brain.bp_empty_desc")} onClick={() => open(f)}>
          <I size={14} aria-hidden className="fc__slot-ic" />
          {names[f.id] ?? folderDisplayName(f)}
        </button>
        {mapRow && m.pick && (
          <span className="bp-fmap" data-testid="brain-method-map-row">
            →
            {mapRow.fixed ? (
              <b>{m.skel.find((x) => x[0] === mapRow.suggested)?.[1] ?? mapRow.name}</b>
            ) : (
              <select className="bp-fmap-sel" aria-label={mapRow.name} value={m.pick.map[f.id]} onChange={(e) => m.setPick({ ...m.pick!, map: { ...m.pick!.map, [f.id]: e.target.value } })}>
                {m.skel
                  .filter((x) => !["wiki", "guide"].includes(x[2]) && x[0] !== "r")
                  .map((x) => (
                    <option key={x[0]} value={x[0]}>
                      {x[1]}
                    </option>
                  ))}
                <option value="archive">{t("brain.bp_switch_archive")}</option>
              </select>
            )}
          </span>
        )}
      </span>
    );
  };
  const selected = folders.find((f) => f.id === sel);
  const panel = selected && (
    <div className="bp-fpanel" data-testid="brain-folder-panel" data-folder={selected.id}>
      <div className="bp-fpanel-head">
        {rename !== null ? (
          <input className="field bp-rename" data-testid="brain-folder-rename" aria-label={t("brain.bp_rename")} value={rename} autoFocus onChange={(e) => setRename(e.target.value)} onBlur={() => void commitRename(selected, rename)} onKeyDown={(e) => (e.key === "Enter" ? e.currentTarget.blur() : e.key === "Escape" ? setRename(null) : undefined)} />
        ) : (
          <button type="button" className="bp-fpanel-name" title={t("brain.bp_rename_hint")} onClick={() => setRename(names[selected.id] ?? selected.name)}>
            {names[selected.id] ?? selected.name} <IconEdit size={12} aria-hidden />
          </button>
        )}
        <span className="bp-frole">{t(roleKey(selected) ?? "brain.bp_role_rules")}</span>
      </div>
      <textarea className="field" data-testid="brain-folder-rules" rows={Math.min(8, Math.max(3, text.split("\n").length + 1))} value={text} placeholder={t("brain.bp_rules_placeholder")} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setSel(null)} />
      <span className="bp-factions">
        <button
          type="button"
          className="btn btn--sm btn-primary"
          data-testid="brain-folder-save"
          onClick={() => {
            setSel(null);
            void saveRules(selected, text);
          }}
        >
          {t("common.save")}
        </button>
        <button
          type="button"
          className="btn btn--sm"
          onClick={() => {
            setSel(null);
            if (pending === selected.id) setPending(null);
          }}
        >
          {t("common.cancel")}
        </button>
        {mine(selected) && rulesOf(selected).trim() && (
          <button type="button" className="btn btn--sm bp-revoke" data-testid="brain-folder-revoke" title={t("brain.bp_revoke")} onClick={() => revoke(selected)}>
            {t("brain.bp_revoke_short")}
          </button>
        )}
      </span>
    </div>
  );
  const group = (label: string, items: Folder[], extra?: ReactNode) =>
    items.length || extra ? (
      <>
        <div className="fc__row bp-fgroup">
          <span className="fc__role">{label}</span>
          <span className="fc__line">
            {items.map(chip)}
            {extra}
          </span>
        </div>
        {selected && items.some((f) => f.id === selected.id) && panel}
      </>
    ) : null;
  const pick = m.pick;
  const used = new Set(pick ? Object.values(pick.map) : []);
  const fresh = pick ? m.skel.filter((x) => !used.has(x[0]) && !pick.rows.some((r) => r.fixed && r.suggested === x[0])) : [];
  const addBtn = (
    <span className="bp-add">
      <button type="button" className="fc__ibtn bp-add-btn" data-testid="brain-folders-grant" aria-expanded={adding} disabled={!candidates.length} title={candidates.length ? undefined : t("brain.bp_add_none")} onClick={() => setAdding((v) => !v)}>
        {t("brain.bp_add")}
      </button>
      {adding && (
        <div className="overlay bp-add-menu" data-testid="brain-folders-grant-menu">
          {candidates.map((f) => (
            <button
              key={f.id}
              type="button"
              className="bp-add-item"
              onClick={() => {
                setAdding(false);
                setPending(f.id);
                setSel(f.id);
                setText("");
              }}
            >
              <IconFolder size={12} aria-hidden /> {folderDisplayName(f)}
            </button>
          ))}
        </div>
      )}
    </span>
  );
  return (
    <SettingsCard title={t("brain.bp_folders_title")} hint={t("brain.bp_folders_hint")} icon={<IconFolder size={14} strokeWidth={2} />} testId="brain-folders-card">
      {/* 칩 묶음(2026-11-18 오너) — 방식 · 입구 · 묶음 골격 · 내 폴더가 각각 한 줄. 칩을 누르면 바로 아래에 설명(분류 기준)·이름·권한. 방식을 고르면 칩 옆에 갈 자리. */}
      <div className="fc__row bp-fgroup">
        <span className="fc__role">{t("brain.bp_method_label")}</span>
        {/* 앱의 유일한 세그먼트(공용 SegmentedControl, 트레이 — 고른 칸 뒤로 표시가 미끄러진다). 2026-11-18 오너: 칩이 너무 없어 보였다. */}
        <SegmentedControl
          className="bp-method-seg"
          compact
          testId="brain-method"
          ariaLabel={t("brain.bp_method_label")}
          value={m.pick?.method ?? m.current}
          onChange={(id) => void m.choose(id)}
          options={[...METHOD_IDS, ...(m.info?.presets?.map((p) => p.id) ?? [])].map((id) => ({ value: id, label: m.name(id), title: m.label(id), disabled: m.busy || !m.info }))}
        />
      </div>
      {pick && (
        <p className="bp-faint bp-switch-hint" data-testid="brain-method-switch">
          {pick.method === m.current ? t("brain.bp_switch_hint_reapply", { to: m.name(pick.method) }) : t("brain.bp_switch_hint", { from: m.label(m.current), to: m.name(pick.method) })}
        </p>
      )}
      {/* 업데이트 있음(P3) — 내장 방식의 새 판. 자동 적용 없음, [다시 적용] = 같은 방식의 미리 보기 → 확인 창. */}
      {!pick && m.info?.update != null && (
        <div className="bp-switch-foot" data-testid="brain-method-update">
          <span className="bp-faint">{t("brain.bp_update_label", { name: m.name(m.current), v: m.info.update })}</span>
          <button type="button" className="btn btn--sm" data-testid="brain-method-reapply" disabled={m.busy} onClick={() => void m.choose(m.current)}>
            {t("brain.bp_update_reapply")}
          </button>
        </div>
      )}
      {/* 내 방식(PLAN-2026-11-18-method-presets P4) — 내장이면 [복제해서 고치기], 내 방식이면 [지금 구성을 방식으로 저장]. 구조는 그대로, 방식 id 만 바뀐다. 기본은 담지 않는다(엔진 brain_preset_basic). */}
      {!pick && m.info && (
        <div className="bp-switch-foot">
          {m.current === "basic" ? null : m.current.startsWith("user:") ? (
            <>
            <button type="button" className="btn btn--sm" data-testid="brain-preset-save" disabled={m.busy} title={t("brain.bp_preset_save_hint")} onClick={() => void m.run("brain_preset_save", {})}>
              {t("brain.bp_preset_save")}
            </button>
            <button type="button" className="btn btn--sm" data-testid="brain-preset-export" disabled={m.busy} onClick={() => void m.exportFile(m.current)}>
              {t("brain.bp_preset_export")}
            </button>
            </>
          ) : (
            <button type="button" className="btn btn--sm" data-testid="brain-preset-clone" disabled={m.busy} title={t("brain.bp_preset_clone_hint")} onClick={() => void m.run("brain_preset_save", { use_line: methodUse(m.current) })}>
              {t("brain.bp_preset_clone")}
            </button>
          )}
          <button type="button" className="btn btn--sm" data-testid="brain-preset-import" disabled={m.busy} onClick={() => void m.importFile()}>
            {t("brain.bp_preset_import")}
          </button>
        </div>
      )}
      {group(t("brain.bp_grp_entry"), sources)}
      {group(
        bundle?.name ?? t("brain.bp_grp_bundle"),
        skeleton,
        fresh.map((x) => (
          <span key={`new-${x[0]}`} className="fc__slot fc__slot--empty bp-fchip" data-testid="brain-method-new-row" title={t("brain.bp_switch_new")}>
            + {x[1]}
          </span>
        )),
      )}
      {group(t("brain.bp_grp_mine"), owned, addBtn)}
      {pick && (
        <div className="bp-switch-foot">
          <label className="bp-keep">
            <input type="checkbox" data-testid="brain-method-keep-acts" checked={m.keepActs} onChange={(e) => m.setKeepActs(e.target.checked)} /> {t("brain.bp_switch_keep_acts")}
          </label>
          <span className="bp-factions">
            <button type="button" className="btn btn--sm btn-primary" data-testid="brain-method-apply" disabled={m.busy} onClick={() => setConfirming(true)}>
              {t("brain.bp_switch_apply")}
            </button>
            <button type="button" className="btn btn--sm" disabled={m.busy} onClick={() => m.setPick(null)}>
              {t("common.cancel")}
            </button>
            {pick.method.startsWith("user:") && (
              <button type="button" className="btn btn--sm" data-testid="brain-preset-delete" disabled={m.busy || pick.method === m.info?.undo} onClick={() => void m.run("brain_preset_delete", { method: pick.method })}>
                {t("brain.bp_preset_delete")}
              </button>
            )}
            {pick.method.startsWith("user:") && (
              <button type="button" className="btn btn--sm" data-testid="brain-preset-export-pick" disabled={m.busy} onClick={() => void m.exportFile(pick.method)}>
                {t("brain.bp_preset_export")}
              </button>
            )}
          </span>
        </div>
      )}
      {pick && confirming && (
        <MethodSwitchConfirm
          to={m.name(pick.method)}
          reapply={pick.method === m.current}
          pick={pick}
          freshCount={fresh.length}
          keepActs={m.keepActs}
          busy={m.busy}
          onNow={async (resort) => {
            const ok = await m.run("brain_method_apply", { method: pick.method, map: pick.map, keep_acts: m.keepActs });
            setConfirming(false);
            if (ok && resort) await startResort(false);
          }}
          onLater={() => setConfirming(false)}
          onCancel={() => {
            setConfirming(false);
            m.setPick(null);
          }}
        />
      )}
      <ResortLine workspaceId={workspaceId} nonce={resortNonce} onResume={() => void startResort(true)} />
      {!pick && m.info?.undo && (
        <div className="bp-switch-foot">
          <span className="bp-faint">{t("brain.bp_switch_undo_label", { from: m.label(m.info.undo) })}</span>
          <button type="button" className="btn btn--sm" data-testid="brain-method-undo" disabled={m.busy} onClick={() => void m.run("brain_method_undo", {})}>
            {t("brain.bp_switch_undo")}
          </button>
        </div>
      )}
    </SettingsCard>
  );
}

/**
 * 방식 바꾸기 확인 창(PLAN-2026-11-18-method-presets §4·P5) — 바뀌는 것 · 바뀌지 않는 것 · 주의를 먼저 보이고 지금 할지 묻는다.
 * 구조를 바꾸는 일이라 되돌리기가 있어도 오류 가능성을 말한다. [나중에] = 미리 보기는 둔 채 닫기, [취소] = 미리 보기도 닫기.
 */
function MethodSwitchConfirm({ to, reapply, pick, freshCount, keepActs, busy, onNow, onLater, onCancel }: {
  to: string;
  reapply?: boolean;
  pick: { rows: BrainMethodMapRow[]; map: Record<string, string>; cards: Omit<BrainMethodPreview, "rows"> };
  freshCount: number;
  keepActs: boolean;
  busy: boolean;
  onNow: (resort: boolean) => void | Promise<void>;
  onLater: () => void;
  onCancel: () => void;
}) {
  const [resort, setResort] = useState(false);
  const targets = pick.rows.map((r) => pick.map[r.folder_id] ?? r.suggested);
  const archived = targets.filter((k) => k === "archive").length;
  const moved = pick.rows.filter((r) => { const k = pick.map[r.folder_id] ?? r.suggested; return k !== "archive" && k !== r.key; }).length;
  // 같은 자리로 짝지은 옛 폴더가 둘 이상이면 나머지 폴더의 노트가 그 폴더로 간다(apply ③) — "노트는 안 옮긴다"고 거짓말하지 않는다.
  const per = new Map<string, number>();
  for (const k of targets) if (k !== "archive") per.set(k, (per.get(k) ?? 0) + 1);
  const merged = [...per.values()].reduce((a, n) => a + Math.max(0, n - 1), 0);
  const { cards_new, cards_stop, cards_keep } = pick.cards;
  const names = (xs: string[]) => (xs.length ? <span className="bp-faint"> — {xs.join(" · ")}</span> : null);
  return (
    <ModalShell
      title={reapply ? t("brain.bp_sw_title_reapply", { to }) : t("brain.bp_sw_title", { to })}
      onClose={onLater}
      busy={busy}
      width={520}
      footer={
        <>
          <button type="button" className="btn" data-testid="brain-method-confirm-cancel" disabled={busy} onClick={onCancel}>
            {t("common.cancel")}
          </button>
          <button type="button" className="btn" data-testid="brain-method-confirm-later" disabled={busy} onClick={onLater}>
            {t("brain.bp_sw_later")}
          </button>
          <button type="button" className="btn btn-primary" data-testid="brain-method-confirm-now" disabled={busy} onClick={() => void onNow(resort)}>
            {t("brain.bp_sw_now")}
          </button>
        </>
      }
    >
      <div className="bp-sw" data-testid="brain-method-confirm">
        <div className="bp-sw-row">
          <span className="fc__role">{t("brain.bp_sw_changes")}</span>
          <ul className="bp-sw-list">
            <li data-testid="brain-method-confirm-folders">{t("brain.bp_sw_folders", { n: freshCount, m: moved, a: archived })}</li>
            <li data-testid="brain-method-confirm-cards">
              {t("brain.bp_sw_cards_new", { n: cards_new.length })}
              {names(cards_new)}
            </li>
            <li>
              {t("brain.bp_sw_cards_stop", { n: cards_stop.length })}
              {names(cards_stop)}
            </li>
          </ul>
        </div>
        <div className="bp-sw-row">
          <span className="fc__role">{t("brain.bp_sw_same")}</span>
          <ul className="bp-sw-list">
            <li data-testid="brain-method-confirm-notes">{merged > 0 ? t("brain.bp_sw_notes_merge", { n: merged }) : resort ? t("brain.bp_sw_notes_resort") : t("brain.bp_sw_notes")}</li>
            <li>{t("brain.bp_sw_mine")}</li>
            {keepActs && <li>{t("brain.bp_sw_acts")}</li>}
            {cards_keep.length > 0 && (
              <li>
                {t("brain.bp_sw_cards_keep", { n: cards_keep.length })}
                {names(cards_keep)}
              </li>
            )}
          </ul>
        </div>
        <div className="bp-sw-row bp-sw-warn" data-testid="brain-method-confirm-warn">
          <span className="fc__role">{t("brain.bp_sw_warn_title")}</span>
          <ul className="bp-sw-list">
            <li>{t("brain.bp_sw_warn")}</li>
            <li>{t("brain.bp_sw_warn_undo")}</li>
            <li>{t("brain.bp_sw_warn_atomic")}</li>
          </ul>
        </div>
        <label className="bp-sw-row" data-testid="brain-method-confirm-resort">
          <input type="checkbox" checked={resort} disabled={busy} onChange={(e) => setResort(e.target.checked)} />
          <span>
            {t("brain.bp_sw_resort")}
            <span className="bp-faint"> — {t("brain.bp_sw_resort_cost")}</span>
          </span>
        </label>
      </div>
    </ModalShell>
  );
}

/**
 * 기존 노트 다시 나누기 진행 줄(PLAN-2026-11-18-method-presets W6 · P10) — 도는 동안 본 수/전체와 [중지], 멈췄거나 하루 상한에 닿아 남았으면 [이어서].
 * 끝나면 알림 한 번(옮긴 수 — 되돌리기는 실행 기록에서). 상태는 엔진 메모리 + 마지막 실행 기록(`brain_resort_status`)이라 다시 열어도 같다.
 * ponytail: 도는 동안 2초 폴링 — 진행 이벤트를 따로 두지 않는다(창을 다시 열어도 같은 길).
 */
function ResortLine({ workspaceId, nonce, onResume }: { workspaceId: string; nonce: number; onResume: () => void }) {
  const [st, setSt] = useState<BrainResortStatusOutput | null>(null);
  const [stopping, setStopping] = useState(false);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let wasRunning = false;
    const tick = async () => {
      try {
        const s = await callSilent<BrainResortStatusOutput>("brain_resort_status", { workspace_id: workspaceId });
        if (!alive) return;
        setSt(s);
        if (wasRunning && !s.running && s.last) emitNotice(t("brain.bp_resort_done", { n: s.last.moved }));
        wasRunning = !!s.running;
        if (s.running) timer = setTimeout(() => void tick(), 2000);
        else setStopping(false);
      } catch {
        // silent-ok: callSilent 가 진단 로그를 남겼다 — 줄을 그리지 않는다
      }
    };
    void tick();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [workspaceId, nonce]);
  const stop = async () => {
    setStopping(true);
    try {
      await call("brain_resort_stop", { workspace_id: workspaceId });
    } catch {
      setStopping(false); // call() 이 토스트를 띄웠다 — 버튼을 되살린다
    }
  };
  if (st?.running) {
    const { done, total } = st.running;
    return (
      <div className="bp-switch-foot" data-testid="brain-resort-running">
        <span className="bp-faint">{t("brain.bp_resort_running", { done, total })}</span>
        <button type="button" className="btn btn--sm" data-testid="brain-resort-stop" disabled={stopping} onClick={() => void stop()}>
          {t("brain.bp_resort_stop")}
        </button>
      </div>
    );
  }
  const last = st?.last;
  if (!last || last.left <= 0) return null;
  return (
    <div className="bp-switch-foot" data-testid="brain-resort-left">
      <span className="bp-faint">{last.cap_reached
          ? t("brain.bp_resort_cap", { n: last.moved, left: last.left })
          : last.stopped
            ? t("brain.bp_resort_left", { n: last.moved, left: last.left })
            : t("brain.bp_resort_unsorted", { n: last.moved, left: last.left })}</span>
      <button type="button" className="btn btn--sm" data-testid="brain-resort-resume" onClick={onResume}>
        {t("brain.bp_resort_resume")}
      </button>
    </div>
  );
}
