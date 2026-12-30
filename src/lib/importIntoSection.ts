// 도구줄 "불러오기" — 고른 파일을 **지금 섹션**에 이어 붙인다. 파일 하나를 섹션으로 만드는 길(importOneFile)은 그대로 쓰고, 새로 생긴 섹션이
// 지금 섹션과 이어 붙일 수 있는 종류면 본문을 합친 뒤 임시 섹션을 지운다(그림 첨부는 합친 본문이 그대로 참조한다). 못 붙이는 조합은 새 섹션으로 남긴다.
import { call, emitNotice, flushAll } from "./invoke";
import { t } from "../i18n/t";
import type { NoteDetail, Section, SectionImportScanOutput } from "./commands.gen";
import { addDropped, droppedNotice, importOneFile, oversizeNotice } from "./docImport";
import { mergeInto } from "./htmlMerge";
import { useNotesStore } from "../stores/notes";
import { replaceSectionBody } from "./sectionWrite";

export async function importIntoSection(noteId: string, sectionId: string, paths: string[]): Promise<void> {
  let files: string[];
  try {
    files = (await call<SectionImportScanOutput>("section_import_scan", { paths })).files;
  } catch {
    return; // call() 이 이미 토스트
  }
  if (!files.length) return;
  await flushAll();
  // 저장소 사본은 타이핑 중 본문을 안 따라간다(함정 4) — DB 에서 읽는다.
  const detail = await call<NoteDetail>("note_get", { id: noteId });
  const target = detail.sections.find((s) => s.id === sectionId);
  if (!target) return;
  let body = target.body_md;
  let merged = 0;
  const separate: Section[] = [];
  const dropped = new Map<string, number>();
  let imagesImported = 0;
  let oversizeKb = 0;
  for (const f of files) {
    try {
      const out = await importOneFile(noteId, f);
      addDropped(dropped, out.dropped);
      imagesImported += out.imagesImported ?? 0;
      oversizeKb = Math.max(oversizeKb, out.oversizeKb ?? 0);
      for (const s of out.sections) {
        const next = mergeInto(target.kind, body, s.kind, s.body_md);
        if (next === null) {
          separate.push(s);
        } else {
          body = next;
          merged += 1;
          await call("section_delete", { id: s.id });
        }
      }
    } catch {
      // call() 이 실패 토스트를 이미 띄웠다 — 나머지 파일은 계속.
    }
  }
  if (merged > 0) await replaceSectionBody(sectionId, body);
  else await useNotesStore.getState().reloadActive();
  const droppedMsg = droppedNotice(dropped, imagesImported);
  if (droppedMsg) emitNotice(droppedMsg);
  if (oversizeKb > 0) emitNotice(oversizeNotice(oversizeKb));
  if (merged > 0) emitNotice(t("htmlTools.import_merged", { n: merged }));
  if (separate.length > 0) emitNotice(t("htmlTools.import_separate", { n: separate.length }));
}
