# Brise 상황별 워크플로 레시피

MCP 프롬프트(`prompts/get`)와 동일한 절차를 직접 실행할 때 참고한다. 모든 절차는 `workspace_list`로 `active_id`를 확인하는 것으로 시작한다.

## 1. 아침 브리핑 (`morning-briefing`)
1. 병렬 조회:
   - `schedule_today` (오늘 알림·지연 일정)
   - `dashboard_board` (칸반 상태별 노트 및 미완료 체크박스 할 일)
   - `habit_today` · `routine_today` (오늘 해야 할 습관·루틴)
   - `briefing_recent_notes` (최근 7일 직접 편집한 노트)
   - `collected_recent` (최근 24시간 RSS·웹 수집 글)
   - `brain_digest` (전일 이후 세컨드 브레인 정리 건수) · `brain_proposals` (검토 대기)
   *(클라이언트가 MCP 리소스를 지원하면 `brise://today`로 한 번에 스냅샷을 읽을 수 있다.)*
2. 출력 구성: ① 오늘 일정·마감 ② 미완료 할 일·습관·루틴 ③ 이어서 볼 최근 작업 ④ 주목할 수집 글·세컨드 브레인 제안.
3. 완료 기준: 근거 없는 항목을 지어내지 않고, 체크를 요청받으면 `todo_toggle` / `habit_check` / `routine_toggle`로 즉시 반영한다.

## 2. 리서치 캡처 · 구조화 저장 (`research-capture`)
1. `notebook_context_get`으로 노트북 맥락(기준·진행 중)을 파악하고, `search_notes`로 중복 노트를 먼저 찾는다.
2. 저장 위치 결정:
   - **빠른 메모·분류 위임(또는 앱 미실행):** `knowledge_drop(client, title, body)` → `'정리 전'` 폴더에 안전하게 투입.
   - **기존 노트에 보강:** `section_create_with_body(note_id, name, body_md, kind)`로 새 섹션 탭 추가(기존 섹션을 덮어쓰지 않음).
   - **새 노트 생성:** `folder_list_meta`로 `folder_id` 확보 → `note_create` → `section_create_with_body`.
3. 메타데이터 연결(해당 정보 있을 때만):
   - 근거 URL → `attachment_add_link`
   - 원문 사료·발췌 → `source_add_text`
   - 관련 기존 Brise 노트 → `attachment_add_internal`
   - 연대/일정 → `note_date_add`, 장소 좌표 → `note_region_add`
   - 태그 → `note_get`으로 기존 태그를 읽고 새 태그를 합쳐 `note_set_tags` 호출.
4. 완료 기준: 생성된 `note_id`와 폴더·섹션·첨부 요약 1줄을 사용자에게 보고한다.

## 3. 주간 회고 (`weekly-review`)
1. `knowledge_log(since: 7일 전 RFC 3339)`로 생성·수정된 노트 이력을 일자별로 읽는다.
2. `dashboard_board`, `habit_today`, `brain_digest`, `brain_proposals`를 함께 조회한다.
3. ① 핵심 산출물(새 노트·갱신 노트) ② 진행 중·미완료 할 일 ③ 세컨드 브레인 검토 필요 항목 ④ 다음 주 집중 과제 3가지로 정리한다. 사용자가 원하면 회고 노트를 새로 만들어 저장한다.

## 4. 세컨드 브레인 트리아지 (`brain-triage`)
1. `folder_list_meta`에서 기본 원천 폴더(`Inbox` / `'정리 전'`)를 찾아 `note_query(folder_ids: [...])`로 미정리 노트를 확인한다.
2. `brain_proposals`와 `brain_digest`를 조회해 확인 필요(`review`), 주제 합치기(`merge`), 지침 제안(`rule`), 역할 시험(`trial`) 항목을 모은다.
3. 자동 변경하지 말고, 항목별 요약과 추천 행동을 표로 제시해 사용자가 Brise 화면에서 검토·승인할 수 있게 안내한다.

## 5. 첨부·지식 맥락 심층 질의
- 노트 본문만으로 부족할 때: `note_get`의 `attachments` 목록에서 `.md`/`.txt`/각주/메모 id를 골라 `attachment_read_text(id)`로 원문을 읽는다(`truncated: true`면 잘렸음을 명시).
- 신뢰도·출처·AI 수정 이력이 중요할 때: `note_context_get(note_id)`로 검증 상태와 최근 처리 이력을 확인해 함께 알린다.
