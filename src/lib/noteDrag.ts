// 앱 내부 노트 드래그 — 포인터 이벤트 기반.
//
// HTML5 DnD 를 쓰지 않는 이유: tauri.conf.json 의 창 설정 dragDropEnabled 가 기본값 true 라
// WebView2 의 드래그를 Tauri 가 OS 레벨에서 가로채고, 그러면 웹뷰 안에서는 dragover/drop 이
// 아예 발생하지 않는다. 이 설정을 끄면 앱 내부 드래그는 살아나지만 첨부 기능이 쓰는
// getCurrentWebview().onDragDropEvent (탐색기에서 파일을 끌어다 놓기) 가 죽는다 — 파일 경로를
// 받을 수 없게 되기 때문. 둘 중 하나를 포기하는 대신 우리 쪽 드래그만 포인터 이벤트로 구현해
// 그 설정과 무관하게 만든다.
//
// 구조: 드래그 소스(행)는 startNoteDrag 만 호출하고 훅을 쓰지 않는다 — 행 컴포넌트는
// react-window 가 인덱스마다 재사용하므로 분기 안에서 훅을 부르면 렌더 간 훅 개수가 달라져
// React 가 터진다. 드롭 대상은 DOM 속성(data-note-drop-target="<prefix>:<id>")으로만 표시하고,
// 실제 처리는 안정적인 컨테이너가 registerNoteDropHandler 로 한 번 등록한다.

// "누름이 드래그가 되는" 임계값의 출처는 lib/pointerContract.ts 다(W7-2 통합) — 이 값이
// 여기서 처음 정의돼 useListReorder·widgetDrag·attachmentImageDrag 로 퍼졌고,
// 이제 전부 그쪽에서 import 한다.
import { DETACH_DWELL_MS, DETACH_EDGE_PX, DRAG_THRESHOLD_PX } from "./pointerContract";
import { createEdgeAutoScroll } from "./edgeAutoScroll";
import { cancelLongPress, onLongPressFire } from "./longPress";

// 길게 누르기 ↔ 드래그 관문(한 곳). 드래그가 실제로 시작되면(고스트) 길게 누르기를 취소하고, 길게 누르기가 발동하면 아직 임계값 전인
// 대기 중 드래그를 취소한다 — 안 그러면 방금 연 노트를 손 안 뗀 채 움직여 트리 폴더에 떨어뜨릴 수 있다. 이미 고스트가 뜬 드래그는 건드리지 않는다.
let cancelPendingDrag: (() => void) | null = null;
onLongPressFire(() => cancelPendingDrag?.());

const TARGET_ATTR = "data-note-drop-target";

/**
 * 드래그가 이미지 정체를 들고 갈 때의 추가 짐. 갤러리 타일처럼 "노트에 속한 이미지"를 끌면
 * 노트 id 는 그대로 두고 이 필드가 함께 실린다 — 드롭 대상이 이미지로 받을 수 있으면
 * 이미지로, 아니면 노트로 떨어진다.
 *
 * sourceId 는 **원본 첨부의 rel 경로**다(썸네일이 아니다). 공간 이미지 아이템의 source_id 와
 * 같은 규약이라(`{rel}.thumb.jpg` = repo::attachments::thumb_rel_for) 그대로 넣으면 되고,
 * 파일을 다시 복사하지 않는다.
 */
export interface NoteDragImage {
  sourceId: string;
  title?: string;
}

/**
 * 드래그가 섹션 정체를 들고 갈 때의 추가 짐. 섹션 탭을 끌면 노트 id 는 그대로 두고(= 그 섹션이
 * 지금 속한 노트) 이 필드가 함께 실린다. 받는 쪽은 `section:` 대상이면 같은 노트 안 재정렬,
 * `note:` 대상이면 다른 노트로 이동(W3), `preview:` 대상이면 미리보기 카드에 고정이다.
 */
export interface NoteDragSection {
  id: string;
  noteId: string;
}

export type NoteDropHandler = (
  noteId: string,
  targetId: string,
  clientX: number,
  clientY: number,
  image?: NoteDragImage,
  section?: NoteDragSection,
) => void;

const handlers = new Set<NoteDropHandler>();

/** 컨테이너가 마운트 시 1회 등록. 반환된 함수로 해제한다. */
export function registerNoteDropHandler(h: NoteDropHandler): () => void {
  handlers.add(h);
  return () => {
    handlers.delete(h);
  };
}

/** 드롭 대상 DOM 에 그대로 펼쳐 넣는 속성. prefix 로 어떤 종류의 대상인지 구분한다. */
export function noteDropTargetProps(targetId: string): Record<string, string> {
  return { [TARGET_ATTR]: targetId };
}

/**
 * 폴더 드래그(트리에서 폴더 끌어 옮기기)의 짐. 폴더 드래그는 노트 드롭 핸들러들에 **가지 않는다** — 그쪽은 `folder:` 대상을 노트 이동으로
 * 읽으므로 폴더 id 가 노트 자리로 흘러가면 note_update 가 폴더 id 로 나간다. 그래서 registerFolderDropHandler 로 따로 받는다.
 */
export interface NoteDragFolder {
  id: string;
  /** 하위 폴더가 있는 폴더 — 1단 중첩이라 남의 안으로도, 하위 폴더 행 사이로도 못 간다. */
  hasChildren: boolean;
  /** 묶음 폴더 안의 자료·기록·위키(잠금 0-10) — 묶음 안 형제 사이로만 움직인다. */
  locked?: boolean;
  /** 자료·기록·위키 역할 폴더 — 묶음 밖에 있을 때(잠금 전 데이터) 묶음 안으로 넣을 수 있는 유일한 폴더. */
  brainRole?: boolean;
}

export type FolderDropZone = "before" | "after" | "inside";
export type FolderDropHandler = (folderId: string, targetFolderId: string, zone: FolderDropZone) => void;
const folderHandlers = new Set<FolderDropHandler>();

export function registerFolderDropHandler(h: FolderDropHandler): () => void {
  folderHandlers.add(h);
  return () => {
    folderHandlers.delete(h);
  };
}

/**
 * 폴더 드래그를 받는 트리 폴더 행 표식. 미분류 헤더도 `folder:` 대상이지만 이 표식이 없어 폴더 드래그는 못 받는다. `sub` = 하위 폴더 행.
 * `bundle` = 세컨드 브레인 묶음 폴더 행, `inBundle` = 그 안의 하위 폴더 행(잠금 0-10).
 */
export function folderRowProps(sub: boolean, lock: { bundle?: boolean; inBundle?: boolean } = {}): Record<string, string> {
  return {
    "data-folder-row": "",
    ...(sub ? { "data-folder-sub": "" } : {}),
    ...(lock.bundle ? { "data-folder-bundle": "" } : {}),
    ...(lock.inBundle ? { "data-folder-in-bundle": "" } : {}),
  };
}

/**
 * 폴더 행 위 어디에 놓이나 — 위 25% = 앞, 아래 25% = 뒤, 가운데 = 안. 세컨드 브레인 묶음은 아래 잠금 규칙이 먼저다. 안으로는 최상위 행에, 하위 폴더 없는 폴더만 들어간다(1단 중첩).
 * 그럴 수 없으면 위·아래 반씩. 자기 자신, 또는 하위 폴더를 가진 폴더를 하위 폴더 행 앞뒤로(= 그 부모 안으로) 끄는 건 null.
 * 호버 표시와 드롭 처리가 이 함수 하나를 쓴다.
 */
export function folderDropZone(target: HTMLElement, clientY: number, drag: NoteDragFolder): FolderDropZone | null {
  if (target.getAttribute(TARGET_ATTR) === `folder:${drag.id}`) return null;
  // 묶음 잠금(0-10): 묶음 폴더는 맨 아래 고정이라 앞뒤 자리가 없고 안으로는 역할 폴더만, 묶음 안 행 사이엔 잠긴 형제만, 잠긴 폴더는 그 밖 어디에도.
  if (target.hasAttribute("data-folder-bundle")) return drag.brainRole && !drag.locked ? "inside" : null;
  if (target.hasAttribute("data-folder-in-bundle") !== !!drag.locked) return null;
  const sub = target.hasAttribute("data-folder-sub");
  if (sub && drag.hasChildren) return null;
  const r = target.getBoundingClientRect();
  const rel = r.height > 0 ? (clientY - r.top) / r.height : 0.5;
  if (!sub && !drag.hasChildren) return rel < 0.25 ? "before" : rel > 0.75 ? "after" : "inside";
  return rel < 0.5 ? "before" : "after";
}

/** 드래그가 한 대상 위에 이만큼 머물면 dwell 핸들러를 부른다(트리: 접힌 부모 폴더 펼치기). */
export const SPRING_OPEN_MS = 600;
const dwellHandlers = new Set<(targetId: string) => void>();
export function registerNoteDragDwellHandler(h: (targetId: string) => void): () => void {
  dwellHandlers.add(h);
  return () => {
    dwellHandlers.delete(h);
  };
}

// 드래그가 끝난 직후의 click 한 번 — 같은 행에서 놓으면 pointerdown/up 이 같은 요소라 click 이 따라온다(폴더 행이면 접힘/펼침).
let dragJustEnded = false;
/** 행의 onClick 맨 앞에서 부른다. 방금 드래그가 끝났으면 true(그 click 은 삼킨다). */
export function consumeDragClick(): boolean {
  const v = dragJustEnded;
  dragJustEnded = false;
  return v;
}

function findTargetAt(
  clientX: number,
  clientY: number,
  kind: "note" | "image" | "section" | "folder" | "context",
): HTMLElement | null {
  const el = document.elementFromPoint(clientX, clientY);
  if (!el) return null;
  const target = (el as HTMLElement).closest(`[${TARGET_ATTR}]`) as HTMLElement | null;
  if (!target) return null;
  const targetId = target.getAttribute(TARGET_ATTR) ?? "";
  // 앱의 것(칸반 열 머리 등)을 챗에 얹는 끌기는 챗만 받는다.
  if (kind === "context") return targetId.startsWith("chat:") ? target : null;
  // 폴더는 트리 폴더 행(folderRowProps)만 받는다 — 미분류 헤더·칸반·지도·위젯은 아니다.
  if (kind === "folder") return targetId.startsWith("folder:") && target.hasAttribute("data-folder-row") ? target : null;
  // 섹션은 섹션 탭(재정렬)·노트 행(다른 노트로 이동)·미리보기 카드(고정)만 받는다 —
  // 폴더·칸반·지도 위에 놓으면 아무 일도 일어나지 않아야 한다. 반대로 섹션 탭은 섹션 드래그만
  // 받는다(노트를 탭 위로 끌었을 때 엉뚱한 탭에 하이라이트가 들어오지 않게).
  if (kind === "section") {
    return targetId.startsWith("section:") || targetId.startsWith("note:") ||
      targetId.startsWith("preview:")
      ? target
      : null;
  }
  // 반대 방향도 막는다: `note:`/`preview:` 대상(트리 노트 행, 미리보기 카드)은 섹션만 받는다 —
  // 노트를 그 위로 끌면 핸들러가 무시하는데 하이라이트만 들어와 "여기 놓을 수 있다"고
  // 거짓말하던 자리.
  if (targetId.startsWith("section:") || targetId.startsWith("note:") || targetId.startsWith("preview:")) return null;
  if (!targetId.startsWith("widget:")) return target;
  const accepts = target.closest<HTMLElement>("[data-composition-accepts]")?.dataset.compositionAccepts
    ?.split(",") ?? [];
  // 이미지를 끌고 있으면 이미지를 받는 위젯만 대상이다. 여기서 note 로 폴백하면 오너가 본
  // "이미지를 끌었는데 노트 링크가 꽂힌다"가 그대로 돌아온다.
  return accepts.includes(kind) ? target : null;
}

const HOVER_CLASSES = ["note-drop-over", "note-drop-before", "note-drop-after"];
function clearHover(): void {
  document
    .querySelectorAll(".note-drop-over, .note-drop-before, .note-drop-after")
    .forEach((el) => el.classList.remove(...HOVER_CLASSES));
}

/**
 * 자기 몸짓이 따로 있는 끌기(달력 날짜·관계도 노드)가 챗 위인지 — 챗 위면 대상 표시를 켠다. 놓을 때 `clearChatHover` 로 끈다.
 * 그 끌기들은 이 파일의 세션이 아니라서 같은 대상 표식만 나눠 쓴다.
 */
export function hoverChat(clientX: number, clientY: number): boolean {
  const target = findTargetAt(clientX, clientY, "context");
  clearHover();
  target?.classList.add("note-drop-over");
  return target !== null;
}
export const clearChatHover = (): void => clearHover();

/** 커서를 따라다니는 고스트. pin 이면 "여기에 꽂는다"는 의미가 커서에서 읽히도록 핀 아이콘을 붙인다. */
function makeGhost(label: string, pin: boolean): HTMLElement {
  const ghost = document.createElement("div");
  ghost.className = "overlay note-drag-ghost";
  ghost.style.cssText = [
    "position:fixed",
    "z-index:var(--z-drag)",
    "pointer-events:none",
    "display:flex",
    "align-items:center",
    "gap:6px",
    "padding:4px 10px",
    "max-width:220px",
    "font-family:var(--font-body)",
    "font-size:var(--text-xs)",
    "color:var(--text)",
    "white-space:nowrap",
    "overflow:hidden",
    "box-shadow:var(--shadow-lg)",
  ].join(";");
  if (pin) {
    ghost.innerHTML =
      `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" ` +
      `stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">` +
      `<path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/>` +
      `<circle cx="12" cy="10" r="3"/></svg>`;
  }
  const text = document.createElement("span");
  text.textContent = label;
  text.style.cssText = "overflow:hidden;text-overflow:ellipsis";
  ghost.appendChild(text);
  return ghost;
}

/**
 * "창 밖" 판정(섹션 탭 끌어내 분리, 2단계). 뷰포트 밖이거나 가장자리 `edge` px 이내면 밖이다 —
 * 최대화된 단일 모니터에서는 커서가 창 밖으로 나갈 수 없어서 가장자리 체류를 밖으로 인정한다.
 * 가장자리에 붙은 드롭 대상(사이드바 트리 행 등)과 겹치지 않게 하는 우선순위는 호출자가 건다
 * (드롭 대상이 잡히면 밖이 아니다).
 */
export function isOutsideViewport(
  clientX: number,
  clientY: number,
  width: number,
  height: number,
  edge: number = DETACH_EDGE_PX,
): boolean {
  return clientX <= edge || clientY <= edge || clientX >= width - edge || clientY >= height - edge;
}

export interface NoteDragOpts {
  pin?: boolean;
  image?: NoteDragImage;
  section?: NoteDragSection;
  /** 폴더를 끈다 — 폴더 행만 대상이고 드롭은 registerFolderDropHandler 로 간다. */
  folder?: NoteDragFolder;
  /** 노트가 아닌 것(칸반 열 머리)을 챗에 얹는 끌기 — 챗 위에 놓였을 때만 부른다. 있으면 다른 대상은 받지 않는다. */
  onChatDrop?: () => void;
  /** 이 대상은 받지 않는다 — 챗 안의 줄을 조금 움직였다고 그 챗에 다시 얹히지 않게. */
  skipTarget?: string;
  /** 임계값을 넘겨 실제로 드래그가 시작되는 순간 한 번(행의 길게 누르기 취소 등). */
  onDragStart?: () => void;
  /**
   * 창 밖에 DETACH_DWELL_MS 머문 뒤 놓으면 드롭 핸들러 대신 이것을 부른다(좌표 = PointerEvent 의
   * screenX/Y, CSS 논리 px). 섹션 탭만 건다 — 없으면 드래그 동작은 예전과 같다.
   */
  onOutsideDrop?: (screenX: number, screenY: number) => void;
  /** 무장 상태 고스트 문구("놓으면 새 창"). */
  outsideLabel?: string;
}

/**
 * 행의 onPointerDown 에서 호출. 임계값(4px)을 넘겨 실제로 움직였을 때만 드래그가 시작되므로
 * 단순 클릭(노트 열기)은 그대로 동작한다.
 */
export function startNoteDrag(
  e: React.PointerEvent,
  noteId: string,
  label: string,
  opts?: NoteDragOpts
): void {
  if (e.button !== 0) return;
  const startX = e.clientX;
  const startY = e.clientY;
  const folder = opts?.folder;
  const dragKind = opts?.onChatDrop ? "context" : folder ? "folder" : opts?.section ? "section" : opts?.image ? "image" : "note";
  const onOutsideDrop = opts?.onOutsideDrop;
  let ghost: HTMLElement | null = null;
  // 창 밖 분리(onOutsideDrop 이 있을 때만 쓰인다). 창은 **놓는 순간**에만 만든다 — 누른 채 만들면
  // 새 창이 포커스를 가져가 진행 중인 포인터 드래그가 끊긴다.
  let armTimer: ReturnType<typeof setTimeout> | null = null;
  let armed = false;
  // 스프링 열기: 같은 대상 위에 SPRING_OPEN_MS 머물면 dwell 핸들러. 대상이 바뀌면 다시 센다.
  let dwellId: string | null = null;
  let dwellTimer: ReturnType<typeof setTimeout> | null = null;
  const setDwell = (id: string | null) => {
    if (id === dwellId) return;
    if (dwellTimer !== null) clearTimeout(dwellTimer);
    dwellTimer = null;
    dwellId = id;
    if (id === null) return;
    dwellTimer = setTimeout(() => {
      dwellTimer = null;
      for (const h of dwellHandlers) h(id);
    }, SPRING_OPEN_MS);
  };

  const setArmed = (on: boolean) => {
    armed = on;
    if (!ghost) return;
    (ghost.lastElementChild as HTMLElement).textContent = on ? (opts?.outsideLabel ?? label) : label;
    ghost.style.color = on ? "var(--accent)" : "var(--text)";
    ghost.style.outline = on ? "1.5px solid var(--accent)" : "";
  };
  const disarm = () => {
    if (armTimer !== null) clearTimeout(armTimer);
    armTimer = null;
    if (armed) setArmed(false);
  };

  // 손 아래 드롭 대상을 표시한다. pointermove 와, 가장자리 자동 스크롤이 내용을 민 프레임(손은 그대로인데 아래
  // 대상이 바뀐다)이 같이 부른다.
  let lastX = startX;
  let lastY = startY;
  const hoverAt = (x: number, y: number): HTMLElement | null => {
    clearHover();
    let target = findTargetAt(x, y, dragKind);
    if (target && opts?.skipTarget && target.getAttribute(TARGET_ATTR) === opts.skipTarget) target = null;
    if (target && folder) {
      const zone = folderDropZone(target, y, folder);
      if (zone) target.classList.add(zone === "inside" ? "note-drop-over" : `note-drop-${zone}`);
      else target = null;
    } else if (target) target.classList.add("note-drop-over");
    setDwell(target?.getAttribute(TARGET_ATTR) ?? null);
    return target;
  };
  // 가장자리 자동 스크롤(lib/edgeAutoScroll) — 화면 밖 칸반 열·긴 트리 아래쪽 폴더로 한 번의 드래그로 간다.
  const autoScroll = createEdgeAutoScroll(() => {
    if (ghost) hoverAt(lastX, lastY);
  });

  const onMove = (ev: PointerEvent) => {
    if (!ghost) {
      if (Math.abs(ev.clientX - startX) < DRAG_THRESHOLD_PX && Math.abs(ev.clientY - startY) < DRAG_THRESHOLD_PX) {
        return;
      }
      ghost = makeGhost(label, opts?.pin ?? false);
      // z-ok: 드래그 고스트(--z-drag)
      document.body.appendChild(ghost);
      document.body.style.cursor = "grabbing";
      // 드래그 중 텍스트 선택이 따라붙지 않도록.
      document.body.style.userSelect = "none";
      cancelLongPress();
      opts?.onDragStart?.();
    }
    // 핀 끝이 커서에 오도록 살짝 위로 띄운다.
    let left = ev.clientX + 8;
    let top = ev.clientY - ghost.offsetHeight - 4;
    if (onOutsideDrop) {
      // 가장자리·창 밖에서도 무장 문구가 보이도록 고스트를 뷰포트 안에 붙잡아 둔다.
      left = Math.max(0, Math.min(left, window.innerWidth - ghost.offsetWidth));
      top = Math.max(0, Math.min(top, window.innerHeight - ghost.offsetHeight));
    }
    ghost.style.left = `${left}px`;
    ghost.style.top = `${top}px`;

    lastX = ev.clientX;
    lastY = ev.clientY;
    const target = hoverAt(ev.clientX, ev.clientY);
    autoScroll.track(ev.clientX, ev.clientY);

    if (onOutsideDrop) {
      const outside = !target && isOutsideViewport(ev.clientX, ev.clientY, window.innerWidth, window.innerHeight);
      if (!outside) disarm();
      else if (!armed && armTimer === null) {
        armTimer = setTimeout(() => {
          armTimer = null;
          setArmed(true);
        }, DETACH_DWELL_MS);
      }
    }
  };

  // ev = null → 취소(드롭 없음). 창 blur·Escape 도 여기로 온다: 창 밖에서 놓아 pointerup 을 못 받거나
  // 포인터 캡처를 잃으면 리스너·무장 타이머·고스트가 남아 다음 움직임에 엉뚱한 드롭이 난다.
  const finish = (ev: PointerEvent | null) => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onCancel);
    window.removeEventListener("blur", onCancel);
    window.removeEventListener("keydown", onKey, true);
    if (cancelPendingDrag === cancelPending) cancelPendingDrag = null;
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
    autoScroll.stop();
    clearHover();
    setDwell(null);
    const wasArmed = armed;
    disarm();
    if (!ghost) return; // 임계값을 못 넘겼다 = 그냥 클릭
    ghost.remove();
    ghost = null;
    dragJustEnded = true;
    // 뒤따르는 click 은 같은 태스크에서 온다 — 그 뒤엔 풀어 둔다(다른 데서 놓아 click 이 안 오는 경우).
    setTimeout(() => {
      dragJustEnded = false;
    }, 0);
    if (!ev) return;
    if (folder) {
      const t = findTargetAt(ev.clientX, ev.clientY, "folder");
      const zone = t && folderDropZone(t, ev.clientY, folder);
      if (!t || !zone) return;
      const targetFolderId = (t.getAttribute(TARGET_ATTR) ?? "").slice("folder:".length);
      for (const h of folderHandlers) h(folder.id, targetFolderId, zone);
      return;
    }
    if (wasArmed && onOutsideDrop) {
      onOutsideDrop(ev.screenX, ev.screenY);
      return;
    }
    const targetId = findTargetAt(ev.clientX, ev.clientY, dragKind)?.getAttribute(TARGET_ATTR);
    if (!targetId || targetId === opts?.skipTarget) return;
    if (opts?.onChatDrop) {
      opts.onChatDrop();
      return;
    }
    for (const h of handlers) h(noteId, targetId, ev.clientX, ev.clientY, opts?.image, opts?.section);
  };
  const onUp = (ev: PointerEvent) => finish(ev);
  const onCancel = () => finish(null);
  const onKey = (ev: KeyboardEvent) => {
    if (ev.key === "Escape") finish(null);
  };

  const cancelPending = () => {
    if (!ghost) finish(null);
  };
  cancelPendingDrag?.(); // 앞 제스처의 대기 세션이 남았으면 정리(리스너 누수 방지)
  cancelPendingDrag = cancelPending;
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onCancel);
  window.addEventListener("blur", onCancel);
  window.addEventListener("keydown", onKey, true);
}
