/**
 * 펼친 칸반 카드의 미리보기 — 첫 그림의 썸네일과 본문 앞 몇 줄(2026-11-10 오너).
 * 펼칠 때만 붙으므로 IPC 도 펼친 카드 하나에만 간다(카드 면마다 부르던 표지 IPC 는 GRILL Q1 로 뺐다).
 * 썸네일은 note_cover_image 의 규칙 그대로 — 원본이 아니라 .thumb.jpg 만(SCALABILITY.md §3).
 */
import { useEffect, useState } from "react";
import { callSilent } from "../../../lib/invoke";
import { useAttachmentsBase } from "../../../lib/attachmentsBase";
import type { CoverImageResult, NoteDetail, Section } from "../../../lib/commands.gen";

const PREVIEW_CHARS = 280;

/** 텍스트 섹션 마크다운 → 미리보기 평문. 할 일 줄은 뺀다(아래 체크 목록이 따로 보여 준다). */
export function previewText(sections: readonly Pick<Section, "kind" | "body_md">[]): string {
  const out: string[] = [];
  let len = 0;
  for (const s of sections) {
    if (s.kind !== "text") continue;
    for (const raw of s.body_md.split("\n")) {
      if (/^\s*[-*+]\s+\[[ xX]\]/.test(raw)) continue; // 할 일
      if (/^\s*(\||-{3,}|\*{3,}|```)/.test(raw)) continue; // 표·구분선·코드 울타리
      const line = raw
        .replace(/!\[[^\]]*\]\([^)]*\)/g, "") // 그림
        .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1") // 링크 → 글자
        .replace(/<[^>]+>/g, "")
        .replace(/^\s*(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/, "")
        .replace(/(\*\*|__|~~|`)/g, "")
        .trim();
      if (!line) continue;
      out.push(line);
      len += line.length;
      if (len >= PREVIEW_CHARS) return out.join(" ").slice(0, PREVIEW_CHARS);
    }
  }
  return out.join(" ");
}

interface PreviewData {
  text: string;
  thumbRel: string | null;
}

function loadPreview(noteId: string): Promise<PreviewData> {
  return Promise.all([
    callSilent<NoteDetail>("note_get", { id: noteId }).then((d) => previewText(d?.sections ?? []), () => ""), // silent-ok: 미리보기는 선택 — 실패는 callSilent 가 진단에 남겼다
    callSilent<CoverImageResult>("note_cover_image", { note_id: noteId }).then((r) => r?.rel_path ?? null, () => null), // silent-ok: 위와 같다
  ]).then(([text, thumbRel]) => ({ text, thumbRel }));
}

// 누르는 순간 미리 읽기 — 펼침 애니메이션 뒤에 도착해 높이가 튀지 않게. 한 번 쓰이면(마운트가 가져가면) 지우고, 안 쓰여도 몇 초 뒤엔 낡은 것으로 본다
// (노트가 바뀐 뒤의 펼침이 옛 결과를 보이지 않게). 마운트된 동안의 결과는 컴포넌트 state 가 닫을 때까지 들고 있다.
const PREFETCH_TTL_MS = 3000;
const prefetched = new Map<string, { at: number; p: Promise<PreviewData> }>();

export function prefetchBoardPreview(noteId: string): void {
  const hit = prefetched.get(noteId);
  if (hit && Date.now() - hit.at < PREFETCH_TTL_MS) return;
  prefetched.set(noteId, { at: Date.now(), p: loadPreview(noteId) });
}

export function BoardCardPreview({ noteId }: { noteId: string }) {
  const { baseDir, convert } = useAttachmentsBase();
  const [text, setText] = useState("");
  const [thumbRel, setThumbRel] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const hit = prefetched.get(noteId);
    prefetched.delete(noteId);
    const p = hit && Date.now() - hit.at < PREFETCH_TTL_MS ? hit.p : loadPreview(noteId);
    void p.then((d) => {
      if (!alive) return;
      setText(d.text);
      setThumbRel(d.thumbRel);
    });
    return () => {
      alive = false;
    };
  }, [noteId]);

  const src = thumbRel && baseDir && convert ? convert(`${baseDir}/${thumbRel}`) : null;
  if (!src && !text) return null;
  return (
    <div data-testid="board-card-preview" style={{ marginTop: "var(--space-4)", display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
      {src && (
        <img
          data-testid="board-card-thumb"
          src={src}
          alt=""
          draggable={false}
          style={{ width: "100%", maxHeight: 140, objectFit: "cover", borderRadius: "var(--radius-sm)", display: "block" }}
        />
      )}
      {text && (
        <div
          data-testid="board-card-excerpt"
          style={{
            fontSize: "var(--text-sm)",
            lineHeight: 1.5,
            color: "var(--muted)",
            wordBreak: "break-word",
            display: "-webkit-box",
            WebkitLineClamp: 3,
            WebkitBoxOrient: "vertical",
            overflow: "hidden",
          }}
        >
          {text}
        </div>
      )}
    </div>
  );
}
