import { useEffect, useReducer, useRef } from "react";
import type { Editor } from "@tiptap/core";

/**
 * 에디터 상태에서 뽑은 "그릴 때 쓰는 값"(keyOf)이 트랜잭션 뒤 달라졌을 때만 한 번 다시 그린다 — 모바일 독 슬롯과 데스크톱
 * 에디터 도크가 같이 쓴다(PLAN-2026-11-26-editor-dock, 두 번째 사용처가 생겨 MobileDockSlot 에서 올렸다).
 *
 * Tiptap v3 의 useEditor 는 트랜잭션마다 다시 그리지 않아서(shouldRerenderOnTransaction 기본 꺼짐) 캐럿만 옮겨도
 * "이미지 선택됨 → 크기 3단"·맥락 경로가 부모가 우연히 다시 그려질 때까지 안 바뀐다. 그려질 때의 값(진실)을 ref 에 두고,
 * 트랜잭션 뒤 값이 달라졌을 때만 bump. 키가 그대로면 아무것도 안 그리므로 한글 조합(IME) 중 입력은 리렌더가 없다.
 * useEditorState 를 안 쓰는 건 MobileNote 계열 테스트가 `@tiptap/react` 를 useEditor 만으로 목하기 때문이다.
 */
export function useEditorFlagsRefresh(editor: Editor, keyOf: (editor: Editor) => string): void {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const paintedRef = useRef("");
  const keyOfRef = useRef(keyOf);
  keyOfRef.current = keyOf;
  paintedRef.current = keyOf(editor);
  useEffect(() => {
    const sync = () => {
      if (editor.isDestroyed) return;
      if (keyOfRef.current(editor) !== paintedRef.current) bump();
    };
    editor.on("transaction", sync);
    return () => {
      editor.off("transaction", sync);
    };
  }, [editor]);
}
