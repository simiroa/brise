// repo/ai/redact.rs — 클라우드로 보내기 직전 비밀값·개인정보 가림(PLAN-2026-10-08 R12). JS 거울: scripts/automation-eval/redact.mjs.
// 두 구현이 갈라지면 **이 파일이 SSOT**다. 정규식은 조각을 이어 붙여 만든다 — 소스에 토큰 접두를 그대로 두면 비밀값
// 스캐너(GitHub 푸시 보호)가 오탐한다. 로컬(루프백 Ollama)로 가는 호출은 호출자가 건너뛴다.
use regex::Regex;
use std::sync::OnceLock;

pub const REDACTED: &str = "[가림]";

fn patterns() -> &'static [(&'static str, Regex)] {
    static P: OnceLock<Vec<(&'static str, Regex)>> = OnceLock::new();
    P.get_or_init(|| {
        let sk = ["s", "k-"].concat();
        let gh = ["g", "h"].concat();
        let akia = ["AK", "IA"].concat();
        let asia = ["AS", "IA"].concat();
        let eyj = ["ey", "J"].concat();
        // 순서가 중요하다: 블록(PEM) → Bearer(뒤의 JWT 까지 한 건) → JWT → 키 모양 → 이메일.
        let list: Vec<(&'static str, String)> = vec![
            ("pem", r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----".to_string()),
            ("bearer", r"\b[Bb]earer\s+[A-Za-z0-9\-._~+/]{16,}=*".to_string()),
            ("jwt", format!(r"\b{eyj}[A-Za-z0-9_-]{{8,}}\.[A-Za-z0-9_-]{{8,}}\.[A-Za-z0-9_-]{{8,}}")),
            ("openai", format!(r"\b{sk}[A-Za-z0-9_-]{{20,}}")),
            ("github", format!(r"\b(?:{gh}[pousr]_[A-Za-z0-9]{{30,}}|github_pat_[A-Za-z0-9_]{{22,}})")),
            ("aws", format!(r"\b(?:{akia}|{asia})[A-Z0-9]{{16}}\b")),
            ("email", r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}".to_string()),
        ];
        list.into_iter().map(|(k, re)| (k, Regex::new(&re).expect("redact pattern"))).collect()
    })
}

/// 비밀값·개인정보 모양을 `[가림]` 으로 바꾼다. → (바뀐 텍스트, 가린 건수)
pub fn redact(text: &str) -> (String, usize) {
    let mut out = text.to_string();
    let mut count = 0;
    for (_, re) in patterns() {
        let n = re.find_iter(&out).count();
        if n > 0 {
            count += n;
            out = re.replace_all(&out, REDACTED).into_owned();
        }
    }
    (out, count)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_key_shapes_emails_and_private_key_blocks_and_counts_them() {
        let openai = ["s", "k-", "abcdefghijklmnopqrstuvwx1234"].concat();
        let aws = ["AK", "IA", "ABCDEFGHIJKLMNOP"].concat();
        let pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIB\n-----END RSA PRIVATE KEY-----";
        let src = format!("키 {openai} 와 {aws}, 메일 me@example.com, {pem} 끝");
        let (out, n) = redact(&src);
        assert_eq!(n, 4, "{out}");
        assert!(!out.contains(&openai) && !out.contains(&aws) && !out.contains("me@example.com") && !out.contains("PRIVATE KEY"));
        assert_eq!(out.matches(REDACTED).count(), 4);
    }

    #[test]
    fn leaves_ordinary_text_alone() {
        assert_eq!(redact("오늘 카페에서 sky-blue 노트를 썼다"), ("오늘 카페에서 sky-blue 노트를 썼다".to_string(), 0));
    }
}
