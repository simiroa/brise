// 새 관계도의 시작 본문 — 텍스트 몇 줄(text.ts 문법)이 전부다. 템플릿 갤러리는 없다(R8).
// 시드 문구는 i18n(diagram.starter_*)에서 와서 앱 언어로 시작한다.
import { t } from "../../i18n/t";
import { emptyDiagram, serializeMap, type DiagramV2 } from "./model";
import { parseText } from "./text";

export const STARTER_IDS = ["mind", "concept", "pipeline"] as const;
export type StarterId = (typeof STARTER_IDS)[number];


/** 시작 템플릿의 텍스트(편집 가능한 문법 그대로). */
export const starterText = (id: StarterId): string => t(`diagram.starter_${id}_text`);

export function starterDiagram(id: StarterId): DiagramV2 {
  const r = parseText(starterText(id));
  return r.ok ? { ...r.diagram, starter: id } : emptyDiagram();
}

export const starterBody = (id: StarterId): string => serializeMap(starterDiagram(id));

/** 새 관계도 섹션의 본문 — 비어 있으면 빈 v2 관계도(열자마자 첫 노드 입력이 뜬다). */
export function diagramBody(bodyMd?: string): string {
  return bodyMd && bodyMd.trim() ? bodyMd : serializeMap(emptyDiagram());
}
