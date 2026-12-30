/**
 * 추운 날 히어로를 누를 때 무슨 일이 일어나나 — "한 번 누르면 하나만"(SkyTapFx.pickTap) 규칙에 입김이 들어오는 자리.
 *
 * 추울 때(≤ BREATH_MAX_C, 모션 줄이기 아님):
 *   · 누르고 있기(HOLD_MS 이상, 거의 안 움직임) = 입김 — 구름·눈송이·잎은 **일어나지 않는다**(뒤따르는 click 은 삼킨다).
 *   · 김이 남아 있을 때 끌기(MOVE_PX 넘게 움직임) = 닦기. 글자(날짜·시각·기온·한마디) 위에서 시작한 끌기는 글자 선택이 가져간다.
 *   · 짧게 누르기(click) = pickTap 이 구름 변화 · 하늘 반응(별똥별·눈송이·잎) · 입김 중 하나를 무작위로 고른다. 장면에 구름도 하늘 반응도
 *     없으면(여름 아닌 맑은 낮 등) 입김이 그 자리를 채운다. 눈 ≤5° 는 구름 · 눈송이 · 입김 셋 중 하나.
 *   · 버튼·링크·입력 위의 누름은 입김에도 닦기에도 끼지 않는다.
 * 어느 경우에도 한 번의 누름이 두 가지를 일으키지 않는다.
 * 추울 때가 아니면 이 파일의 규칙은 쓰이지 않고 옛 동작(click → pickTap) 그대로다.
 */
import { BREATH_MAX_C } from "./fogGrid";

export const HOLD_MS = 280;
export const MOVE_PX = 6;

/** 입김이 나오는 날씨인가 — 기온을 모르면(null) 나오지 않는다. */
export const breathOn = (tempC: number | null | undefined, reducedMotion: boolean): boolean => !reducedMotion && typeof tempC === "number" && Number.isFinite(tempC) && tempC <= BREATH_MAX_C;

export type PressKind = "breath" | "rub" | "native" | "tap";

/**
 * 한 번의 누름이 지금까지 한 일로 무엇인지 — moved: 누른 자리에서 MOVE_PX 넘게 움직임, heldMs: 누르고 있는 시간,
 * fogLeft: 김이 남아 있음, onText: 글자 위에서 시작함.
 */
export function pressKind(a: { moved: boolean; heldMs: number; fogLeft: boolean; onText: boolean }): PressKind {
  if (a.moved) return a.fogLeft && !a.onText ? "rub" : "native";
  return a.heldMs >= HOLD_MS ? "breath" : "tap";
}
