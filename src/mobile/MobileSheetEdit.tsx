import { useEffect, useMemo, useRef, useState } from "react";
import "../i18n/lazyNamespaces";
import { t } from "../i18n/t";
import type { Section } from "../lib/commands.gen";
import { emitNotice } from "../lib/invoke";
import { reportFallback } from "../lib/diag";
import { emptySheet, parseSheet, applyPatch, type CellPatch, type SheetDoc } from "../lib/sheet/types";
import { SheetEngine } from "../lib/sheet/engine";
import { colToLetters, refKey } from "../lib/sheet/a1";
import { formatCell } from "../lib/sheet/format";
import { persistSheetCells, patchSheetSectionCache } from "../lib/sheet/persist";
import { serializeSheet } from "../lib/sheet/types";
import { MobileModal } from "./MobileModal";

/**
 * 폰 시트 — 값 입력만(2026-12-05). 셀을 탭하면 하단 시트에 입력하고, 저장은 데스크톱·AI 와 같은 `sheet_set_cells` 한 길이다.
 * 행·열·차트 성장은 이 경로가 못 하므로 폰에는 없다(PC). 쓰기가 닿은 뒤에만 화면 값을 바꾼다(실패하면 그대로 + 알림).
 * ponytail: 전체 행을 그린다(상한 1,000행) — 가상 스크롤은 실기에서 느리면 그때.
 */
export function MobileSheetEdit({ section, readOnly }: { section: Section; readOnly: boolean }) {
  const [doc, setDoc] = useState<SheetDoc>(() => parseSheet(section.body_md) ?? emptySheet());
  const docRef = useRef(doc);
  docRef.current = doc;
  // 바깥(AI 수정·충돌 해소)이 본문을 바꾸면 따라간다.
  useEffect(() => {
    setDoc(parseSheet(section.body_md) ?? emptySheet());
  }, [section.body_md]);
  const engine = useMemo(() => new SheetEngine(doc), [doc]);
  const [edit, setEdit] = useState<{ a1: string; draft: string } | null>(null);

  const [saving, setSaving] = useState(false);
  const write = async (patch: CellPatch): Promise<boolean> => {
    try {
      await persistSheetCells(section.id, patch);
      const next = applyPatch(docRef.current, patch);
      setDoc(next);
      patchSheetSectionCache(section.id, serializeSheet(next));
      return true;
    } catch (e) {
      reportFallback("mobile-sheet", "write_failed", String((e as { code?: unknown })?.code ?? e).slice(0, 60));
      emitNotice(t("mobileSheetEdit.save_failed"));
      return false;
    }
  };

  const rows = Math.min(doc.rows, 1000);
  return (
    <div className="mobile-sheet-edit" data-testid="mobile-sheet-edit">
      <div className="mobile-sheet-edit__scroll">
        <table className="mobile-sheet-edit__table">
          <thead>
            <tr>
              <th />
              {doc.cols.map((_, c) => (
                <th key={c}>{colToLetters(c)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: rows }).map((_, r) => (
              <tr key={r}>
                <th>{r + 1}</th>
                {doc.cols.map((col, c) => {
                  const a1 = refKey(c, r);
                  const fmt = doc.cells[a1]?.fmt ?? col?.fmt ?? "text";
                  const v = engine.getValue(a1);
                  const err = typeof v === "object" && v !== null && "error" in v;
                  const isTrue = v === true || String(v).toUpperCase() === "TRUE";
                  return (
                    <td
                      key={c}
                      data-testid={`msheet-${a1}`}
                      className={err ? "is-error" : fmt === "number" || fmt === "currency" || fmt === "percent" ? "is-num" : undefined}
                      onClick={() => {
                        if (readOnly) return;
                        if (fmt === "checkbox") void write({ [a1]: { raw: isTrue ? "FALSE" : "TRUE" } });
                        else setEdit({ a1, draft: doc.cells[a1]?.raw ?? "" });
                      }}
                    >
                      {fmt === "checkbox" ? (isTrue ? "☑" : "☐") : formatCell(v, fmt, { dp: col?.dp, cur: col?.cur })}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mobile-hint">{t(readOnly ? "mobile.view_only_hint" : "mobileSheetEdit.hint")}</p>
      {edit && (
        <MobileModal
          title={t("mobileSheetEdit.edit_cell", { cell: edit.a1 })}
          placement="bottom"
          onClose={() => setEdit(null)}
          footer={
            <>
              <button type="button" className="mobile-text-btn" onClick={() => setEdit(null)}>
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="mobile-text-btn"
                data-testid="msheet-save"
                disabled={saving}
                onClick={async () => {
                  const { a1, draft } = edit;
                  setSaving(true);
                  try {
                    if (draft === (doc.cells[a1]?.raw ?? "") || await write({ [a1]: { raw: draft || null } })) {
                      setEdit((current) => current === edit ? null : current);
                    }
                  } finally {
                    setSaving(false);
                  }
                }}
              >
                {t("mobileSheetEdit.save")}
              </button>
            </>
          }
        >
          <input
            autoFocus
            className="mobile-modal-input"
            data-testid="msheet-input"
            value={edit.draft}
            placeholder={t("mobileSheetEdit.placeholder")}
            onChange={(e) => setEdit({ ...edit, draft: e.target.value })}
            onFocus={(e) => e.currentTarget.select()}
          />
        </MobileModal>
      )}
    </div>
  );
}
