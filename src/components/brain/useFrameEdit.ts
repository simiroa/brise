/**
 * 틀 칸 고치기의 한 길(PLAN-2026-11-18-brain-methods M1) — 펼친 카드(`FrameCard`)의 저장·되돌리기.
 * 칸을 바꾸면 화면 먼저(낙관적), 저장은 `automation_card_save_frame` 줄줄이(앞 저장이 끝난 뒤). 거절되면 앞 틀(초안 포함)로 되돌리고 그 칸에 이유 한 줄(함정 9).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { t } from "../../i18n/t";
import { call } from "../../lib/invoke";
import { showUndoToast } from "../../lib/undo";
import type { AutomationGroup } from "../../lib/commands.gen";
import { refusalMessage } from "./checkModel";
import { adoptNewIds, clearSlot, frameOf, framePayload, isDraft, pick, type Frame, type FrameCtx, type FrameStep } from "./frameModel";
import { USABILITY } from "./usability";

export interface FrameEditOpts {
  /** 저장이 끝나면(성공) — 다시 읽기 · 검사 필요 표시. */
  onSaved: () => Promise<void>;
  /** 저장된 행동 지우기(지연 커밋 + 되돌리기) — 되돌리면 `restore`. */
  onRemoveStep: (id: string, restore: () => void) => void;
}

export function useFrameEdit(group: AutomationGroup, o: FrameEditOpts) {
  /** 아직 서버에 없는 새 행동(동사·주어 전) — 화면에만. */
  const [drafts, setDrafts] = useState<FrameStep[]>([]);
  /** 저장 중인 낙관적 틀 — 끝나면(성공·실패) 비워 서버 값으로 돌아간다(실패 = 되돌리기). */
  const [over, setOver] = useState<Frame | null>(null);
  /** 지우기 대기 중(5초 되돌리기)인 저장된 행동. */
  const [gone, setGone] = useState<string[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const gRef = useRef(group);
  /** 마지막 저장이 돌려준 그룹 — 다시 읽기가 화면에 닿기 전에 다음 줄 선 저장이 새 단계 id 를 보게. 새 그룹 값이 오면 그쪽이 맞다. */
  const savedRef = useRef<AutomationGroup | null>(null);
  if (gRef.current !== group) savedRef.current = null;
  gRef.current = group;
  const oRef = useRef(o);
  oRef.current = o;
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const seq = useRef(0);
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);

  const base = useMemo(() => {
    const f = frameOf(group);
    return { ...f, steps: [...f.steps.filter((s) => !gone.includes(s.id)), ...drafts] };
  }, [group, drafts, gone]);
  const frame = over ?? base;

  const edit = (next: Frame, key: string) => {
    const prevDrafts = drafts;
    setDrafts(next.steps.filter((s) => !s.id && isDraft(s)));
    setErrors((e) => (e[key] ? { ...e, [key]: "" } : e));
    if (!framePayload(frameOf(gRef.current), next, gRef.current)) {
      // 보낼 것이 없다 — 칸만 비웠거나(저장 관문이 빈 주어를 받지 않는다) 초안만 바뀌었다. 비운 칸은 화면에 빨간 빈 칸으로 남기고, 고르면 그때 저장한다.
      const { steps: _s, ...restNext } = next;
      const { steps: _b, ...restBase } = base;
      const same = JSON.stringify([restNext, next.steps.filter((x) => x.id)]) === JSON.stringify([restBase, base.steps.filter((x) => x.id)]);
      setOver(same ? null : next);
      return;
    }
    setOver(next);
    const my = ++seq.current;
    chain.current = chain.current.then(async () => {
      const cur = savedRef.current ?? gRef.current;
      const payload = framePayload(frameOf(cur), adoptNewIds(next, cur), cur);
      if (!payload) return;
      try {
        const saved = await call<AutomationGroup>("automation_card_save_frame", { group_id: cur.id, ...payload });
        savedRef.current = saved;
        // 뒤에 고른 칸(이미 화면에 있는 틀)도 새 id 를 입는다 — 다음 고르기가 같은 행동을 또 새로 보내지 않게.
        if (alive.current) setOver((o) => (o ? adoptNewIds(o, saved) : o));
        await oRef.current.onSaved();
        if (alive.current && my === seq.current) setOver(null);
      } catch (e) {
        // silent-ok: call() 이 토스트·진단 로그를 남겼다 — 여기서는 화면을 되돌리고 그 칸에 이유 한 줄
        if (!alive.current) return;
        setOver(null);
        setDrafts(prevDrafts);
        setErrors((x) => ({ ...x, [key]: refusalMessage(e) }));
      }
    });
  };

  /** 메뉴에서 고르기 — 바뀌었으면 저장. */
  const choose = (key: string, v: string, toggleMode: boolean, ctx: FrameCtx) => {
    const r = pick(frame, key, v, toggleMode, ctx);
    setNote(r.note ?? null);
    if (r.frame !== frame) edit(r.frame, key);
  };

  /** 칸 비우기 — 동사 칸이면 그 행동을 지운다(저장된 것 = 지연 커밋, 초안 = 되돌리기 토스트). 지웠으면 true. */
  const clear = (key: string): boolean => {
    const r = clearSlot(frame, key);
    if (!r.removed) {
      edit(r.frame, key);
      return false;
    }
    const { index, step } = r.removed;
    if (step.id) {
      setGone((g) => [...g, step.id]);
      oRef.current.onRemoveStep(step.id, () => alive.current && setGone((g) => g.filter((x) => x !== step.id)));
    } else {
      setDrafts((d) => d.filter((x) => x !== step));
      showUndoToast(t("roles.fr_step_removed", { n: index + 1 }), () => alive.current && setDrafts((d) => [...d, step]), { delayMs: USABILITY.undo_toast_ms });
    }
    return true;
  };

  const addDraft = (s: FrameStep) => setDrafts((d) => [...d, s]);

  return { frame, base, note, errors, edit, choose, clear, addDraft };
}
