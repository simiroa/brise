// 본문을 다시 칠하는 것(paintSectionBody)은 undo 이력 밖이다. 예외: 사용자가 시킨 본문 교체(AI·가져오기) 직후의
// 칠하기 한 번 — Ctrl+Z 로 되돌릴 수 있어야 한다. 의존 없는 작은 모듈이라 쓰는 쪽(lib)이 에디터를 끌어오지 않는다.
let pending: string | null = null;

export const keepNextRepaintUndoable = (sectionId: string): void => {
  pending = sectionId;
};

/** 다음 칠하기가 소비한다 — 다른 섹션을 칠해도 지워지므로 남은 표시가 섹션 전환을 undo 대상으로 만들지 않는다. */
export const takeRepaintUndoable = (sectionId: string | undefined): boolean => {
  const hit = !!sectionId && sectionId === pending;
  pending = null;
  return hit;
};
