// 관계도 소환 — 노트 안 단축키 하나로 관계도 섹션을 크게 연다(없으면 만든다). PLAN-2026-10-30 O4.
// 선택한 글이 있으면 그 글(목록 들여쓰기 = 트리)이 노드로 들어간다. 편집기(EditorPanel)가 자기 섹션 동사를 넘겨 부른다.
import type { Section } from "../../lib/commands.gen";
import { call, emitNotice } from "../../lib/invoke";
import { t } from "../../i18n/t";
import { patchSectionBodyCache } from "../../lib/sectionBodyCache";
import { useNotesStore, markSnapshotDirty } from "../../stores/notes";
import { useUiStore } from "../../stores/ui";
import { emptyDiagram, parseMap, serializeMap, type DiagramV2 } from "./model";
import { parseOutline } from "./text";
import { diagramBody } from "./starters";

/** 단축키(키 이벤트 → 소환 여부). Ctrl/⌘+Shift+M — 앱 전역·TipTap 기본 바인딩과 겹치지 않는 자리. */
export const isSummonKey = (e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">): boolean =>
  (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "m";

/** `add` 의 노드를 `base` 뒤에 루트로 붙인다(id 는 겹치지 않게 다시 매긴다). 위치는 버리고 마인드맵 배치가 다시 놓는다. */
export function appendDiagram(base: DiagramV2, add: DiagramV2): DiagramV2 {
  const ids = new Map<string, string>();
  let n = base.nodes.reduce((m, x) => Math.max(m, Number(/^n(\d+)$/.exec(x.id)?.[1] ?? 0)), 0);
  let e = base.edges.reduce((m, x) => Math.max(m, Number(/^e(\d+)$/.exec(x.id)?.[1] ?? 0)), 0);
  for (const x of add.nodes) ids.set(x.id, `n${++n}`);
  return {
    ...base,
    nodes: [
      ...base.nodes,
      ...add.nodes.map((x) => ({ ...x, id: ids.get(x.id)!, ...(x.parent ? { parent: ids.get(x.parent)! } : {}) })),
    ],
    edges: [...base.edges, ...add.edges.map((x) => ({ ...x, id: `e${++e}`, from: ids.get(x.from)!, to: ids.get(x.to)! }))],
  };
}

export interface SummonDeps {
  /** 선택한 글의 마크다운(없으면 ""). 편집기가 있을 때만 호출자가 채운다. */
  selectionMd: string;
  appendSectionLocally: (noteId: string, sec: Section) => void;
  switchSection: (sec: Section) => Promise<void>;
}

export async function summonDiagram({ selectionMd, appendSectionLocally, switchSection }: SummonDeps): Promise<void> {
  const store = useNotesStore.getState();
  if (store.activeNote?.note.content_locked) {
    emitNotice(t("editor.content_locked_tooltip"));
    return;
  }
  const noteId = await store.ensureMaterialized();
  if (!noteId) {
    emitNotice(t("editor.note_required_for_section"));
    return;
  }
  const seed = selectionMd.trim() ? parseOutline(selectionMd) : null;
  const existing = useNotesStore.getState().activeNote?.sections.find((s) => s.kind === "diagram");

  // "크게": 어시스트·첨부를 접어 편집기만 넓게.
  useUiStore.setState({ previewCollapsed: true, attachmentsCollapsed: true });

  if (existing) {
    if (seed && seed.nodes.length) {
      const merged = serializeMap(appendDiagram(parseMap(existing.body_md) ?? emptyDiagram(), seed));
      await useNotesStore.getState().updateSectionBody(existing.id, merged);
      patchSectionBodyCache(existing.id, merged);
      const n = useNotesStore.getState().activeNote;
      if (n) useNotesStore.setState({ activeNote: { ...n, sections: n.sections.map((s) => (s.id === existing.id ? { ...s, body_md: merged } : s)) } });
      emitNotice(t("diagram.summon_seeded"));
      await switchSection({ ...existing, body_md: merged });
      return;
    }
    await switchSection(existing);
    return;
  }

  const body = diagramBody(seed && seed.nodes.length ? serializeMap(seed) : undefined);
  const sec = await call<Section>("section_create_with_body", { note_id: noteId, body_md: body, kind: "diagram" });
  appendSectionLocally(noteId, sec);
  markSnapshotDirty();
  if (seed && seed.nodes.length) emitNotice(t("diagram.summon_seeded"));
  await switchSection(sec);
}
