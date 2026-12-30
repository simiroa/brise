import type { MouseEvent, PointerEvent } from "react";
import { isPhoneApp } from "../../../lib/env";
import { consumeDragClick, startNoteDrag } from "../../../lib/noteDrag";
import { displayTitle } from "../../../stores/notes";
import { useUiStore } from "../../../stores/ui";

/**
 * 챗 안의 노트 한 줄(노트 카드·근거·보기)이 노트로 행동하게 하는 손잡이(chat-answer-ui W7) — 끌어서 칸반·지도·관계도·첨부 줄·폴더에 놓고,
 * 우클릭·메뉴 키는 트리와 같은 노트 메뉴(폴더로 이동·상태…)를 연다. 이 메뉴가 끌기의 키보드 대체다.
 * 폰·터치는 끌지 않는다(스크롤과 다툰다) — 눌러 노트를 열면 거기에 같은 동작이 있고, 꾹 누르기는 메시지 메뉴 그대로다.
 */
export function chatNoteRow(noteId: string, title: string, onOpen: (noteId: string) => void) {
  const desktop = !isPhoneApp();
  return {
    onPointerDown: (e: PointerEvent) => {
      if (!desktop || e.pointerType === "touch") return;
      e.stopPropagation(); // 메시지의 꾹 누르기 메뉴가 끄는 도중 뜨지 않게 — 이 줄의 메뉴는 우클릭이다.
      startNoteDrag(e, noteId, displayTitle(title), { skipTarget: "chat:list" });
    },
    // 답 본문은 글자를 고를 수 있어(user-select: text) 끄는 동안 글이 긁히고, 긁힌 글은 다음 끌기를 브라우저의 글자 끌기로 만든다(실측) — 시작을 막는다.
    onMouseDown: (e: MouseEvent<HTMLElement>) => {
      if (!desktop || e.button !== 0) return;
      e.preventDefault();
      e.currentTarget.focus({ preventScroll: true });
    },
    onClick: () => {
      if (!consumeDragClick()) onOpen(noteId);
    },
    onContextMenu: (e: MouseEvent<HTMLElement>) => {
      if (!desktop) return;
      e.preventDefault();
      e.stopPropagation();
      // 메뉴 키·Shift+F10 은 좌표가 0 으로 올 수 있다 — 줄의 자리에 연다.
      const r = e.currentTarget.getBoundingClientRect();
      useUiStore.getState().openCtx(noteId, e.clientX || r.left + 16, e.clientY || r.top + 16);
    },
  };
}
