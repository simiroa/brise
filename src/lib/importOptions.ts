// 가져오기 대상 선택 — TitleBar "가져오기" 메뉴의 "새 섹션으로 / 첨부로만". 가져오기 한 번(배치)에 모달 한 번.
// (PDF 글자/쪽 모양·HWPX 방법 선택은 2026-12-06 폐기 — PDF 는 항상 글자, HWPX 는 항상 서식 글자.) 모달은 components/ImportOptionsModal.
import { create } from "zustand";

export type ImportTarget = "sections" | "attach";

export interface ImportAskRequest {
  files: string[];
  resolve: (r: ImportTarget | null) => void;
}
export const useImportAsk = create<{ req: ImportAskRequest | null }>(() => ({ req: null }));

/** 새 섹션으로 / 첨부로만 을 묻는다. null = 취소. */
export function askImportTarget(files: string[]): Promise<ImportTarget | null> {
  return new Promise((resolve) => {
    useImportAsk.setState({ req: { files, resolve } });
  });
}
