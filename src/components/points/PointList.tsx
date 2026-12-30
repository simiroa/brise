import type { Attachment, Section } from "../../lib/commands.gen";
import { t } from "../../i18n/t";
import { openBookmark, parseBookmark, removeBookmark, resolvePoint } from "../../lib/bookmarks";
import { IconPin } from "../icons";
import "./pointRow.css";

type SecLite = Pick<Section, "id" | "name" | "kind" | "body_md">;

/** call() 은 실패 토스트를 띄운 뒤 다시 던진다(함정 8) — 눌림 핸들러는 여기서 붙잡는다. */
const run = async (p: Promise<void>) => {
  try {
    await p;
  } catch {
    // silent-ok: call() 이 실패 토스트를 이미 띄웠다.
  }
};

/**
 * 포인트 한 줄 — 어시스트 목록과 첨부 바 "포인트" 미리보기가 같이 쓴다(같은 관문 resolvePoint 로 값을 푼다).
 * 끊어졌으면 "끊어짐 · 마지막 값 …", 아니면 지금 값(라벨과 같으면 생략). 누르면 그 지점으로, ×는 지운다(본문의 위치 기록도 정리).
 */
export function PointRow({ att, sections }: { att: Attachment; sections: readonly SecLite[] | undefined }) {
  const p = parseBookmark(att);
  const sec = sections?.find((s) => s.id === p?.sectionId);
  const r = resolvePoint(sec, p?.anchor ?? "", att.name);
  const broken = r.status === "broken";
  const val = broken ? t("points.broken_row", { value: r.value }) : r.value !== att.name ? r.value : "";
  return (
    <li className="point-row" data-broken={broken ? "" : undefined}>
      <button type="button" className="point-row__open" data-testid={`point-${att.id}`} disabled={!sec} title={sec ? undefined : t("points.gone")} onClick={() => run(openBookmark(att))}>
        <IconPin size={13} style={{ color: broken ? "var(--faint)" : "var(--accent)", flex: "none" }} />
        <span className="point-row__name">{att.name}</span>
        {val && (
          <span className="point-row__val" data-testid="point-value">
            {val}
          </span>
        )}
        {sec && <span className="point-row__sec">{sec.name}</span>}
      </button>
      <button type="button" className="point-row__x" data-testid={`point-remove-${att.id}`} aria-label={t("points.remove")} title={t("points.remove")} onClick={() => run(removeBookmark(att))}>
        ×
      </button>
    </li>
  );
}

/** 포인트 줄들 — 없으면 아무것도 안 그린다. */
export function PointList({ items, sections, testId }: { items: readonly Attachment[]; sections: readonly SecLite[] | undefined; testId?: string }) {
  if (!items.length) return null;
  return (
    <ul className="point-list" data-testid={testId}>
      {items.map((a) => (
        <PointRow key={a.id} att={a} sections={sections} />
      ))}
    </ul>
  );
}
