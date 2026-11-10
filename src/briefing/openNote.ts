/**
 * 브리프 안에서 "이 노트를 연다" 의 단일 통로(PLAN-2026-11-08-brief-tab W2).
 *
 * 카드·축·인용이 `requestOpenNoteInMain`(Tauri emit "pet-open-note")을 각자 import 해 부르면 호스트마다 다르게 열어야 하는
 * 노트 열기를 카드마다 고쳐야 한다. 호스트(`Brief` 의 host)가 하나의 함수를 컨텍스트로 내려 주고 카드는 `useOpenNote()` 만 쓴다:
 *   - window: 본 창으로 요청(emit) — 이 창의 스토어로 노트를 열면 안 된다(창마다 zustand 스토어가 따로)
 *   - tab: 메인 창 안이므로 노트 스토어로 직접 연다(BriefTab 이 onOpenNote 로 주입)
 *   - mobile(W8): 라우팅
 * 컨텍스트 밖(테스트·단독 렌더)의 기본값은 window 동작이다 — 기존 동작 그대로.
 */
import { createContext, useContext } from "react";
import { requestOpenNoteInMain } from "../lib/openNoteInMain";

export type OpenNote = (noteId: string) => void | Promise<void>;

export const OpenNoteContext = createContext<OpenNote>(requestOpenNoteInMain);

export const useOpenNote = (): OpenNote => useContext(OpenNoteContext);

/**
 * 읽기·체크 전용 호스트(폰, PLAN-2026-11-08 W8 · D22) — 습관 추가/수정 폼·설정 톱니·날씨 설정 링크처럼 데스크톱 창/쓰기 경로에 닿는 조작을 숨긴다.
 * 습관 체크·보기는 그대로. 컨텍스트 밖 기본값은 false(기존 동작).
 */
export const BriefReadOnlyContext = createContext(false);

export const useBriefReadOnly = (): boolean => useContext(BriefReadOnlyContext);

/**
 * 브리프가 지금 보이는가(N1, W11) — 대시보드에서 다른 탭으로 가면 브리프 페인은 `display:none` 으로 마운트된 채 남는다. 숨은 동안 `useLoad`(조회·포커스 재조회)와
 * `useNow`(분 틱)가 멈추고, 다시 보이는 순간 한 번 다시 읽는다. 독립 창·폰은 항상 true(기본값).
 */
export const BriefActiveContext = createContext(true);

export const useBriefActive = (): boolean => useContext(BriefActiveContext);

