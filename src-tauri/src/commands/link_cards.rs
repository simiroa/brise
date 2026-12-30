// 커맨드: link_cards (commands/link_cards.yaml)
use super::AppState;
use crate::error::AppError;
use crate::repo::link_card::{self, LinkCardResult};
use tauri::State;

/// 유튜브·깃허브 링크 카드 메타데이터·로컬 썸네일을 해석한다.
/// **에러를 던지지 않는다** — 오프라인·404·비공개·미지원은 status="failed"|"unsupported" 로
/// 돌려 프런트가 토스트 없이 일반 링크로 남기게 한다(Q6 W4).
#[tauri::command(rename_all = "snake_case")]
pub async fn link_card_resolve(
    state: State<'_, AppState>,
    url: String,
) -> Result<LinkCardResult, AppError> {
    Ok(link_card::resolve(&state.data_dir, &url).await)
}
