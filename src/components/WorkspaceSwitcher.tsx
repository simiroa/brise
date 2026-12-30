import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { useWorkspacesStore } from "../stores/workspaces";
import {
  IconCaret,
  IconCopy,
  IconEdit,
  IconTrash,
  IconPlus,
  IconImage,
  IconMoreHorizontal,
  IconSettings,
  IconWorkspace as WsDefaultIcon,
} from "./icons";
import { IconGrid } from "./IconPicker";
import { noteIconComp } from "../lib/noteIcons";
import { t } from "../i18n/t";
import { useDismiss } from "../lib/ui";
import { call, emitNotice } from "../lib/invoke";
import { useWorkspaceBgBase } from "../lib/workspaceBgBase";
import { openSettings } from "../lib/openSettings";
import { beginLongPress, cancelLongPress, consumeLongPress, moveLongPress } from "../lib/longPress";
import { PRESS_HOLD_MS, pressFxEnd, pressFxStart } from "../lib/pressFx";
import { FluidHoverHighlight, useFluidHover } from "./common/FluidHover";
import { ContextMenuShell } from "./common/ContextMenuShell";
import { NewNotebookModal } from "./NewNotebookModal";
import "../styles/workspace-switcher.css";

/** 닫힘 애니메이션 길이 — 본문 접힘(--dur-med) + 껍데기 지연. CSS(workspace-switcher.css .ws-shell.closing)와 짝. */
const CLOSE_MS = 240;
/** 들리기 전 이만큼 움직이면 길게 누르기 취소 = 클릭도 아님(lib/longPress 의 떨림 허용 반경과 같은 값). */
const PRESS_SLOP_PX = 10;
/** 펼친 패널 아래 끝과 창 아래 끝 사이에 남길 숨(px). */
const LIST_BOTTOM_GAP = 12;

type Phase = "closed" | "open" | "closing";

interface DragState {
  id: string;
  idx: number;
  target: number;
  startY: number;
  rowH: number;
  rows: HTMLElement[];
}

/* ── Left panel: notebook switcher (= workspace internal ids / store) ──
 * 2026-11-30(오너, docs/mockups/2026-11-30-notebook-switcher/bc.html): 칩이 아래로 펼쳐져 한 덩어리가 되는
 * 붙은 패널(C) + 목록 아래 액션 바(B). 행 액션은 ⋯ 메뉴 하나로, 길게 누르면 들어 올려 순서 바꾸기(메뉴 아님). */
export function WorkspaceSwitcher() {
  // workspaces store / workspace_id 는 내부 식별자 — 사용자 문구는 i18n `workspace.*` → 노트북
  const workspaces = useWorkspacesStore((s) => s.workspaces);
  const activeId = useWorkspacesStore((s) => s.activeId);
  const loaded = useWorkspacesStore((s) => s.loaded);
  const load = useWorkspacesStore((s) => s.load);
  const create = useWorkspacesStore((s) => s.create);
  const remove = useWorkspacesStore((s) => s.remove);
  const duplicate = useWorkspacesStore((s) => s.duplicate);
  const switchTo = useWorkspacesStore((s) => s.switchTo);
  const reorder = useWorkspacesStore((s) => s.reorder);
  const setBgImage = useWorkspacesStore((s) => s.setBgImage);
  const clearBgImage = useWorkspacesStore((s) => s.clearBgImage);

  const [phase, setPhase] = useState<Phase>("closed");
  const open = phase === "open";
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  // 새 노트북은 모달로 만든다 — 설정 출발점(기본값/현재 노트북 복사)과 무엇이 노트북을 따라가는지를
  // 보여 줘야 해서 인라인 입력 한 줄로는 모자라다(PLAN-2026-09-19-notebook-settings §7 Q4).
  const [creating, setCreating] = useState(false);
  // Wave 13: 노트북(= workspace) 배경 이미지 — "편집모드"로 진입해 파일 선택/제거를 하는 인라인 패널.
  const [bgEditId, setBgEditId] = useState<string | null>(null);
  const [bgBusyId, setBgBusyId] = useState<string | null>(null);
  // 복제는 IPC 왕복 동안 노트·첨부를 통째로 복사한다 — 왕복 중 두 번째 클릭이 두 번째 사본을 만들지
  // 않게 막는다(리그레션 테스트: WorkspaceSwitcher.test.tsx).
  const [dupBusyId, setDupBusyId] = useState<string | null>(null);
  // ⋯ 메뉴 — 어느 노트북의 메뉴가 어디(버튼 아래)에 열렸나.
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<number | null>(null);
  const dragRef = useRef<DragState | null>(null);
  // 누름 하나의 상태 — 들리기 전에 움직였으면(cancelled) 뒤따르는 click 은 선택이 아니다.
  const pressRef = useRef<{ x: number; y: number; cancelled: boolean } | null>(null);
  const hover = useFluidHover(listRef, { axis: "y", enabled: !dragging });
  const { baseDir: bgBaseDir, convert: bgConvert } = useWorkspaceBgBase();

  useEffect(() => {
    if (!loaded) void load();
  }, [loaded, load]);

  useEffect(
    () => () => {
      if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    },
    [],
  );

  const openPanel = () => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
    // 펼친 껍데기는 absolute 로 떠오른다 — 그 전에 칩 높이를 붙잡아 아래 사이드바가 당겨 올라오지 않게.
    const root = rootRef.current;
    if (root && !root.style.height) root.style.height = `${root.offsetHeight}px`;
    setPhase("open");
  };
  const closePanel = () => {
    setRenamingId(null);
    setBgEditId(null);
    setMenu(null);
    setPhase((p) => (p === "open" ? "closing" : p));
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null;
      // 다시 열면 openPanel 이 이 타이머를 지우므로, 여기 닿았다면 닫힘이 확정이다.
      if (rootRef.current) rootRef.current.style.height = "";
      setPhase((p) => (p === "closing" ? "closed" : p));
    }, CLOSE_MS);
  };

  // 목록 높이 한도는 짐작하지 않고 잰다 — 목록 윗변에서 창 아래까지에서 하단 바·숨을 뺀 만큼. 그 안에 다 들면
  // 스크롤바가 아예 안 생긴다(오너: "스크롤바 최대한 안 생기게"). CSS 의 calc(100vh - 200px) 는 첫 칠 전 폴백.
  // ponytail: 연 채로 창 크기를 바꾸면 다시 재지 않는다 — 다시 열면 맞는다. 필요하면 resize 구독.
  useLayoutEffect(() => {
    if (phase !== "open") return;
    const list = listRef.current;
    if (!list) return;
    const foot = rootRef.current?.querySelector<HTMLElement>(".ws-foot");
    const room = window.innerHeight - list.getBoundingClientRect().top - (foot?.offsetHeight ?? 0) - LIST_BOTTOM_GAP;
    list.style.maxHeight = `${Math.max(120, Math.floor(room))}px`;
  }, [phase]);

  // ⋯ 메뉴가 떠 있는 동안은 메뉴 쪽(ContextMenuShell 의 백드롭·Escape)이 바깥 누름을 갖는다 — 메뉴 밖을 눌러
  // 메뉴만 닫히고 패널은 남는다. 메뉴가 닫히면 이 구독이 다시 선다.
  useDismiss(open && !menu, [rootRef], closePanel, {
    // 이름 바꾸는 중의 Esc 는 입력 취소만(입력 핸들러가 이미 처리) — 메뉴까지 닫지 않는다. 그 밖엔 Esc 로 닫혀야
    // 한다: 안 닫히면 다음 클릭이 엉뚱한 노트북 항목을 눌러 전환된다.
    onEscape: () => {
      if (renamingId) return;
      closePanel();
    },
  });

  const active = workspaces.find((w) => w.id === activeId) ?? null;
  const bgUrl = (path: string | null | undefined) =>
    path && bgBaseDir && bgConvert ? bgConvert(`${bgBaseDir}/${path}`) : null;

  const startRename = (id: string, name: string) => {
    setRenamingId(id);
    setRenameValue(name);
  };

  const commitRename = async (id: string) => {
    const name = renameValue.trim();
    setRenamingId(null);
    if (!name) return;
    // 연대 프리셋(korea/france)은 제거됨 — 이름만 변경한다.
    try {
      await call("workspace_rename", { id, name });
      await load();
    } catch {
      /* call() 이 토스트를 띄웠다 — 화면은 아직 옛 이름(load 전)이라 되돌릴 것이 없다 */
    }
  };

  // 노트북 아이콘 즉시 적용 — 편집 패널의 팔레트에서 스와치를 누르면 바로 저장/리로드한다
  // (이름 커밋과 독립. null = 기본 그리드 아이콘으로 되돌림).
  const setWorkspaceIcon = async (id: string, icon: string | null) => {
    try {
      await call("workspace_set_icon", { id, icon });
      await load();
    } catch {
      /* call() 이 토스트를 띄웠다 — 낙관적 갱신이 없어 되돌릴 것이 없다 */
    }
  };

  const commitCreate = async (name: string, copyCurrentSettings: boolean) => {
    const ws = await create(name, copyCurrentSettings && activeId ? activeId : undefined);
    await switchTo(ws.id);
  };

  /** Add background image via plugin-dialog open() → workspace_set_bg_image (same streaming
   *  copy pattern as attachment_add_file — see src-tauri/src/repo/workspaces.rs::set_bg_image). */
  const pickBgImage = async (id: string) => {
    setBgBusyId(id);
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const selected = await open({
        multiple: false,
        filters: [{ name: "Image", extensions: ["png", "jpg", "jpeg", "gif", "webp", "bmp"] }],
      });
      if (!selected) return;
      const path = Array.isArray(selected) ? selected[0] : selected;
      await setBgImage(id, path);
    } catch (e) {
      // call() 의 AppError 는 이미 토스트됨 — 파일피커 자체 실패만 여기서 알린다 (AttachmentsBar 와 동일 패턴).
      if (!(e && typeof e === "object" && "code" in e)) {
        emitNotice((e as Error)?.message ?? String(e));
      }
    } finally {
      setBgBusyId(null);
    }
  };

  const removeBgImage = async (id: string) => {
    setBgBusyId(id);
    try {
      await clearBgImage(id);
      // silent-ok: 스토어의 call() 이 토스트·logError 로 이미 알렸다
    } catch {
      /* 되돌릴 낙관적 갱신 없음 */
    } finally {
      setBgBusyId(null);
    }
  };

  const runDuplicate = (id: string, name: string) => {
    if (dupBusyId === id) return;
    // 노트·설정까지 통째로 — 새 노트북 창의 "설정만 복사"와 짝(PLAN-2026-09-19-notebook-settings).
    setDupBusyId(id);
    void (async () => {
      try {
        await duplicate(id, t("workspace.copy_name", { name }));
        emitNotice(t("workspace.duplicated", { name }));
        // silent-ok: 스토어의 call() 이 토스트·logError 로 이미 알렸다
      } catch {
        /* 되돌릴 낙관적 갱신 없음 */
      } finally {
        setDupBusyId(null);
      }
    })();
  };

  /* ── 길게 눌러 옮기기 ──
   * 누름 → PRESS_HOLD_MS(칸반·폴더 행·습관과 같은 250ms, lib/pressFx 방사) → 행이 들린다 → 끌어서 자리 바꾸기.
   * 들리기 전 PRESS_SLOP_PX 넘게 움직이면 취소(목록 훑기·스크롤과 안 섞이게)이고 그 뒤 click 도 선택이 아니다.
   * 끄는 동안의 이동은 DOM transform 만 쓴다(행마다 리렌더 없음) — 놓을 때 한 번 store 순서를 바꾼다. */
  const rowEls = () => Array.from(listRef.current?.querySelectorAll<HTMLElement>(".wsitem") ?? []);

  const onRowPointerDown = (e: ReactPointerEvent<HTMLElement>, id: string) => {
    // 이름 입력·배경 편집 패널이 열려 있으면 끌지 않는다 — 끌기 계산은 행 높이가 모두 같다고 본다(패널이 그걸 깬다).
    if (e.button !== 0 || renamingId || bgEditId) return;
    if ((e.target as Element).closest(".wsact, input")) return;
    pressRef.current = { x: e.clientX, y: e.clientY, cancelled: false };
    const el = e.currentTarget;
    pressFxStart(e, PRESS_HOLD_MS);
    beginLongPress(
      () => {
        pressFxEnd(true);
        const rows = rowEls();
        const idx = rows.indexOf(el);
        if (idx < 0) return;
        el.dataset.lifted = "1";
        dragRef.current = { id, idx, target: idx, startY: pressRef.current?.y ?? 0, rowH: el.offsetHeight, rows };
        setDragging(true);
      },
      PRESS_HOLD_MS,
      e,
    );
    el.setPointerCapture?.(e.pointerId);
  };

  const onRowPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const d = dragRef.current;
    if (!d) {
      const p = pressRef.current;
      moveLongPress(e);
      if (p && !p.cancelled && Math.hypot(e.clientX - p.x, e.clientY - p.y) > PRESS_SLOP_PX) {
        p.cancelled = true;
        pressFxEnd();
      }
      return;
    }
    const { rows, idx, rowH } = d;
    const dy = Math.max(-idx * rowH - 8, Math.min((rows.length - 1 - idx) * rowH + 8, e.clientY - d.startY));
    rows[idx].style.transform = `translateY(${dy}px)`;
    const target = Math.max(0, Math.min(rows.length - 1, idx + Math.round(dy / rowH)));
    d.target = target;
    rows.forEach((row, i) => {
      if (i === idx) return;
      const shift = idx < target && i > idx && i <= target ? -rowH : idx > target && i < idx && i >= target ? rowH : 0;
      row.style.transform = shift ? `translateY(${shift}px)` : "";
    });
  };

  const onRowPointerEnd = () => {
    cancelLongPress();
    pressFxEnd();
    const d = dragRef.current;
    if (!d) return;
    dragRef.current = null;
    const { rows, idx, target, rowH } = d;
    rows[idx].dataset.settle = "1"; // 제자리로 내려앉기(transition)
    rows[idx].style.transform = `translateY(${(target - idx) * rowH}px)`;
    window.setTimeout(() => {
      rows.forEach((row) => {
        row.style.transform = "";
        delete row.dataset.settle;
        delete row.dataset.lifted;
      });
      setDragging(false);
      if (target === idx) return;
      const ids = workspaces.map((w) => w.id);
      const [moved] = ids.splice(idx, 1);
      ids.splice(target, 0, moved);
      void reorder(ids);
    }, 170);
  };

  /** 키보드 순서 옮기기(Alt+↑↓) — 길게 눌러 끌기와 같은 reorder 하나로. 옮긴 행에 포커스를 남긴다. */
  const moveByKey = (idx: number, delta: -1 | 1) => {
    const to = idx + delta;
    if (to < 0 || to >= workspaces.length) return;
    const ids = workspaces.map((w) => w.id);
    const [moved] = ids.splice(idx, 1);
    ids.splice(to, 0, moved);
    void reorder(ids);
    requestAnimationFrame(() =>
      listRef.current?.querySelector<HTMLElement>(`[data-testid="workspace-row-${moved}"]`)?.focus(),
    );
  };

  /** 들림·길게 누르기·움직여 취소된 누름 뒤의 click 은 선택이 아니다. */
  const swallowClick = () => {
    const p = pressRef.current;
    pressRef.current = null;
    return consumeLongPress() || !!p?.cancelled;
  };

  const onListKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    if (e.altKey || (e.target as Element).closest("input")) return; // Alt+↑↓ = 순서 옮기기(행 핸들러)
    const rows = rowEls();
    if (!rows.length) return;
    e.preventDefault();
    const i = rows.indexOf(document.activeElement as HTMLElement);
    const next = e.key === "ArrowDown" ? (i + 1) % rows.length : i <= 0 ? rows.length - 1 : i - 1;
    rows[next].focus();
  };

  const activeBgUrl = bgUrl(active?.bg_image_path);
  const menuWs = menu ? workspaces.find((w) => w.id === menu.id) ?? null : null;

  return (
    // W24: 좌우 인셋 제거 — 부모 스트립(leftpanel/index.tsx)이 --sidebar-pad 를 소유한다.
    // 칩 높이만큼만 흐름을 차지하고, 펼친 껍데기는 그 위로 떠서 아래 사이드바를 덮는다.
    <div ref={rootRef} className="ws-switcher">
      <div
        className="ws-shell"
        data-phase={phase}
        data-has-img={activeBgUrl ? "" : undefined}
        style={activeBgUrl ? ({ "--ws-img": `url("${activeBgUrl}")` } as CSSProperties) : undefined}
      >
        <button
          type="button"
          className="ws-trigger"
          onClick={() => (open ? closePanel() : openPanel())}
          aria-haspopup="listbox"
          aria-expanded={open}
        >
          {(() => {
            // 사용자가 팔레트에서 고른 아이콘(active.icon) 또는 기본 그리드. 색은 버튼의 color(--text) 상속.
            const WsIcon = noteIconComp(active?.icon, WsDefaultIcon);
            return <WsIcon size={20} strokeWidth={2} style={{ flex: "none" }} />;
          })()}
          <span className="ws-trigger-name">{active?.name ?? "…"}</span>
          <IconCaret dir="down" size={15} className="ws-caret" />
        </button>

        {phase !== "closed" && (
          <div className="ws-body">
            <div className="ws-body-inner">
              <div className="ws-seam" />
              <div className="ws-head">{t("workspace.list_label", { n: workspaces.length })}</div>
              <div
                ref={listRef}
                className="ws-list fh-host"
                data-sorting={dragging ? "" : undefined}
                role="listbox"
                aria-label={t("workspace.list_label", { n: workspaces.length })}
                onKeyDown={onListKeyDown}
                {...hover.handlers}
              >
                <FluidHoverHighlight hover={hover} />
                {workspaces.map((w, i) => {
                  const isActive = w.id === activeId;
                  const isRenaming = renamingId === w.id;
                  const isBgEditing = bgEditId === w.id;
                  const rowPreviewUrl = bgUrl(w.bg_image_path);
                  const RowIcon = noteIconComp(w.icon, WsDefaultIcon);
                  return (
                    <div key={w.id} className="ws-item-wrap">
                      <div
                        className="wsitem menu-row menu-item press-fx"
                        role="option"
                        tabIndex={0}
                        aria-selected={isActive}
                        data-selected={isActive}
                        data-testid={`workspace-row-${w.id}`}
                        style={{ "--i": i } as CSSProperties}
                        onPointerDown={(e) => onRowPointerDown(e, w.id)}
                        onPointerMove={onRowPointerMove}
                        onPointerUp={onRowPointerEnd}
                        onPointerCancel={onRowPointerEnd}
                        onClick={() => {
                          if (swallowClick() || isRenaming) return;
                          closePanel();
                          if (!isActive) void switchTo(w.id);
                        }}
                        onKeyDown={(e) => {
                          if (isRenaming || e.target !== e.currentTarget) return;
                          if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
                            e.preventDefault();
                            moveByKey(i, e.key === "ArrowUp" ? -1 : 1);
                            return;
                          }
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            closePanel();
                            if (!isActive) void switchTo(w.id);
                          }
                        }}
                      >
                        {isRenaming ? (
                          <div
                            className="ws-rename"
                            onClick={(e) => e.stopPropagation()}
                            // 이름 입력 ↔ 아이콘 팔레트 간 포커스 이동 시에는 커밋하지 않고, 그룹 밖으로
                            // 포커스가 나갈 때만 커밋한다 (창조 모달의 동일 패턴 재사용).
                            onBlur={(e) => {
                              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                                void commitRename(w.id);
                              }
                            }}
                          >
                            <input
                              autoFocus
                              value={renameValue}
                              onChange={(e) => setRenameValue(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") void commitRename(w.id);
                                if (e.key === "Escape") setRenamingId(null);
                              }}
                              className="field ws-rename-input"
                            />
                            <div className="ws-rename-label">{t("workspace.icon")}</div>
                            <IconGrid
                              value={w.icon}
                              defaultComp={WsDefaultIcon}
                              onPick={(icon) => void setWorkspaceIcon(w.id, icon)}
                            />
                          </div>
                        ) : (
                          <>
                            {rowPreviewUrl ? (
                              <span className="ws-thumb" style={{ backgroundImage: `url("${rowPreviewUrl}")` }} />
                            ) : (
                              <RowIcon size={16} strokeWidth={1.9} className="ws-row-icon" />
                            )}
                            <span className="ws-row-name">
                              <span className="ws-row-name-text">{w.name}</span>
                              {isActive && <span className="ws-dot" aria-hidden />}
                            </span>
                            <span className="ws-count" title={t("tree.n_notes", { n: w.note_count })}>
                              {w.note_count}
                            </span>
                            <button
                              type="button"
                              className="wsact icon-btn icon-btn--sm ws-more"
                              data-testid={`workspace-more-${w.id}`}
                              aria-label={t("workspace.more")}
                              title={t("workspace.more")}
                              aria-expanded={menu?.id === w.id}
                              onClick={(e) => {
                                e.stopPropagation();
                                const r = e.currentTarget.getBoundingClientRect();
                                setMenu(menu?.id === w.id ? null : { id: w.id, x: r.left, y: r.bottom + 4 });
                              }}
                            >
                              <IconMoreHorizontal size={14} strokeWidth={1.8} />
                            </button>
                          </>
                        )}
                      </div>
                      {isBgEditing && (
                        <div className="ws-bg-panel">
                          {rowPreviewUrl && (
                            <div className="ws-bg-preview" style={{ backgroundImage: `url("${rowPreviewUrl}")` }} />
                          )}
                          <div className="ws-bg-actions">
                            <button
                              type="button"
                              onClick={() => void pickBgImage(w.id)}
                              disabled={bgBusyId === w.id}
                              className="btn ws-bg-btn"
                            >
                              <IconImage size={13} strokeWidth={1.8} />
                              {t(w.bg_image_path ? "workspace.change_bg_image" : "workspace.set_bg_image")}
                            </button>
                            {w.bg_image_path && (
                              <button
                                type="button"
                                onClick={() => void removeBgImage(w.id)}
                                disabled={bgBusyId === w.id}
                                className="btn ws-bg-btn"
                              >
                                <IconTrash size={13} strokeWidth={1.8} />
                                {t("workspace.remove_bg_image")}
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
              <div className="ws-foot">
                <button
                  type="button"
                  className="ws-foot-btn ws-foot-new"
                  data-testid="workspace-new"
                  onClick={() => {
                    closePanel();
                    setCreating(true);
                  }}
                >
                  <IconPlus size={14} strokeWidth={2.2} />
                  {t("workspace.new_workspace")}
                </button>
                <button
                  type="button"
                  className="ws-foot-btn ws-foot-gear"
                  data-testid="workspace-settings"
                  aria-label={t("workspace.settings")}
                  title={t("workspace.settings")}
                  onClick={() => {
                    closePanel();
                    void openSettings();
                  }}
                >
                  <IconSettings size={15} strokeWidth={1.8} />
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {menu && menuWs && (
        <ContextMenuShell
          anchor={{ x: menu.x, y: menu.y }}
          onClose={() => setMenu(null)}
          testId="workspace-menu"
          minWidth={180}
        >
          <button
            type="button"
            className="menu-row menu-item ws-menu-item"
            onClick={() => {
              setMenu(null);
              startRename(menuWs.id, menuWs.name);
            }}
          >
            <IconEdit size={14} strokeWidth={1.8} />
            {t("workspace.rename")}
          </button>
          <button
            type="button"
            className="menu-row menu-item ws-menu-item"
            onClick={() => {
              setMenu(null);
              setBgEditId(bgEditId === menuWs.id ? null : menuWs.id);
            }}
          >
            <IconImage size={14} strokeWidth={1.8} />
            {t("workspace.edit_background")}
          </button>
          <button
            type="button"
            className="menu-row menu-item ws-menu-item"
            data-testid={`workspace-duplicate-${menuWs.id}`}
            aria-disabled={dupBusyId === menuWs.id}
            onClick={() => {
              setMenu(null);
              runDuplicate(menuWs.id, menuWs.name);
            }}
          >
            <IconCopy size={14} strokeWidth={1.8} />
            {t("workspace.duplicate")}
          </button>
          <div className="menu-sep" />
          <button
            type="button"
            className="menu-row menu-item ws-menu-item ws-menu-danger"
            data-testid={`workspace-delete-${menuWs.id}`}
            aria-disabled={workspaces.length <= 1}
            title={workspaces.length <= 1 ? t("workspace.delete_last_disabled") : undefined}
            onClick={() => {
              if (workspaces.length <= 1) return;
              setMenu(null);
              // One-click delete-to-undo (Tier 1, src/lib/undo.ts): remove() removes it from the list right away and
              // delays the real cascade ~5s — the undo toast is the recovery path, not a confirm modal.
              void remove(menuWs.id);
            }}
          >
            <IconTrash size={14} strokeWidth={1.8} />
            {t("workspace.delete")}
          </button>
        </ContextMenuShell>
      )}
      {creating && (
        <NewNotebookModal
          currentName={active?.name ?? null}
          onCreate={commitCreate}
          onClose={() => setCreating(false)}
        />
      )}
    </div>
  );
}
