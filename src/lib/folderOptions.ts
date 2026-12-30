/**
 * 폴더 고르기 한 벌(AUDIT-2026-11-27 C1) — 목록 읽기 · Select 후보(아이콘 포함) · "지워진 폴더면 받은편지함" 판정.
 */
import { createElement, useEffect, useState } from "react";
import { callSilent } from "./invoke";
import { folderIconComp } from "./noteIcons";
import { folderDisplayName } from "./folderScope";
import { folderColorOfHue } from "../stores/notes";
import type { Folder, FolderListMetaOutput } from "./commands.gen";

export type FolderLike = Pick<Folder, "id" | "name"> & Partial<Pick<Folder, "icon" | "color_hue" | "auto_role" | "brain_bundle">>;

/** 노트 스토어를 싣지 않는 창·칸의 폴더 목록 — `folder_list_meta` 한 번. null = 읽는 중, 실패 = []. */
export function useFolderMeta(enabled = true): Folder[] | null {
  const [folders, setFolders] = useState<Folder[] | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    callSilent<FolderListMetaOutput>("folder_list_meta", {})
      .then((r) => alive && setFolders(r?.folders ?? []))
      .catch(() => alive && setFolders([])); // silent-ok: 받은편지함으로는 만들 수 있다 — callSilent 가 진단에 남겼다.
    return () => {
      alive = false;
    };
  }, [enabled]);
  return folders;
}

/** 노트 헤더 폴더 칩(FolderBadge)과 같은 글리프·색. null = 받은편지함(역할 source 와 같은 IconInbox). */
function folderGlyph(f: FolderLike | null) {
  return createElement(folderIconComp(f ?? { auto_role: "source" }), {
    size: 14,
    strokeWidth: 1.8,
    style: { flex: "none", color: folderColorOfHue(f?.color_hue) },
    "aria-hidden": true,
  });
}

/** Select 후보. `inbox` 를 주면 맨 앞에 그 이름의 받은편지함(value "")을 둔다. 순서는 받은 그대로. */
export function folderOptions(folders: readonly FolderLike[] | null, { inbox }: { inbox?: string } = {}) {
  return [
    ...(inbox === undefined ? [] : [{ value: "", label: inbox, icon: folderGlyph(null) }]),
    ...(folders ?? []).map((f) => ({ value: f.id, label: folderDisplayName(f), icon: folderGlyph(f) })),
  ];
}

/** 기억해 둔 폴더가 지워졌으면 받은편지함("") — 목록을 읽기 전(null)에는 그대로 둔다. */
export function liveFolderId(folders: readonly FolderLike[] | null, id: string): string {
  return folders && id && !folders.some((f) => f.id === id) ? "" : id;
}
