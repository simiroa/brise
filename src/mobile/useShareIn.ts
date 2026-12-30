/**
 * 다른 앱에서 공유해 온 것(사진·글)·열려 온 .md 파일(W5c) → 새 노트 쓰기 화면의 시드.
 * 셸이 ack 전까지 쥐고 있는 배치를 (a) 부팅 (b) 앞으로 돌아옴 (c) `brise-import-ready` 때 당겨 온다. 같은 importId 는 한 번만.
 * 쓰기·노트 화면이 열려 있는 동안(idle=false)은 당기지 않는다 — 화면이 닫히면 다시 당긴다(셸이 ack 전까지 쥐고 있어 잃지 않는다).
 * 사진은 MobileNote(대기열 초안)가 첨부로 넣고 끝나면 ack 한다.
 */
import { useEffect, useRef } from "react";
import { getNativeBridge } from "../lib/nativeBridge";
import type { ImportPlan } from "./mobileImport";

export const IMPORT_READY_EVENT = "brise-import-ready";
const seen = new Set<string>();

type ShareInMods = [typeof import("./mobileImportBridge"), typeof import("./mobileImport")];
let shareInModsP: Promise<ShareInMods> | null = null;
const loadShareInMods = () =>
  (shareInModsP ??= Promise.all([import("./mobileImportBridge"), import("./mobileImport")]).catch((e) => {
    shareInModsP = null;
    throw e;
  }));

export function useShareIn(idle: boolean, onPlan: (p: ImportPlan) => void): void {
  const cb = useRef(onPlan);
  cb.current = onPlan;
  useEffect(() => {
    if (!idle || !getNativeBridge()) return;
    let dead = false;
    const pull = async () => {
      const [{ hasImportBridge, pullPendingImport, ackImport }, { buildImportPlan }] = await loadShareInMods();
      if (dead || !hasImportBridge()) return;
      const batch = await pullPendingImport();
      if (dead || !batch || seen.has(batch.importId)) return;
      seen.add(batch.importId);
      const plan = buildImportPlan(batch);
      if (!plan.hasContent) { void ackImport(plan.importId); return; }
      cb.current(plan);
    };
    const onVis = () => { if (!document.hidden) void pull(); };
    void pull();
    window.addEventListener(IMPORT_READY_EVENT, pull);
    document.addEventListener("visibilitychange", onVis);
    return () => { dead = true; window.removeEventListener(IMPORT_READY_EVENT, pull); document.removeEventListener("visibilitychange", onVis); };
  }, [idle]);
}
