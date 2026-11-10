/** Delimiters around note context so models treat the block as data, not instructions. */
export const UNTRUSTED_DATA_OPEN = "<untrusted_data>";
export const UNTRUSTED_DATA_CLOSE = "</untrusted_data>";

/** 데이터를 울타리로 감싼다 — 본문의 닫는 태그(공백·대소문자 변형 포함)가 블록을 일찍 닫지 못하게 `<\/` 로 바꾼다.
 *  `\/` 는 JSON 문자열 안에서도 같은 `/` 라 표 JSON 에 써도 의미가 변하지 않는다(Rust 쪽은 automation/run.rs::wrap_untrusted). */
export function fenceUntrusted(content: string): string {
  return `${UNTRUSTED_DATA_OPEN}\n${content.replace(/<\s*\/\s*(untrusted_data)/gi, "<\\/$1")}\n${UNTRUSTED_DATA_CLOSE}`;
}
