import { useEffect, useState } from "react";
import { callSilent } from "../../../lib/invoke";
import { lineDiff } from "../../../lib/lineDiff";
import type { NoteDetail } from "../../../lib/commands.gen";
import { displayTitle } from "../../../stores/notes";
import { DiffLines } from "./DiffLines";
import { t } from "../../../i18n/t";

/** 한 번에 견주는 섹션 짝 — 넘으면 몇 개가 남았는지 알린다. 섹션 하나의 줄 상한은 lineDiff(400). */
const MAX_PAIRS = 8;

interface Pair {
  name: string;
  a?: string;
  b?: string;
}

/** 텍스트 섹션을 이름으로 짝짓는다(앞뒤 공백·대소문자 무시, 같은 이름이 여럿이면 순서대로). 시트·관계도는 줄로 견줄 글이 아니라 센다. */
export function pairSections(a: NoteDetail, b: NoteDetail): { pairs: Pair[]; skipped: number } {
  const text = (d: NoteDetail) => d.sections.filter((s) => s.kind === "text");
  const key = (n: string) => n.trim().toLowerCase();
  const rest = [...text(b)];
  const pairs: Pair[] = text(a).map((s) => {
    const i = rest.findIndex((x) => key(x.name) === key(s.name));
    return { name: s.name, a: s.body_md, b: i >= 0 ? rest.splice(i, 1)[0].body_md : undefined };
  });
  for (const s of rest) pairs.push({ name: s.name, b: s.body_md });
  return { pairs, skipped: [...a.sections, ...b.sections].filter((s) => s.kind !== "text").length };
}

/** 두 노트의 본문 차이(chat-answer-ui W8) — 읽기 전용, 모델 호출 없음. 값은 펼칠 때 읽는다. */
export function NoteDiff({ a, b }: { a: string; b: string }) {
  const [got, setGot] = useState<[NoteDetail, NoteDetail] | "fail" | null>(null);
  useEffect(() => {
    let alive = true;
    Promise.all([callSilent<NoteDetail>("note_get", { id: a }), callSilent<NoteDetail>("note_get", { id: b })]).then(
      (r) => alive && setGot(r as [NoteDetail, NoteDetail]),
      () => alive && setGot("fail"), // callSilent 이 진단을 남겼다.
    );
    return () => {
      alive = false;
    };
  }, [a, b]);
  if (!got) return null;
  if (got === "fail") return <div className="chat-cmp__diff chat-card__note">{t("search.chat_cmp_diff_fail")}</div>;
  const [na, nb] = got.map((d) => displayTitle(d.note.title));
  const { pairs, skipped } = pairSections(got[0], got[1]);
  const left = pairs.length - MAX_PAIRS;
  return (
    <div className="chat-cmp__diff" data-testid="chat-note-diff">
      <div className="chat-card__note">{t("search.chat_cmp_diff_legend", { a: na, b: nb })}</div>
      {pairs.slice(0, MAX_PAIRS).map((p, i) => (
        <section key={i}>
          <div className="chat-view__head">{p.name}</div>
          {p.a === undefined || p.b === undefined ? (
            <div className="chat-card__note">{t("search.chat_cmp_diff_only", { name: p.a === undefined ? nb : na })}</div>
          ) : p.a.trim() === p.b.trim() ? (
            <div className="chat-card__note">{t("search.chat_cmp_diff_same")}</div>
          ) : (
            <DiffLines diff={lineDiff(p.a, p.b)} />
          )}
        </section>
      ))}
      {left > 0 ? <div className="chat-card__note">{t("search.chat_cmp_diff_more", { n: left })}</div> : null}
      {skipped > 0 ? <div className="chat-card__note">{t("search.chat_cmp_diff_skipped", { n: skipped })}</div> : null}
    </div>
  );
}
