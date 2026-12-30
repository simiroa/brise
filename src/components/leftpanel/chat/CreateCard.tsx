import { Suspense, useMemo, useState, type CSSProperties } from "react";
import { LazyChatMarkdown } from "../../../lazySurfaces";
import { t } from "../../../i18n/t";
import "./chatBlocks.css";

export interface OutlinePart {
  heading?: string;
  lines: string[];
}

/** 본문을 `#`~`###` 제목으로 나눈다 — 제목 앞 글은 머리 조각(heading 없음). 빈 조각은 뺀다. */
export function outlineOf(body: string): OutlinePart[] {
  const out: OutlinePart[] = [];
  let cur: OutlinePart = { lines: [] };
  let fenced = false; // 코드 울타리 안의 `# 주석` 은 제목이 아니다.
  for (const line of body.split("\n")) {
    if (line.trimStart().startsWith("```")) fenced = !fenced;
    const h = fenced ? null : /^#{1,3}\s+(.+)$/.exec(line.trim());
    if (h) {
      if (cur.heading || cur.lines.some((l) => l.trim())) out.push(cur);
      cur = { heading: h[1].trim(), lines: [] };
    } else cur.lines.push(line);
  }
  if (cur.heading || cur.lines.some((l) => l.trim())) out.push(cur);
  return out.map((p) => ({ ...p, lines: trimBlank(p.lines) }));
}

function trimBlank(lines: string[]): string[] {
  let a = 0;
  let b = lines.length;
  while (a < b && !lines[a].trim()) a++;
  while (b > a && !lines[b - 1].trim()) b--;
  return lines.slice(a, b);
}

const PEEK = 2;

/** 접힌 조각 — 앞 `peek` 줄. 표·코드 울타리 한가운데서 자르면 날 문법이 보이므로 표는 네 줄(머리·구분·두 행)까지, 울타리는 닫는다. */
export function peekLines(lines: string[], peek = PEEK): string[] {
  const isRow = (l?: string) => !!l?.trimStart().startsWith("|");
  let n = Math.min(peek, lines.length);
  if (isRow(lines[n - 1])) {
    const start = lines.findIndex(isRow);
    while (n - start < 4 && isRow(lines[n])) n++;
  }
  const out = lines.slice(0, n);
  return out.filter((l) => l.trimStart().startsWith("```")).length % 2 ? [...out, "```"] : out;
}

/**
 * 만들고 채우기 카드(chat-answer-ui W4) — 새 노트·새 섹션 제안 본문을 제목 + 섹션 개요로. 막 도착한 답이면 조각이 차례로
 * 펼쳐진다(`chat-reveal`, ChatMessage 의 data-reveal). 넣기는 카드 바닥 줄이 한다(ChatMessage) — 여기는 그리기만.
 * 조각은 답 본문과 같은 렌더러(`ChatMarkdown`)로 그린다 — 강조·표가 날 문법으로 보이지 않게(W5). 양식 블록 화면은 켜지 않는다.
 */
export function CreateCard({ title, body, onOpenNote }: { title?: string; body: string; onOpenNote?: (id: string) => void }) {
  const parts = useMemo(() => outlineOf(body), [body]);
  const [open, setOpen] = useState(false);
  const hidden = parts.reduce((n, p) => n + Math.max(0, p.lines.length - peekLines(p.lines).length), 0);
  return (
    <div className="chat-card__body" data-testid="chat-create-card">
      {title ? <div className="chat-card__title">{title}</div> : null}
      <ol className="chat-create chat-reveal">
        {parts.map((p, i) => {
          const lines = open ? p.lines : peekLines(p.lines);
          const md = (p.heading ? [`#### ${p.heading}`, "", ...lines] : lines).join("\n");
          return (
            <li key={i} style={{ "--i": i } as CSSProperties} data-testid="chat-create-part">
              <Suspense fallback={<span className="chat-msg__plain">{md}</span>}>
                <LazyChatMarkdown text={md} onOpenNote={onOpenNote} />
              </Suspense>
            </li>
          );
        })}
      </ol>
      {hidden > 0 ? (
        <button type="button" className="chat-card__more" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? t("search.chat_write_less") : t("search.chat_write_more", { n: hidden })}
        </button>
      ) : null}
    </div>
  );
}
