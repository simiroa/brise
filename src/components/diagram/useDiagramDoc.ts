// 관계도 섹션 하나의 문서 상태 — 모델 + 되돌리기 + 디바운스 저장. 저장 경로는 기존 섹션들과 같다:
// `updateSectionBody` + `patchSectionBodyCache` + `registerFlush`(창 닫기/탭 전환 전에 마무리).
import { useCallback, useEffect, useRef, useState } from "react";
import type { Section } from "../../lib/commands.gen";
import { useNotesStore } from "../../stores/notes";
import { patchSectionBodyCache } from "../../lib/sectionBodyCache";
import { isSectionGated } from "../../lib/sectionTokens";
import { clearSaveFailed, markSaveFailed } from "../../lib/sectionSaveFailures";
import { registerFlush } from "../../lib/invoke";
import { emptyDiagram, parseMap, refreshPointLasts, serializeMap, type DiagramV2 } from "./model";

const SAVE_DEBOUNCE_MS = 700;
const HISTORY_MAX = 100;

export interface DiagramDoc {
  d: DiagramV2;
  /** `merge`: 되돌리기 단계를 새로 쌓지 않고 직전 단계에 합친다(방금 만든 노드에 이름을 붙이는 편집 등).
   *  `silent`: 이력과 무관하게 저장만(보기 전환처럼 "편집"이 아닌 상태 기록). */
  apply: (next: DiagramV2, opts?: { merge?: boolean; silent?: boolean }) => void;
  undo: () => void;
  redo: () => void;
  /** 직전 단계를 되돌리되 redo 에 남기지 않는다 — 방금 만든 빈 노드 취소처럼 "없던 일"로 만들 때. */
  drop: () => void;
  /** 대기 중인 디바운스 저장을 지금 끝낸다(다른 쪽 대기 편집을 apply 한 뒤 창 닫기 flush 에 쓴다). */
  flush: () => Promise<void> | undefined;
  canUndo: boolean;
  canRedo: boolean;
  /** 본문이 비어 있거나 v1(옛 형식)이라 빈 관계도로 열었나 — 첫 편집 때 v2 로 덮어쓴다(R9). */
  fresh: boolean;
}

const contentLocked = () => useNotesStore.getState().activeNote?.note?.content_locked ?? false;

export function useDiagramDoc(section: Section): DiagramDoc {
  const [d, setD] = useState<DiagramV2>(() => parseMap(section.body_md) ?? emptyDiagram());
  const [undoN, setUndoN] = useState(0);
  const [redoN, setRedoN] = useState(0);
  const dRef = useRef(d);
  const undoRef = useRef<DiagramV2[]>([]);
  const redoRef = useRef<DiagramV2[]>([]);
  // savedRef: 마지막으로 저장소에 보낸(또는 받은) 본문. dirtyRef: 아직 못 보낸 편집이 있다.
  const savedRef = useRef(section.body_md);
  const dirtyRef = useRef(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [fresh, setFresh] = useState(() => parseMap(section.body_md) === null);

  const saveNow = useCallback(
    async (text: string): Promise<void> => {
      const prevSaved = savedRef.current;
      savedRef.current = text;
      dirtyRef.current = false;
      const saved = useNotesStore.getState().updateSectionBody(section.id, text);
      patchSectionBodyCache(section.id, text);
      let rejected = false;
      try {
        await saved;
      } catch {
        // 초안 노트의 ensureMaterialized 거절 — call() 이 토스트했다. 아래에서 일반 실패와 같이 처리한다.
        rejected = true;
      }
      if (isSectionGated(section.id)) return;
      if (rejected || useNotesStore.getState().savedState === "failed") {
        // 그 사이 더 새 본문을 보냈다면(savedRef 가 달라짐) 건드리지 않는다.
        if (savedRef.current === text) {
          savedRef.current = prevSaved;
          dirtyRef.current = true;
        }
        markSaveFailed(section.id);
      } else {
        clearSaveFailed(section.id);
      }
    },
    [section.id],
  );

  const flushSave = useCallback((): Promise<void> | undefined => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    return dirtyRef.current ? saveNow(serializeMap(dRef.current)) : undefined;
  }, [saveNow]);

  useEffect(() => {
    const unregister = registerFlush(async () => {
      await flushSave();
    });
    return () => {
      unregister();
      void flushSave();
    };
  }, [flushSave]);

  const commit = useCallback(
    (edited: DiagramV2) => {
      // 모든 편집·undo·redo 가 지나는 한 지점 — 첫 편집이 시작 예시 표지를 지운다.
      let next = edited;
      if (next.starter) {
        const { starter: _starter, ...rest } = next;
        next = rest;
      }
      next = refreshPointLasts(next); // 포인트 last = 저장 때 노드 라벨(PLAN-2026-12-07-points P3)
      dRef.current = next;
      dirtyRef.current = true;
      setD(next);
      setFresh(false);
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => {
        saveTimer.current = null;
        void saveNow(serializeMap(dRef.current));
      }, SAVE_DEBOUNCE_MS);
    },
    [saveNow],
  );

  const apply = useCallback(
    (next: DiagramV2, opts?: { merge?: boolean; silent?: boolean }) => {
      if (contentLocked() || next === dRef.current) return;
      if (opts?.silent) {
        commit(next);
        return;
      }
      if (!opts?.merge || !undoRef.current.length) {
        undoRef.current = [...undoRef.current.slice(-(HISTORY_MAX - 1)), dRef.current];
        setUndoN(undoRef.current.length);
      }
      redoRef.current = [];
      setRedoN(0);
      commit(next);
    },
    [commit],
  );

  /** 되돌린 문서에도 지금의 포인트를 싣는다 — 노드 id 로만 가리키므로 늘 현재 것이 맞고, 빼면 첨부 행만 남는다. */
  const keepPoints = (doc: DiagramV2): DiagramV2 => {
    const { points: _old, ...rest } = doc;
    return dRef.current.points ? { ...rest, points: dRef.current.points } : rest;
  };

  const undo = useCallback(() => {
    if (contentLocked() || !undoRef.current.length) return;
    const prev = undoRef.current[undoRef.current.length - 1];
    undoRef.current = undoRef.current.slice(0, -1);
    redoRef.current = [...redoRef.current, dRef.current];
    setUndoN(undoRef.current.length);
    setRedoN(redoRef.current.length);
    commit(keepPoints(prev));
  }, [commit]);

  const drop = useCallback(() => {
    if (contentLocked() || !undoRef.current.length) return;
    const prev = undoRef.current[undoRef.current.length - 1];
    undoRef.current = undoRef.current.slice(0, -1);
    setUndoN(undoRef.current.length);
    commit(keepPoints(prev));
  }, [commit]);

  const redo = useCallback(() => {
    if (contentLocked() || !redoRef.current.length) return;
    const next = redoRef.current[redoRef.current.length - 1];
    redoRef.current = redoRef.current.slice(0, -1);
    undoRef.current = [...undoRef.current, dRef.current];
    setUndoN(undoRef.current.length);
    setRedoN(redoRef.current.length);
    commit(keepPoints(next));
  }, [commit]);

  // 바깥에서 본문이 바뀌었다(다른 기기 동기화·복원). 우리가 보낸/받은 본문과 다르면 다시 읽고 이력을 비운다.
  useEffect(() => {
    if (section.body_md === savedRef.current || dirtyRef.current) return;
    savedRef.current = section.body_md;
    const parsed = parseMap(section.body_md);
    const next = parsed ?? emptyDiagram();
    dRef.current = next;
    setD(next);
    setFresh(parsed === null);
    undoRef.current = [];
    redoRef.current = [];
    setUndoN(0);
    setRedoN(0);
  }, [section.body_md]);

  return { d, apply, undo, redo, drop, flush: flushSave, canUndo: undoN > 0, canRedo: redoN > 0, fresh };
}
