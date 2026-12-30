# Brise 섹션 · 데이터 포맷 규격

`section_create_with_body(note_id, name, body_md, kind)`로 리치 섹션을 만들 때 아래 정확한 스키마를 따른다. 잘못된 JSON은 빈 문서로 열리므로 필수 키를 정확히 채운다.

## 1. 일반 텍스트 (`kind: "text"`, 기본값)
- 표준 GFM 마크다운 사용.
- **대시보드 보드 할 일 연동:** `- [ ] 할 일 내용` / `- [x] 완료 내용` 형식의 체크박스를 쓰면 `dashboard_board`의 `items`에 자동 집계되어 `todo_toggle`로 체크할 수 있다.

## 2. 시트 (`kind: "sheet"`) — `SheetDoc` JSON v1
`body_md`에 아래 JSON 문자열을 그대로 넣는다(계산값·에러는 저장하지 않고 `raw`만 저장).
- 빈 셀은 `cells` 객체에 키 자체를 넣지 않는다(희소 맵). 키는 `$` 없는 정규 A1 표기(`"A1"`, `"B2"`).
- 수식은 `raw`를 `"="`로 시작한다(예: `"=SUM(B2:B5)"`).
- 상한: 최대 1000행 × 52열.
- `fmt`: `"text" | "number" | "currency" | "percent" | "date" | "checkbox"`
- `charts[].type`: `"bar" | "line" | "area" | "stacked" | "pie" | "donut" | "scatter" | "kpi" | "total"`

```json
{
  "v": 1,
  "rows": 100,
  "cols": [{}, { "fmt": "currency", "cur": "KRW" }, { "fmt": "percent", "dp": 1 }],
  "cells": {
    "A1": { "raw": "항목" },
    "B1": { "raw": "금액" },
    "C1": { "raw": "비중" },
    "A2": { "raw": "서버비" },
    "B2": { "raw": "120000" },
    "C2": { "raw": "=B2/B4" },
    "A4": { "raw": "합계" },
    "B4": { "raw": "=SUM(B2:B3)" }
  },
  "charts": [
    { "id": "c1", "type": "bar", "title": "비용 분포", "x": "A2:A3", "series": ["B2:B3"] }
  ],
  "frozenRows": 1
}
```

## 3. 관계도 (`kind: "diagram"`) — `DiagramV2` JSON
`body_md`에 아래 JSON 문자열을 넣는다. 트리 구조는 `nodes[].parent`로, 트리 밖 교차 연결은 `edges`로 표현한다.
- `dir`: `"right"`(기본, 생략 가능) | `"down"` | `"both"`
- `shape`: 생략(상자) | `"round"` | `"store"` | `"external"` | `"decision"`
- `color`: `"default" | "accent" | "warn" | "done" | "muted"`
- `pos`를 생략하면 Brise가 자동 배치한다(좌표를 억지로 넣지 않는다).
- 기존 노트를 연결하려면 `link: { "noteId": "<uuid>" }`를 넣을 수 있다.

```json
{
  "v": 2,
  "dir": "right",
  "nodes": [
    { "id": "n1", "label": "핵심 주제", "color": "accent" },
    { "id": "n2", "label": "원인 A", "parent": "n1" },
    { "id": "n3", "label": "결과 B", "parent": "n1", "shape": "decision", "color": "warn" }
  ],
  "edges": [
    { "id": "e1", "from": "n2", "to": "n3", "label": "영향", "style": { "dash": true } }
  ]
}
```

## 4. HTML 페이지 (`kind: "page"`)
- 샌드박스 iframe 안에서 렌더되며 `<script>`는 실행되지 않는다(정적 HTML + `<style>` CSS만 유효).
- 외부 `http(s)` 이미지는 자동 로드되지 않고 사용자가 배너를 눌러 첨부(`att:<id>`)로 가져오도록 설계돼 있으므로, 가급적 인라인 SVG·CSS 레이아웃을 사용한다.

## 5. OKF 지식 문서 (`knowledge_get` · `brise://note/{id}`)
- `knowledge_get`이 반환하는 YAML 머리말(`type`, `title`, `description`, `tags`, `generated_by`, `verified`, `status`, `superseded_by`, `stale_after`, `sources`)을 신뢰도·최신성 판단 근거로 활용한다.
- `superseded_by`가 있으면 최신 대체 노트를 따라가 읽는다.
