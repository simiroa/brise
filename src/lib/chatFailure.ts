/**
 * 채팅 전송 실패 사유 분류 — 폰(원격)에서 "잘 안 됐어요" 한 줄로는 디버깅이 안 되므로, 프로바이더/게이트가
 * 돌려준 메시지(transport.rs::check_ai_status 문구 포함)에서 범주만 뽑아 사용자에게 보이고 진단 로그에도
 * 같은 범주를 남긴다. 노트 본문은 이 입력에 없다(에러 메시지만).
 */
export type ChatFailureKind = "busy" | "quota" | "auth" | "privacy" | "timeout" | "network" | "empty" | "profile_cap" | "unknown";

export function classifyChatFailure(message: string): ChatFailureKind {
  const m = message.toLowerCase();
  // 프로필 하루 호출 한도(Rust gateway::PROFILE_CAP_CODE) — 오류 메시지 접두사가 안정 계약. 다른 범주 낱말과 섞이기 전에 먼저.
  if (m.includes("profile_cap_reached")) return "profile_cap";
  // C2 — 같은 노트북의 챗 턴이 이미 도는 중(서버 chat_busy). 다른 범주의 낱말과 섞이기 전에 먼저.
  if (m.includes("chat_busy")) return "busy";
  if (/\b429\b|rate.?limit|quota|too many requests|resource.?exhausted/.test(m)) return "quota";
  if (/\b40[13]\b|api key|unauthor|forbidden|permission/.test(m)) return "auth";
  if (/ai_enabled|privacy|consent/.test(m)) return "privacy";
  if (/timed? ?out|timeout|deadline/.test(m)) return "timeout";
  if (/failed to fetch|network|connect|dns|unreachable|refused|offline|\b50[234]\b|unavailable/.test(m)) return "network";
  if (/is empty|no json object|empty/.test(m)) return "empty";
  return "unknown";
}

/** 진단 로그/화면용 짧은 사유 — 앞 120자만(프로바이더 본문은 이미 서버에서 마스킹·300자 캡). */
export function chatFailureDetail(message: string): string {
  return message.replace(/\s+/g, " ").trim().slice(0, 120);
}

/**
 * 실패 카드에 보일 원문 에러 — API 키·토큰처럼 보이는 문자열을 가린다(서버 마스킹과 별개로 화면 쪽 한 겹 더).
 * 줄바꿈·들여쓰기는 남기고(JSON 본문이 읽히게) 길이만 자른다.
 */
export function redactSecrets(message: string, max = 1500): string {
  const hide = "••••";
  return message
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${hide}`)
    .replace(/(["']?(?:api[_-]?key|token|secret|authorization|password|key)["']?\s*[:=]\s*["']?)[^\s"',}&]{6,}/gi, `$1${hide}`)
    .replace(/([?&](?:key|api_key|token|access_token)=)[^&\s"']+/gi, `$1${hide}`)
    .replace(/\b(?:sk|pk|rk|AIza|ghp|gho|xox[abp])[-_A-Za-z0-9]{12,}/g, hide)
    .replace(/\b[A-Za-z0-9_-]{40,}\b/g, hide)
    .trim()
    .slice(0, max);
}
