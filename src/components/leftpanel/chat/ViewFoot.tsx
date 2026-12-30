import { useMemo, useRef, useState } from "react";
import type { PetChatView } from "../../../lib/commands.gen";
import { useNotesStore } from "../../../stores/notes";
import { useSettingsStore } from "../../../stores/settings";
import { useTaxonomyStore } from "../../../stores/taxonomy";
import { canonicalPresetAxes } from "../../../stores/search";
import { dashboardTabLabelKey, orderedVisibleTabs } from "../../../lib/dashboardTabs";
import { IconBookmark, IconPaste } from "../../icons";
import { useFilterPresets } from "../useFilterPresets";
import { liveViewSource } from "../../../lib/liveView";
import { showUndoToast } from "../../../lib/undo";
import type { PastedView } from "../../../lib/liveViewPaste";
import { isPhoneApp } from "../../../lib/env";
import { dashboardTargetOf, filterTargetOf, isLocated, openAsFilter, openOnDashboard, type FilterTarget } from "./viewActions";
import { t } from "../../../i18n/t";

/**
 * 보기의 바닥 동작 — 필터 저장(아이콘) · [달력에서 보기] · [필터로 열기](주 동작, 오른쪽 끝). 보기 카드와, 같은 노트들을 보인 노트 카드가 함께 쓴다(W8).
 * 폰에는 대시보드·이 필터가 없어 내지 않는다.
 */
export function ViewActions({ view, live }: { view: PetChatView; live?: boolean }) {
  const tabs = useSettingsStore((s) => s.dashboardTabs);
  const folders = useNotesStore((s) => s.folders);
  const statuses = useTaxonomyStore((s) => s.statuses);
  const index = useNotesStore((s) => s.noteIndex);
  const visible = useMemo(() => orderedVisibleTabs(tabs).map((x) => x.id as string), [tabs]);
  const dash = useMemo(() => dashboardTargetOf(view, visible, (id) => isLocated(index.get(id))), [view, visible, index]);
  const target = useMemo(() => filterTargetOf(view, folders, statuses), [view, folders, statuses]);
  // 폴더 조건은 대시보드만 읽는다 — 칸반이 꺼져 있으면 열 곳이 없다.
  const filter = target && (!target.axes.folderFilter || visible.includes("board")) ? target : null;
  if (isPhoneApp()) return null;
  return (
    <>
      {live ? null : <PasteView view={view} />}
      {filter ? <SaveFilter target={filter} /> : null}
      {dash ? (
        <button type="button" className="chip-btn" data-testid="chat-view-dashboard" onClick={() => void openOnDashboard(dash.tab, dash.noteId)}>
          {t("search.chat_view_open_dashboard", { tab: t(dashboardTabLabelKey(dash.tab)) })}
        </button>
      ) : null}
      {filter ? (
        <button type="button" className="btn btn--sm" data-testid="chat-view-filter" title={filter.name} onClick={() => openAsFilter(filter)}>
          {t("search.chat_view_open_filter")}
        </button>
      ) : null}
    </>
  );
}

/** [노트에 붙이기](W10) — 조건으로 다시 읽을 수 있는 보기만. 붙인 뒤에는 같은 아이콘이 되돌리기다(저장 아이콘과 같은 규칙). */
function PasteView({ view }: { view: PetChatView }) {
  const folders = useNotesStore((s) => s.folders);
  const statuses = useTaxonomyStore((s) => s.statuses);
  const source = useMemo(() => liveViewSource(view, folders, statuses), [view, folders, statuses]);
  const [done, setDone] = useState<PastedView | null>(null);
  const busy = useRef(false);
  if (!source) return null;
  const run = async (fn: (m: typeof import("../../../lib/liveViewPaste")) => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    try {
      await fn(await import("../../../lib/liveViewPaste"));
    } finally {
      busy.current = false;
    }
  };
  const undo = (p: PastedView) =>
    run(async (m) => {
      if (await m.undoPastedView(p)) setDone(null);
    });
  const label = t(done ? "liveView.pasted_undo" : "liveView.paste");
  return (
    <button
      type="button"
      className="icon-btn icon-btn--sm"
      data-testid="chat-view-paste"
      data-active={done ? "true" : undefined}
      aria-pressed={!!done}
      aria-label={label}
      title={label}
      onMouseDown={(e) => e.preventDefault()} // 편집기의 커서를 잃지 않게
      onClick={() =>
        void (done
          ? undo(done)
          : run(async (m) => {
              const p = await m.pasteLiveView(source);
              if (!p) return;
              setDone(p);
              showUndoToast(t("liveView.pasted"), () => void undo(p));
            }))
      }
    >
      <IconPaste size={13} strokeWidth={2} />
    </button>
  );
}

/** 저장된 필터로 — 이름은 조건 글 그대로(나중에 필터 창에서 관리). 같은 조건이 이미 있으면 켜진 아이콘, 방금 저장한 것은 다시 눌러 되돌린다. */
function SaveFilter({ target }: { target: FilterTarget }) {
  const { presets, save, remove, full } = useFilterPresets();
  const [mine, setMine] = useState(false);
  const key = JSON.stringify(canonicalPresetAxes(target.axes));
  const saved = presets.find((p) => JSON.stringify(canonicalPresetAxes(p.axes)) === key);
  if (full && !saved) return null;
  const label = saved ? t(mine ? "search.chat_view_filter_saved_undo" : "search.chat_view_filter_saved") : t("search.chat_view_save_filter_tip", { name: target.name });
  return (
    <button
      type="button"
      className="icon-btn icon-btn--sm"
      data-testid="chat-view-save"
      data-active={saved ? "true" : undefined}
      aria-pressed={!!saved}
      disabled={!!saved && !mine}
      aria-label={label}
      title={label}
      onClick={() => {
        if (saved) {
          remove(saved);
          setMine(false);
          return;
        }
        setMine(true);
        // 같은 이름의 다른 조건을 덮지 않는다(useFilterPresets 는 같은 이름이면 덮어쓴다).
        save(presets.some((p) => p.name === target.name) ? `${target.name} (${presets.length + 1})` : target.name, target.axes);
      }}
    >
      <IconBookmark size={13} strokeWidth={2} fill={saved ? "currentColor" : "none"} />
    </button>
  );
}
