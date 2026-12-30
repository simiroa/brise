/**
 * 액션 카드 틀 편집기(PLAN-2026-11-17-card-frame K3, 오너 A안) — 머리 = 언제, 줄마다 [어디의][무엇을][어떻게 → 어디에] + AI에게 덧붙일 말, 끝 = 알림.
 * 칸은 모두 같은 `Slot` 하나 + 같은 `FrameMenu` 하나 — ⌫ · 포커스 · 키가 모든 칸에서 같다(예전엔 칩·글·메뉴 세 길이었다).
 * - 클릭 / Enter = 메뉴, ←→ = 칸 이동. ⌫·Delete: 1번 = 메뉴 + "한 번 더 누르면 비워요", 2번(메뉴 안) = 칸 비움(동사 칸이면 그 행동 지우기 + 되돌리기), 빈 칸에서 = 앞/뒤 칸.
 * - 메뉴 안의 키는 메뉴만 받는다(stopPropagation) — 비운 뒤 칸으로 돌아온 포커스가 같은 ⌫ 를 또 받지 않는다.
 * - 메뉴는 칸 열쇠(글자)로 마운트된다 — 네모(여러 개)는 값만 바꾸고 다시 마운트하지 않는다(깜박임 없음).
 * 저장 = 칸을 바꿀 때마다 바뀐 칸만 `automation_card_save_frame`(낙관적 — 거절되면 앞 틀로 되돌리고 그 칸 아래 한 줄). 줄줄이(앞 저장이 끝난 뒤).
 * 문장은 칸에서 매번 만들어 위에 보이기만 한다(F1). 자유 글은 행동마다 "AI에게 덧붙일 말" 한 칸(F3).
 */
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState, type KeyboardEvent as RKeyboardEvent } from "react";
import { t } from "../../i18n/t";
import type { AutomationGroup, Folder } from "../../lib/commands.gen";
import { frameSentence, frameSlots, GAP, isEmpty, isRequired, menuOf, missingSlots, newStep, placeholder, slotLabel, stepSlots, type FrameCtx, type MenuSpec } from "./frameModel";
import { useFrameEdit } from "./useFrameEdit";
import { GuidePicker } from "./GuidePicker";
import { IconBell, IconChat, IconCheck, IconClock, IconEdit, IconEyeOff, IconFolder, IconHistory, IconNewspaper, IconNote, IconSparkles, IconTag, IconTriangleAlert, type IconProps } from "../icons";
import { folderIconComp } from "../../lib/noteIcons";
import type { ComponentType } from "react";

export interface FrameCardHandle {
  /** 검사 목록 줄 번호 → 그 칸(1 = 조건, i+2 = i번째 행동, 끝 = 알림). */
  focusLine: (n: number) => void;
}

interface Props {
  group: AutomationGroup;
  groups: AutomationGroup[];
  folders: Folder[];
  statusName?: (key: string) => string;
  /** 저장이 끝나면(성공) — 다시 읽기 · 검사 필요 표시. */
  onSaved: () => Promise<void>;
  /** 저장된 행동 지우기(지연 커밋 + 되돌리기) — 되돌리면 `restore`. */
  onRemoveStep: (id: string, restore: () => void) => void;
  onMoveStep: (id: string, dir: -1 | 1) => void;
  onGear: (stepId: string) => void;
  workspaceId: string;
  /** 설명 칸 [AI로 만들기] — 시작 글 · 쓴 글로 다시 짓기(돌려준 글 = 알릴 말). */
  compose?: { seed: () => string; run: (text: string) => Promise<string | null> };
  /** 카드의 지침 문서(그룹 규칙 `guide_notes` + 옛 단계 칸) — 설명 바로 아래 한 줄. */
  guides?: { value: string[]; onChange: (ids: string[]) => void };
  /** 서버 검사가 문제를 단 행동 id — 그 행동만 붉게. */
  badSteps?: ReadonlySet<string>;
}

/**
 * 칩 색 = 값의 종류(2026-11-18 오너: 같은 Culture 인데 칸마다 색이 달라 읽히지 않았다) — 폴더는 어느 칸이든 폴더 색,
 * 노트(무엇을·앞 줄 결과) · 동작(동사·앞 액션) · 노트 칸(태그·상태) · 시점 · 끝나면 각각 한 색.
 */
const KIND_CLASS: Record<string, string> = { folder: "fc__slot--subj", note: "fc__slot--what", time: "fc__slot--cond", act: "fc__slot--act", field: "fc__slot--field", out: "fc__slot--out" };
const kindOf = (key: string, f: { steps: { input: string }[] }): string => {
  if (key === "notify") return "out";
  if (key === "when.folder") return "folder";
  if (key === "when.after") return "act";
  if (key.startsWith("when.")) return "time";
  const m = /^s(\d+)\.(\w+)$/.exec(key);
  const part = m?.[2] ?? "";
  if (part === "subj") return f.steps[Number(m![1])]?.input === "prev" ? "note" : "folder";
  return ({ what: "note", verb: "act", dest: "folder", fields: "field" } as Record<string, string>)[part] ?? "";
};

export const FrameCard = forwardRef<FrameCardHandle, Props>(function FrameCard(p, ref) {
  const { group } = p;
  const ctx: FrameCtx = useMemo(() => ({ group, groups: p.groups, folders: p.folders, statusName: p.statusName }), [group, p.groups, p.folders, p.statusName]);
  const { frame, note, errors, choose, clear, addDraft } = useFrameEdit(group, { onSaved: p.onSaved, onRemoveStep: p.onRemoveStep });
  const [open, setOpen] = useState<{ key: string; armed: boolean } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [composing, setComposing] = useState<string | null>(null);
  const [composeBusy, setComposeBusy] = useState(false);
  const [composeMsg, setComposeMsg] = useState<string | null>(null);
  const runCompose = async () => {
    if (!p.compose || composing === null) return;
    setComposeBusy(true);
    const msg = await p.compose.run(composing);
    setComposeBusy(false);
    setComposeMsg(msg);
    if (msg !== t("roles.compose_failed")) setComposing(null);
  };
  const slots = useMemo(() => frameSlots(frame), [frame]);
  const missing = useMemo(() => missingSlots(frame), [frame]);

  const focusSlot = (key: string) =>
    requestAnimationFrame(() => {
      // 한 프레임 사이에 메뉴가 다시 열렸으면 포커스는 그 메뉴 것이다 — 빼앗으면 Esc·방향키가 죽는다.
      if (rootRef.current?.querySelector(".fc__menu")) return;
      rootRef.current?.querySelector<HTMLElement>(`[data-slot="${key}"]`)?.focus();
    });
  const moveFocus = (key: string, d: number) => {
    const j = slots.indexOf(key) + d;
    if (j >= 0 && j < slots.length) focusSlot(slots[j]);
  };

  useImperativeHandle(ref, () => ({
    focusLine: (n: number) => {
      const i = n - 2;
      const target = n === 1 ? "when.kind" : i >= 0 && i < frame.steps.length ? (stepSlots(frame.steps[i], i).find((k) => isRequired(frame, k) && isEmpty(frame, k)) ?? `s${i}.verb`) : "notify";
      focusSlot(target);
    },
  }));

  const onPick = (key: string, v: string, toggleMode: boolean) => {
    choose(key, v, toggleMode, ctx);
    if (!toggleMode) {
      setOpen(null);
      focusSlot(key);
    }
  };

  const onClear = (key: string) => {
    setOpen(null);
    focusSlot(clear(key) ? "notify" : key);
  };

  const onSlotKey = (key: string, e: RKeyboardEvent) => {
    if (e.key === "Backspace" || e.key === "Delete") {
      e.preventDefault();
      if (isEmpty(frame, key) && !key.endsWith(".verb")) moveFocus(key, e.key === "Delete" ? 1 : -1);
      else if (menuOf(frame, key, ctx)) setOpen({ key, armed: true });
    } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      moveFocus(key, e.key === "ArrowRight" ? 1 : -1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (menuOf(frame, key, ctx)) setOpen({ key, armed: false });
    }
  };

  const addStep = () => {
    const i = frame.steps.length;
    addDraft(newStep());
    setOpen({ key: `s${i}.verb`, armed: false });
  };

  /** 칩 앞 아이콘(2026-11-18 오너) — 폴더는 그 폴더에 설정된 아이콘(없으면 역할·기본 폴더), 노트는 노트 하나로 통일, 끝나면은 채널마다. */
  const slotIcon = (key: string): ComponentType<IconProps> | null => {
    const kind = kindOf(key, frame);
    if (kind === "folder") {
      const m = /^s(\d+)\.(subj|dest)$/.exec(key);
      const st = m ? frame.steps[Number(m[1])] : undefined;
      const refs = key === "when.folder" ? (frame.when.folder ? [`f:${frame.when.folder}`] : []) : m?.[2] === "dest" ? (st?.dests ?? []) : (st?.folders ?? []);
      const one = refs.length === 1 && refs[0].startsWith("f:") ? p.folders.find((f) => f.id === refs[0].slice(2)) : undefined;
      return one ? folderIconComp(one) : IconFolder;
    }
    if (kind === "note") return IconNote;
    if (kind === "field") return IconTag;
    if (kind === "time") return IconClock;
    if (kind === "act") return key === "when.after" ? IconHistory : IconSparkles;
    if (kind === "out") return ({ chat: IconChat, report: IconNewspaper, approve: IconCheck, fail: IconTriangleAlert, silent: IconEyeOff } as Record<string, ComponentType<IconProps>>)[frame.notify] ?? IconBell;
    return null;
  };

  const slot = (key: string) => {
    const label = slotLabel(frame, key, ctx);
    const Icon = slotIcon(key);
    const empty = isEmpty(frame, key);
    const req = empty && isRequired(frame, key);
    const menu = open?.key === key ? menuOf(frame, key, ctx) : null;
    const lockedSlot = !menuOf(frame, key, ctx);
    return (
      <span className="fc__slotwrap" key={key}>
        <button
          type="button"
          className={`fc__slot ${KIND_CLASS[kindOf(key, frame)] ?? ""}${empty ? " fc__slot--empty" : ""}${req ? " fc__slot--need" : ""}${open?.key === key && open.armed ? " fc__slot--armed" : ""}${errors[key] ? " fc__slot--bad" : ""}`}
          data-slot={key}
          data-testid="frame-slot"
          aria-haspopup={lockedSlot ? undefined : "menu"}
          aria-expanded={open?.key === key || undefined}
          aria-disabled={lockedSlot || undefined}
          onClick={() => !lockedSlot && setOpen(open?.key === key ? null : { key, armed: false })}
          onKeyDown={(e) => onSlotKey(key, e)}
        >
          {Icon && <Icon size={14} aria-hidden className="fc__slot-ic" />}
          {label ?? placeholder(frame, key)}
        </button>
        {menu && <FrameMenu key={key} slotKey={key} spec={menu} armed={!!open?.armed} stepVerb={key.endsWith(".verb")} onPick={onPick} onClear={onClear} onClose={(back) => { setOpen(null); if (back) focusSlot(key); }} onTab={(d) => { setOpen(null); moveFocus(key, d); }} />}
      </span>
    );
  };

  const sentence = frameSentence(frame, ctx);
  const errLine = (keys: string[]) => {
    const msg = keys.map((k) => errors[k]).find(Boolean);
    return msg ? (
      <div className="fc__err" role="alert" data-testid="frame-error">
        {msg}
      </div>
    ) : null;
  };

  return (
    <div className="fc" ref={rootRef} data-testid="frame-card">
      {/* 설명 = 칸을 읽어 주는 글. [AI로 만들기]를 누를 때만 글이 입력이 된다 — 적용하면 칸이 기준, 설명은 다시 칸을 읽는다. */}
      {composing !== null ? (
        <div className="fc__compose" data-testid="frame-compose">
          <textarea className="field" data-testid="frame-compose-text" rows={Math.min(10, Math.max(4, composing.split("\n").length + 1))} value={composing} autoFocus disabled={composeBusy} onChange={(e) => setComposing(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setComposing(null)} />
          <span className="ac__faint">{t("roles.compose_hint")}</span>
          <span className="fc__compose-act">
            <button type="button" className="btn btn--sm btn-primary" data-testid="frame-compose-go" disabled={composeBusy || !composing.trim()} onClick={() => void runCompose()}>
              {composeBusy ? t("roles.compose_busy") : t("roles.compose_go")}
            </button>
            <button type="button" className="btn btn--sm" disabled={composeBusy} onClick={() => setComposing(null)}>
              {t("common.cancel")}
            </button>
          </span>
        </div>
      ) : (
        <p className="fc__reading" data-testid="frame-sentence">
          {sentence.split(GAP).map((part, i) => (
            <span key={i}>
              {i > 0 && <span className="fc__gap">{GAP}</span>}
              {part}
            </span>
          ))}
          {p.compose && (
            <button type="button" className="fc__ai" data-testid="frame-compose-open" onClick={() => setComposing(p.compose!.seed())}>
              <IconSparkles size={12} aria-hidden />
              {t("roles.compose_btn")}
            </button>
          )}
          {missing.length > 0 && (
            <span className="fc__badge" data-testid="frame-missing">
              {t("roles.fr_missing", { n: missing.length })}
            </span>
          )}
        </p>
      )}
      {composeMsg && (
        <div className="fc__note" role="status" data-testid="frame-compose-msg">
          {composeMsg}
        </div>
      )}
      {p.guides && <GuidePicker value={p.guides.value} folders={p.folders} workspaceId={p.workspaceId} onChange={p.guides.onChange} />}
      {/* 세로 배치(2026-11-18 오너): 라벨 한 줄 위, 칸은 그 아래 — 지침 문서 / 조건 / 행동 N / 완료 시. */}
      <div className="fc__row" data-testid="frame-row-when">
        <span className="fc__role">{t("roles.fr_when")}</span>
        <div className="fc__line">
          {slots.filter((k) => k.startsWith("when.")).map(slot)}
          {errLine(slots.filter((k) => k.startsWith("when.")))}
        </div>
      </div>
      <div className="fc__steps" data-testid="frame-row-steps">
          {frame.steps.map((s, i) => {
            // 한 줄 = [어디의] 의 [무엇을] 를 [어떻게] → [어디에·채울 칸].
            const ks = stepSlots(s, i);
            const subj = ks.find((k) => k.endsWith(".subj"));
            const what = ks.find((k) => k.endsWith(".what"));
            const rest = ks.filter((k) => k !== subj && k !== what);
            const saved = s.id ? group.step_rows.findIndex((r) => r.id === s.id) : -1;
            return (
              <div className={`fc__step${s.id && p.badSteps?.has(s.id) ? " fc__step--bad" : ""}`} key={s.id || `draft-${i}`} data-testid="frame-step" data-step-id={s.id || undefined} data-bad={(s.id && p.badSteps?.has(s.id)) || undefined}>
                <span className="fc__role">{t("roles.fr_step_n", { n: i + 1 })}</span>
                <div className="fc__line">
                  {subj && slot(subj)}
                  {subj && what && <span className="fc__tx">{t("roles.fr_of")}</span>}
                  {what && slot(what)}
                  {(subj || what) && t("roles.fr_obj") && <span className="fc__tx">{t("roles.fr_obj")}</span>}
                  {rest.map((k, j) => (
                    <span key={k} className="fc__seg">
                      {j > 0 && <span className="fc__tx">{t("roles.fr_arrow")}</span>}
                      {slot(k)}
                    </span>
                  ))}
                </div>
                {/* 이동 · 고치기 · 지우기 — 아이콘만(2026-11-18 오너). 지우기는 동사 칸 ⌫⌫ 와 같은 길(저장된 행동 = 지연 지우기 + 되돌리기). */}
                <span className="fc__tools">
                  {saved >= 0 && (
                    <>
                      <button type="button" className="fc__ibtn" data-testid="frame-step-up" aria-label={t("roles.line_up")} title={t("roles.line_up")} disabled={saved === 0} onClick={() => p.onMoveStep(s.id, -1)}>
                        ↑
                      </button>
                      <button type="button" className="fc__ibtn" data-testid="frame-step-down" aria-label={t("roles.line_down")} title={t("roles.line_down")} disabled={saved === group.step_rows.length - 1} onClick={() => p.onMoveStep(s.id, 1)}>
                        ↓
                      </button>
                      <button type="button" className="fc__ibtn" data-testid="frame-step-gear" aria-label={t("roles.line_gear")} title={t("roles.line_gear")} onClick={() => p.onGear(s.id)}>
                        <IconEdit size={13} aria-hidden />
                      </button>
                    </>
                  )}
                  <button type="button" className="fc__ibtn fc__ibtn--del" data-testid="frame-step-remove" aria-label={t("roles.fr_step_remove")} title={t("roles.fr_step_remove")} onClick={() => clear(`s${i}.verb`)}>
                    ✕
                  </button>
                </span>
                {errLine(ks)}
              </div>
            );
          })}
        <button type="button" className="fc__add" data-testid="frame-add-step" onClick={addStep}>
          {t("roles.fr_add_step")}
        </button>
      </div>
      {slots.includes("notify") && (
        <div className="fc__row" data-testid="frame-row-notify">
          <span className="fc__role">{t("roles.fr_notify")}</span>
          <div className="fc__line">
            {slot("notify")}
            {errLine(["notify"])}
          </div>
        </div>
      )}
      {note && (
        <div className="fc__note" role="status" data-testid="frame-note">
          {note}
        </div>
      )}
    </div>
  );
});

/**
 * 칸 메뉴 하나 — 모든 칸이 같은 것. 키는 메뉴만 받는다. 여러 개: 네모 = 더하기/빼기(메뉴 그대로) · 이름 = 그것만 · Space = 네모 · Enter = 이름.
 * 부모가 `key={칸 열쇠}` 로 마운트한다 — 값이 바뀌어도(네모) 같은 열쇠라 다시 마운트되지 않고 ✓ 만 바뀐다.
 */
export function FrameMenu({ slotKey, spec, armed, stepVerb, onPick, onClear, onClose, onTab }: { slotKey: string; spec: MenuSpec; armed: boolean; stepVerb: boolean; onPick: (key: string, v: string, toggle: boolean) => void; onClear: (key: string) => void; onClose: (focusBack: boolean) => void; onTab: (d: number) => void }) {
  const el = useRef<HTMLDivElement>(null);
  const items = spec.groups.flatMap((g) => g.items);
  useEffect(() => {
    const first = el.current?.querySelector<HTMLElement>(".fc__mi--on") ?? el.current?.querySelector<HTMLElement>(".fc__mi");
    first?.focus();
    const away = (e: MouseEvent) => {
      if (!el.current?.contains(e.target as Node) && !(e.target as HTMLElement).closest?.(`[data-slot="${slotKey}"]`)) onClose(false);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
    // 마운트 때 한 번 — 네모를 눌러 값이 바뀌어도 포커스를 처음 항목으로 끌어오지 않는다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const onKey = (e: RKeyboardEvent) => {
    e.stopPropagation(); // 메뉴 안의 키는 메뉴만
    const btns = Array.from(el.current?.querySelectorAll<HTMLElement>(".fc__mi") ?? []);
    const i = btns.indexOf(document.activeElement as HTMLElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      btns[(i + (e.key === "ArrowDown" ? 1 : -1) + btns.length) % btns.length]?.focus();
    } else if (e.key === " " && spec.multi && i >= 0) {
      e.preventDefault();
      onPick(slotKey, btns[i].dataset.v ?? "", true);
    } else if (e.key === "Enter" && i >= 0) {
      e.preventDefault();
      onPick(slotKey, btns[i].dataset.v ?? "", false);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose(true);
    } else if (e.key === "Backspace" || e.key === "Delete") {
      e.preventDefault();
      onClear(slotKey);
    } else if (e.key === "Tab") {
      e.preventDefault();
      onTab(e.shiftKey ? -1 : 1);
    }
  };
  const reasons = [...new Set(spec.hidden)];
  return (
    <div className="overlay fc__menu" role="menu" ref={el} data-testid="frame-menu" data-slot-menu={slotKey} onKeyDown={onKey}>
      <div className="fc__mq">
        {spec.title}
        {spec.multi && ` · ${t("roles.fr_multi")}`}
      </div>
      {armed && <div className="fc__mhint">{t(stepVerb ? "roles.fr_armed_step" : "roles.fr_armed")}</div>}
      {spec.groups.map((g, gi) => (
        <div key={gi}>
          {g.label && <div className="fc__mg">{g.label}</div>}
          {g.items.map((it) => (
            <button
              key={it.v}
              type="button"
              role={spec.multi ? "menuitemcheckbox" : "menuitemradio"}
              aria-checked={it.on}
              className={`fc__mi${it.on ? " fc__mi--on" : ""}`}
              data-v={it.v}
              data-testid="frame-menu-item"
              onClick={(e) => onPick(slotKey, it.v, spec.multi && !!(e.target as HTMLElement).closest("[data-ck]"))}
            >
              {spec.multi ? (
                <span className="fc__ck" data-ck data-testid="frame-menu-check">
                  {it.on ? "✓" : ""}
                </span>
              ) : (
                <span className="fc__dot">{it.on ? "✓" : ""}</span>
              )}
              <span>
                {it.label}
                {it.sub && <span className="fc__sub">{it.sub}</span>}
              </span>
            </button>
          ))}
        </div>
      ))}
      {items.length === 0 && reasons.length === 0 && <div className="fc__hidden">—</div>}
      {reasons.length > 0 && (
        <div className="fc__hidden" data-testid="frame-menu-hidden">
          {t("roles.fr_hidden", { n: spec.hidden.length, why: reasons.join(" · ") })}
        </div>
      )}
    </div>
  );
}
