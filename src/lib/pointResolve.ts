// 포인트 풀기 — 본문(문자열)만 보는 순수 함수. 포인트 관문(bookmarks.ts)이 다시 내보낸다.
// 따로 둔 이유: 페이지 데이터 블록 렌더(viewBlock/build.tsx, 지연 청크)도 같은 판정을 써야 하는데 bookmarks.ts 는 스토어·IPC 를 끌고 온다.
import { resolveDiagramPoint } from "../components/diagram/model";
import { findPointText } from "./mdSerialize";
import { resolveSheetPoint } from "./sheet/points";

/** "pt-<id>" → id. 포인트 앵커가 아니면 null. */
export const pointIdOf = (anchor: string): string | null => (anchor.startsWith("pt-") && anchor.length > 3 ? anchor.slice(3) : null);

export interface PointResolution {
  status: "ok" | "broken";
  /** ok = 지금 값, broken = 마지막 값(없으면 라벨). */
  value: string;
  label: string;
}

/**
 * 포인트 풀기 — 종류별 순수 함수로 섹션 본문만 보고 판정한다(열려 있지 않은 섹션도).
 * 페이지 앵커(b-/h-)는 본문으로 못 풀어 ok·라벨을 돌려준다. 섹션이 없으면 끊어짐.
 */
export function resolvePoint(sec: { kind: string; body_md: string } | undefined, anchor: string, label: string): PointResolution {
  const broken = (value: string): PointResolution => ({ status: "broken", value: value || label, label });
  if (!sec) return broken("");
  const id = pointIdOf(anchor);
  if (!id) return { status: "ok", value: label, label };
  if (sec.kind === "sheet") {
    const r = resolveSheetPoint(sec.body_md, id);
    return r ? { ...r, value: r.value || (r.status === "broken" ? label : r.value), label } : broken("");
  }
  if (sec.kind === "diagram") {
    const r = resolveDiagramPoint(sec.body_md, id);
    return r ? { status: r.status, value: r.value || label, label } : broken("");
  }
  if (sec.kind === "text") {
    const text = findPointText(sec.body_md, id);
    return text === null ? broken("") : { status: "ok", value: text, label };
  }
  return { status: "ok", value: label, label };
}
