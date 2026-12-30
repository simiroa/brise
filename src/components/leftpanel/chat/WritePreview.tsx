import { Suspense, useEffect, useLayoutEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { callSilent } from "../../../lib/invoke";
import { composeHunks, hunksOf, sha16 } from "../../../lib/hunks";
import { DiffLines, HunkLines } from "./DiffLines";
import { AskRewrite } from "./AskIcon";
import { chatWriteName, chatWriteToolLabel, type ChatWritesApplied } from "../../../lib/chatWrites";
import { LazyChatMarkdown } from "../../../lazySurfaces";
import { IconCaret } from "../../icons";
import { peekLines } from "./CreateCard";
import type { NoteDetail, PlannedWrite } from "../../../lib/commands.gen";
import { t } from "../../../i18n/t";
import "./chatBlocks.css";

/**
 * 쓰기 제안 미리보기(chat-answer-ui W3) — [적용] 전에 무엇이 어떻게 바뀌는지. 섹션 고치기 = 줄 diff(현재 본문은 지금 읽는다 —
 * meta 8KB 상한 때문에 "전"을 싣지 않는다), 새 섹션·새 노트 = 새 본문 앞부분(답 본문과 같은 렌더러), 나머지 = 한 줄.
 * 여러 건(`brief`)은 한 줄 목록 — 본문이 있는 것만 눌러 펼친다. 그리기만 한다 — 쓰기는 카드 바닥 줄(WriteChips).
 */
export function WritePreviews({
  writes,
  brief,
  askable,
  applied,
  onState,
  busy,
}: {
  writes: PlannedWrite[];
  brief?: boolean;
  askable?: boolean;
  /** 한 건을 일부만 적용한 기록(W9) — 안 고른 덩어리를 "적용 안 함"으로 남긴다. */
  applied?: ChatWritesApplied;
  /** 섹션 고치기 한 건일 때만 — 바닥 줄이 고른 덩어리·바뀜을 안다. */
  onState?: (s: SectionUpdateState) => void;
  busy?: boolean;
}) {
  return (
    <ul className="chat-rows chat-reveal" data-testid="chat-write-previews">
      {writes.map((w, i) => {
        const body = hasBody(w) ? w.tool === "section_update" ? <SectionUpdatePreview w={w} applied={applied} onState={onState} busy={busy} /> : <BodyPreview w={w} /> : null;
        return (
          <li key={w.id} className="chat-askable" data-chat-ask={askable ? "" : undefined} style={{ "--i": i } as CSSProperties} data-testid="chat-write-preview" data-tool={w.tool}>
            {body && brief ? (
              <Folded head={<Head w={w} />}>{body}</Folded>
            ) : (
              <>
                <Head w={w} />
                {body}
              </>
            )}
            {askable ? <AskRewrite write={w} /> : null}
          </li>
        );
      })}
    </ul>
  );
}

function hasBody(w: PlannedWrite): boolean {
  return ["section_update", "section_create", "note_create"].includes(w.tool) && typeof w.args?.body === "string" && !!w.args.body;
}

/** 눌러서 펼치는 한 줄 — 펼친 뒤에만 안쪽을 만든다(섹션 고치기는 노트를 읽는다). */
function Folded({ head, children }: { head: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="chat-writes__fold">
        {head}
        <IconCaret dir={open ? "up" : "down"} size={13} />
      </summary>
      {open ? children : null}
    </details>
  );
}

function Head({ w }: { w: PlannedWrite }) {
  return (
    <div className="chat-row chat-row--static" title={w.note_title}>
      <span className="chat-row__title">
        <span className="chat-writes__tool">{chatWriteToolLabel(w.tool)}</span> {chatWriteName(w)}
      </span>
      {w.note_title ? <span className="chat-row__meta">{w.note_title}</span> : null}
    </div>
  );
}

const PREVIEW_LINES = 4;

function BodyPreview({ w }: { w: PlannedWrite }) {
  const [open, setOpen] = useState(false);
  const lines = (typeof w.args?.body === "string" ? w.args.body : "").split("\n");
  const peek = peekLines(lines, PREVIEW_LINES);
  const hidden = lines.length - peek.length;
  const md = (open ? lines : peek).join("\n");
  return (
    <div className="chat-writes__body">
      <Suspense fallback={<span className="chat-msg__plain">{md}</span>}>
        <LazyChatMarkdown text={md} />
      </Suspense>
      {hidden > 0 ? (
        <button type="button" className="chat-card__more" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? t("search.chat_write_less") : t("search.chat_write_more", { n: hidden })}
        </button>
      ) : null}
    </div>
  );
}

type Current = { body: string; token?: string | null; changed: boolean } | "missing" | null;

export interface SectionUpdateState {
  /** 제안 뒤 섹션이 바뀌었다 — 적용하면 거절된다. */
  changed: boolean;
  /** 덩어리가 둘 이상일 때만 — 고른 것과 합친 본문(전부면 body 없음 = 제안 그대로). */
  pick: { hunks: boolean[]; body: string | null } | null;
}

/** 덩어리를 고를 수 있는 것 — 지금 본문이 제안 때 그대로이고, 끝까지 견줬고, 덩어리가 둘 이상. */
function SectionUpdatePreview({ w, applied, onState, busy }: { w: PlannedWrite; applied?: ChatWritesApplied; onState?: (s: SectionUpdateState) => void; busy?: boolean }) {
  const noteId = typeof w.args?.note_id === "string" ? w.args.note_id : "";
  const sectionId = typeof w.args?.section_id === "string" ? w.args.section_id : "";
  const token = typeof w.args?.expected_updated_at === "string" ? w.args.expected_updated_at : "";
  const baseSha = typeof w.args?.base_sha === "string" ? w.args.base_sha : "";
  const next = typeof w.args?.body === "string" ? w.args.body : "";
  const [cur, setCur] = useState<Current>(null);
  useEffect(() => {
    let alive = true;
    callSilent<NoteDetail>("note_get", { id: noteId })
      .then(async (d) => {
        const s = d?.sections?.find((x) => x.id === sectionId);
        // 토큰이 달라도 본문이 제안 때와 같으면(되돌린 뒤) 그대로다 — 서버와 같은 판정(writes::plan).
        const changed = !!s && !!token && s.updated_at !== token && !(baseSha && (await sha16(s.body_md)) === baseSha);
        if (alive) setCur(s ? { body: s.body_md, token: s.updated_at, changed } : "missing");
      })
      .catch(() => alive && setCur("missing")); // callSilent 이 진단을 남겼다 — 미리보기만 못 그린다.
    return () => {
      alive = false;
    };
  }, [noteId, sectionId, token, baseSha]);
  const base = cur && cur !== "missing" ? cur : null;
  const hunks = useMemo(() => (base ? hunksOf(base.body, next) : null), [base, next]);
  const pickable = !!onState && !!hunks && !!base && !base.changed && !hunks.truncated && hunks.count > 1;
  const [off, setOff] = useState<ReadonlySet<number>>(new Set());
  const on = useMemo(() => Array.from({ length: hunks?.count ?? 0 }, (_, i) => !off.has(i)), [hunks, off]);
  // 그리기 전에 바닥 줄까지 — 체크는 바뀌었는데 버튼이 옛 수를 말하는 틈이 없게.
  useLayoutEffect(() => {
    if (base) onState?.({ changed: base.changed, pick: pickable ? { hunks: on, body: composeHunks(base.body, next, on) } : null });
  }, [base, pickable, on, next, onState]);
  const diff = useMemo(() => (hunks ? { lines: hunks.parts.flatMap((p) => p.lines), truncated: hunks.truncated } : null), [hunks]);
  if (applied) {
    // 일부만 적용한 뒤 — 그 뒤로 섹션이 그대로일 때만 남은 차이가 곧 안 고른 덩어리다.
    return base && diff && base.token === applied.sectionUpdatedAt ? (
      <div className="chat-writes__body" data-testid="chat-write-left">
        <div className="chat-card__note">{t("search.chat_write_left")}</div>
        <DiffLines diff={diff} />
      </div>
    ) : null;
  }
  return (
    <div className="chat-writes__body">
      {cur === "missing" ? <div className="chat-card__note">{t("search.chat_write_section_missing")}</div> : null}
      {base?.changed && !onState ? (
        <span className="badge" data-tone="warn" data-testid="chat-write-changed">
          {t("search.chat_write_changed_since")}
        </span>
      ) : null}
      {pickable && hunks ? (
        <HunkLines
          hunks={hunks}
          on={on}
          disabled={busy}
          onToggle={(i) =>
            setOff((prev) => {
              const s = new Set(prev);
              if (!s.delete(i)) s.add(i);
              return s;
            })
          }
        />
      ) : diff ? (
        <DiffLines diff={diff} testId="chat-write-diff" />
      ) : null}
    </div>
  );
}
