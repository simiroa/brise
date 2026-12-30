# Brise CLI 고급 작업 가이드 (MCP 범위 밖)

MCP 서버(`brise mcp`)는 안전 가드레일로 **38개 비파괴 도구**만 노출한다. 사용자가 **기존 본문 수정, 노트/섹션 삭제(휴지통), 폴더 생성·이동·이름 변경, 태그 병합** 등 MCP 밖의 작업을 **명시적으로 요청**했을 때만 이 가이드를 따른다.

## 필수 안전 원칙
1. **사전 확인 필수:** 삭제(`note_delete` · `section_delete`), 덮어쓰기(`section_update` · `note_update`), 영구 삭제(`note_purge` · `section_purge`) 전에는 대상 노트 제목·id와 변경 내용을 사용자에게 보여 주고 명시적 동의를 받는다.
2. **영구 삭제 회피:** 별도 지시가 없는 한 `note_purge` 대신 복구 가능한 휴지통 이동(`note_delete`)을 사용한다.
3. **데이터 폴더 분리:**
   - 릴리즈 앱(기본): `BRISE_DATA_DIR` 생략 시 `%APPDATA%\com.brise.app`
   - 개발 앱(`tauri:dev`): 반드시 `BRISE_DATA_DIR="%APPDATA%\com.brise.app.dev"` 지정

## 실행 형식
```bash
node "<brise.mjs 절대경로>" <커맨드> --flag value
# 복잡한 JSON 인자는 --args 또는 stdin(-) 사용
node "<brise.mjs 절대경로>" <커맨드> --args '{"id":"...","body_md":"..."}'
```

## 자주 쓰는 MCP 밖 커맨드
- **폴더 관리:** `folder_create --workspace_id <ws> --name <이름>`, `folder_rename --id <id> --name <새이름>`, `folder_move --id <id> --parent_id <부모|null>`
- **노트 수정 · 보관 · 휴지통:** `note_update --id <id> --title <제목>`, `note_archive --id <id>`, `note_delete --id <id>` (휴지통 이동), `note_restore --id <id>`
- **섹션 수정 · 정렬 · 휴지통:** `section_update --id <sec_id> --body_md <본문>` *(동시 편집 보호를 위해 가능하면 `expected_updated_at` 함께 전달)*, `section_delete --id <sec_id>`, `section_restore --id <sec_id>`
- **첨부 · 출처 제거:** `attachment_remove --id <att_id>`, `source_delete --id <src_id>`
- **전체 목록 확인:** `node "<brise.mjs 절대경로>" help` 또는 `commands.gen.json`(192개 HTTP 커맨드) 참조.
