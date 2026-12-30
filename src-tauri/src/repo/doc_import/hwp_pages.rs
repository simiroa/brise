//! HWP(5.0)·HWPX·PDF 쪽 보기 — rhwp(MIT)로 쪽마다 SVG 를 그린다(open_bytes 가 형식을 스스로 판별한다). 첨부 미리보기(DocPreview)가 이 SVG 를 저장 없이 그대로 보여 준다.
//! 글자 구조를 HTML 로 옮기는 doc_import::hwpx 와 달리 **원본 쪽 모양 그대로**(표 테두리·병합·머리말·꼬리말)가 목적이라 편집은 못 한다.
//! 외부 형식 파서라 panic 이 앱 전체를 죽이지 않게 catch_unwind 로 감싼다(extraction.rs 의 pdf 와 같은 이유).

use crate::error::{AppError, AppResult};
use std::panic::{catch_unwind, AssertUnwindSafe};

/// 원본 파일 상한 — 이보다 크면 거절(메모리·시간 천장).
pub const MAX_FILE_BYTES: u64 = 100 * 1024 * 1024;
/// 한 번에 그리는 쪽 상한 — 넘으면 앞쪽만 그리고 잘렸다고 알린다.
pub const MAX_PAGES: u32 = 300;
/// 쪽 SVG 글자 수 합계 상한 — PDF 는 글자가 도형이라 한 쪽이 수백 KB~1MB 다. IPC 로 한 번에 넘기므로 합계로도 끊는다(넘으면 앞쪽만, 잘렸다고 알린다).
pub const MAX_TOTAL_SVG_BYTES: usize = 80 * 1024 * 1024;

pub struct RenderedPages {
    pub pages: Vec<String>,
    pub page_count: u32,
    pub truncated: bool,
}

/// 파일 → 쪽별 SVG. 읽기·파싱·렌더 실패는 Validation(사용자에게 보일 수 있는 문장), panic 도 같은 길로 접는다.
pub fn render_pages(file_path: &str) -> AppResult<RenderedPages> {
    let meta = std::fs::metadata(file_path).map_err(|e| AppError::Validation(format!("document read failed: {e}")))?;
    if meta.len() > MAX_FILE_BYTES {
        return Err(AppError::Validation("document file is too large".to_string()));
    }
    let bytes = std::fs::read(file_path).map_err(|e| AppError::Validation(format!("document read failed: {e}")))?;
    render_pages_from_bytes(&bytes)
}

pub fn render_pages_from_bytes(bytes: &[u8]) -> AppResult<RenderedPages> {
    let run = || -> Result<RenderedPages, String> {
        let opened = rhwp::service::DocumentService::new()
            .with_title_scan(false)
            .open_bytes(bytes, &rhwp::service::OpenOptions::new())
            .map_err(|e| e.to_string())?;
        let core = opened.into_core();
        let page_count = core.page_count();
        let take = page_count.min(MAX_PAGES);
        let mut pages = Vec::with_capacity(take as usize);
        let mut total = 0usize;
        for i in 0..take {
            let svg = core.render_page_svg_native(i).map_err(|e| e.to_string())?;
            total += svg.len();
            if total > MAX_TOTAL_SVG_BYTES && !pages.is_empty() {
                break;
            }
            pages.push(svg);
        }
        let truncated = (pages.len() as u32) < page_count;
        Ok(RenderedPages { pages, page_count, truncated })
    };
    match catch_unwind(AssertUnwindSafe(run)) {
        Ok(Ok(r)) => Ok(r),
        Ok(Err(msg)) => Err(AppError::Validation(format!("document render failed: {msg}"))),
        Err(_) => Err(AppError::Validation("document render failed: unsupported document".to_string())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 최소 PDF 한 쪽(글자 "Hi") — pdf-import 가 켜져 있어야 쪽이 나온다.
    fn tiny_pdf() -> Vec<u8> {
        let objs = [
            "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>".to_string(),
            "<< /Length 38 >>\nstream\nBT /F1 24 Tf 20 100 Td (Hi) Tj ET\nendstream".to_string(),
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_string(),
        ];
        let mut out = b"%PDF-1.4\n".to_vec();
        let mut offs = Vec::new();
        for (i, o) in objs.iter().enumerate() {
            offs.push(out.len());
            out.extend_from_slice(format!("{} 0 obj\n{}\nendobj\n", i + 1, o).as_bytes());
        }
        let xref = out.len();
        out.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", objs.len() + 1).as_bytes());
        for o in offs {
            out.extend_from_slice(format!("{:010} 00000 n \n", o).as_bytes());
        }
        out.extend_from_slice(format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{}\n%%EOF\n", objs.len() + 1, xref).as_bytes());
        out
    }

    #[test]
    fn pdf_renders_one_svg_page() {
        let r = render_pages_from_bytes(&tiny_pdf()).expect("pdf pages");
        assert_eq!(r.page_count, 1);
        assert!(r.pages[0].contains("<svg"));
    }

    #[test]
    fn garbage_is_a_validation_error_not_a_panic() {
        assert!(matches!(render_pages_from_bytes(b"not a hwp file at all"), Err(AppError::Validation(_))));
    }

    #[test]
    fn missing_file_is_a_validation_error() {
        assert!(matches!(render_pages("Z:/definitely/not/here.hwp"), Err(AppError::Validation(_))));
    }
}
