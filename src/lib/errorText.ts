import { t } from '../i18n/t';

export interface FriendlyError {
  title: string;
  message: string;
}

/**
 * Returns a friendly, localized title for an error code (instead of technical codes like "IO", "DB", "VALIDATION").
 */
export function getFriendlyErrorTitle(code: string): string {
  const upper = (code || '').toUpperCase();
  switch (upper) {
    case 'VALIDATION':
      return t('errors.code_validation');
    case 'CONFLICT':
      return t('errors.code_conflict');
    case 'NOT_FOUND':
      return t('errors.code_not_found');
    case 'IO':
      return t('errors.code_io');
    case 'DB':
      return t('errors.code_db');
    default:
      return t('errors.code_generic');
  }
}

/**
 * Rewrites raw technical error text into user-friendly localized messages.
 * User-facing messages (e.g. containing Korean or already structured) are preserved untouched.
 */
export function getFriendlyErrorMessage(code: string, message: string): string {
  if (!message) return '';

  // 1. Language-independent technical markers (checked first before Hangul check,
  // so Korean Windows OS errors like "(os error 32)" or HTTP status errors are properly rewritten)

  // Windows file sharing / access violation: os error 32 / 5, "used by another process"
  if (/(?:os error 32\b|os error 5\b|used by another process|access is denied)/i.test(message)) {
    return t('errors.win_file_busy');
  }

  // DOCX 63 column limit
  if (/(?:too many columns for docx|max 63|exceeds 63 columns)/i.test(message)) {
    return t('errors.docx_cols_limit');
  }

  // Encrypted document
  if (/encrypted/i.test(message)) {
    return t('errors.encrypted_file');
  }

  // Invalid docx
  if (/not a valid docx/i.test(message)) {
    return t('errors.invalid_docx');
  }

  // SQLite busy / locked
  if (/(?:database is locked|sqlite.*busy)/i.test(message)) {
    return t('errors.sqlite_busy');
  }

  // SQLite no such table
  if (/no such table/i.test(message)) {
    return t('errors.sqlite_no_such_table');
  }

  // HTTP status 429 rate limit
  if (/(?:status\s*429\b|429\s*too\s*many)/i.test(message)) {
    return t('errors.net_rate_limit');
  }

  // HTTP status 5xx server error
  if (/(?:status\s*5\d\d\b|5\d\d\s*server\s*error|internal\s*server\s*error|bad\s*gateway|service\s*unavailable|gateway\s*timeout)/i.test(message)) {
    return t('errors.net_server_error');
  }

  // 폴더 규칙 위반(Rust/DB 트리거가 붙이는 접두) — 영어 원문 대신 이유를 말한다. 부분 일치: rusqlite 가 트리거 문구를 감쌀 수 있다.
  if (message.includes('folder_nesting:')) return t('errors.folder_nesting');
  if (message.includes('brain_bundle_locked:')) return t('errors.brain_bundle_locked');
  if (message.includes('folder_ai_role:')) return t('errors.folder_ai_role');
  if (message.includes('folder_wiki_taken:')) return t('errors.folder_wiki_taken');
  if (message.includes('collect_feed_invalid:')) return t('errors.collect_feed_invalid');
  // 내용 잠긴 노트의 섹션 쓰기(repo::sections::ensure_unlocked) — 에디터 잠금 툴팁과 같은 문구.
  if (message.includes('content_locked:')) return t('editor.content_locked_tooltip');

  // 챗의 섹션 고치기 제안 — 제안 뒤 섹션이 바뀌었다(commands::pet CHAT_SECTION_CHANGED). 카드와 같은 문구.
  if (message.includes('chat_section_changed:')) return t('search.chat_write_changed_since');

  // 2. Leave user-facing messages untouched (e.g. contains Hangul and didn't match technical patterns above)
  if (/[가-힣]/.test(message)) {
    return message;
  }

  const upper = (code || '').toUpperCase();

  // 3. Developer-shaped text from any code — IPC arg errors ("invalid args `id` for command `note_get`"),
  // unknown commands, and "<thing> not found: <id>" with a raw id. These reached toasts verbatim
  // (2026-10-29 visual QA). The original text is already in the diag log via logError().
  if (/`|invalid args|^command \S+ not found|not found: \S|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i.test(message)) {
    return upper === 'NOT_FOUND' ? t('errors.not_found_fallback') : t('errors.technical_fallback');
  }

  // 4. Broad word patterns — only for technical error codes (IO, DB) where message is not Korean user-facing text
  if (upper === 'IO' || upper === 'DB') {
    // Network: timeout / timed out
    if (/(?:timed?\s*out|timeout)/i.test(message)) {
      return t('errors.net_timeout');
    }

    // Network: connection refused / dns / network error
    if (/(?:connection\s*refused|dns\b|network\b|failed\s*to\s*connect|connection\s*reset)/i.test(message)) {
      return t('errors.net_connection_failed');
    }

    // 4. Raw technical error text from IO or DB (pure ASCII / stack-like / OS error)
    return t('errors.technical_fallback');
  }

  // Otherwise, assume it's already a descriptive message written for users (e.g. VALIDATION, NOT_FOUND, NETWORK, or custom)
  return message;
}

export function formatFriendlyError(error: { code: string; message: string }): FriendlyError {
  const message = getFriendlyErrorMessage(error.code, error.message);
  // 원문을 숨기고 대체 문구로 바꿨으면 코드별 제목("입력 확인" 등)도 근거를 잃는다 — 일반 제목으로.
  const title = message === t('errors.technical_fallback') ? getFriendlyErrorTitle('') : getFriendlyErrorTitle(error.code);
  return { title, message };
}
