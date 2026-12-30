import { useEffect, useMemo } from "react";
import type { Attachment } from "../../lib/commands.gen";
import { t } from "../../i18n/t";
import { jumpHighlight, pinHighlight } from "../../lib/bookmarks";
import { collectHighlights } from "../../lib/mdHighlights";
import { madePointsOf } from "../../lib/notePoints";
import { loadDbSections, useNoteSections } from "../../lib/noteDbSections";
import { useNotesStore } from "../../stores/notes";
import { IconPin } from "../icons";
import { PointList } from "../points/PointList";
import "../points/pointRow.css";
import { FootnotePreview } from "./FootnotePreview";

const HL_SHOW = 60;

function GroupHead({ title, n }: { title: string; n: number }) {
  return (
    <div
      className="label-caps"
      data-testid="point-group-head"
      style={{ padding: "var(--space-4) var(--space-6)", borderBottom: "1px solid var(--divider)", color: "var(--accent)" }}
    >
      {title}
      <span style={{ color: "var(--faint)", marginLeft: "var(--space-2)" }}>· {n}</span>
    </div>
  );
}

/**
 * 노트의 "포인트" 미리보기 — 첨부 바의 합성 타일 하나가 여는 한 화면(PLAN-2026-12-07-points P6·P7). 구역 셋:
 *  직접 찍은 것(저장형, 첨부 kind='bookmark') · 형광펜(본문에서 열 때 모은 파생값, 저장 없음) · 각주(기존 목록 UI 그대로).
 * 값은 DB 본문으로 푼다(lib/noteDbSections — 스토어 사본은 낡을 수 있다, 함정 4).
 */
export function PointPreview({ footnotes, focusId }: { footnotes: Attachment[]; focusId?: string }) {
  const note = useNotesStore((s) => s.activeNote);
  const noteId = note?.note.id;
  const made = madePointsOf(note?.attachments);
  // 값은 DB 본문 — 열 때 한 번 flush 해 마지막 타이핑까지 올리고, 이후의 갱신은 늘 떠 있는 첨부 바의 useDbSectionsSync 가 캐시에 싣는다.
  useEffect(() => {
    if (noteId) void loadDbSections(noteId, { flush: true });
  }, [noteId]);
  const sections = useNoteSections(note ?? null);
  const highlights = useMemo(
    () => (sections ?? []).filter((s) => s.kind === "text" && s.body_md.includes("==")).flatMap((s) => collectHighlights(s.body_md).map((h) => ({ ...h, sec: s }))),
    [sections],
  );

  return (
    <div data-testid="point-preview" className="scroll" style={{ flex: 1, overflow: "auto" }}>
      {made.length > 0 && (
        <section data-testid="point-group-made">
          <GroupHead title={t("points.group_made")} n={made.length} />
          <div style={{ padding: "var(--space-3) var(--space-5)" }}>
            <PointList items={made} sections={sections} />
          </div>
        </section>
      )}
      {highlights.length > 0 && (
        <section data-testid="point-group-highlight">
          <GroupHead title={t("points.group_highlight")} n={highlights.length} />
          <ul className="point-list" style={{ padding: "var(--space-3) var(--space-5)" }}>
            {highlights.map((h) => {
              const label = h.text.length > HL_SHOW ? `${h.text.slice(0, HL_SHOW)}…` : h.text;
              return (
                <li key={`${h.sec.id}:${h.index}`} className="point-row" data-testid="point-highlight-row">
                  <button type="button" className="point-row__open" onClick={() => void jumpHighlight(h.sec.id, h.index)}>
                    <span className="point-row__name">{label}</span>
                    <span className="point-row__sec">{h.sec.name}</span>
                  </button>
                  {h.pinned ? (
                    <span className="point-row__val" data-testid="point-pinned">
                      <IconPin size={11} /> {t("points.pinned")}
                    </span>
                  ) : (
                    noteId && (
                      <button
                        type="button"
                        className="point-row__pin"
                        data-testid="point-pin"
                        onClick={async () => {
                          try {
                            await pinHighlight(noteId, h.sec.id, h.index, h.text);
                          } catch {
                            // silent-ok: call() 이 실패 토스트를 이미 띄웠다.
                          }
                        }}
                      >
                        {t("points.pin")}
                      </button>
                    )
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      <FootnotePreview embedded footnotes={footnotes} focusId={focusId} />
    </div>
  );
}
