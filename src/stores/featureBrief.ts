import { create } from "zustand";

/**
 * 작동 안내 모달(FeatureBriefModal)의 열림 상태. 여는 쪽(제목 옆 ? · 넛지 칩 ⋯ · 빈 상태 링크 · 자동
 * 표시 판정)이 여럿이라 작은 전역 스토어 하나로 잇는다. 웹뷰(설정 창·본 창)마다 따로 돈다.
 */
interface FeatureBriefUiState {
  activeId: string | null;
  open: (id: string) => void;
  close: () => void;
}

export const useFeatureBriefStore = create<FeatureBriefUiState>((set) => ({
  activeId: null,
  open: (id) => set({ activeId: id }),
  close: () => set({ activeId: null }),
}));

/** 컴포넌트 밖(이벤트 핸들러·메뉴 항목)에서 여는 손잡이. */
export function openGuide(id: string): void {
  useFeatureBriefStore.getState().open(id);
}
