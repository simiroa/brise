// 텍스트 패널 — 모델의 텍스트 투영을 보고 고친다(필요할 때만 여는 패널). 문법은 text.ts 한 곳.
// 위치·색·접힘은 텍스트에 없고 줄 끝 `^id` 로 살아남는다 — 그 꼬리는 흐리게 그린다(textarea 위에 거울 pre).
import { useEffect, useMemo, useRef, useState } from "react";
import { t } from "../../i18n/t";
import type { DiagramDoc } from "./useDiagramDoc";
import type { NodeLink } from "./model";
import { parseText, serializeText, type TextError } from "./text";
import { importMermaid } from "./mermaid";
import { emitNotice, registerFlush } from "../../lib/invoke";

const DEBOUNCE_MS = 350;
const ID_TAIL = /(\s?\^[A-Za-z0-9_-]+)$/;

/** 거울 pre 에 들어갈 줄들 — id 꼬리만 dim 스팬. */
function Mirror({ text }: { text: string }) {
  const lines = text.split("\n");
  return (
    <>
      {lines.map((ln, i) => {
        const m = ID_TAIL.exec(ln);
        return (
          <div key={i}>
            {m ? ln.slice(0, m.index) : ln}
            {m && <span className="map-text__id">{m[1]}</span>}
            {"​"}
          </div>
        );
      })}
    </>
  );
}

export function TextPanel({
  doc,
  readOnly,
  resolveTitle,
  touch = false,
}: {
  doc: DiagramDoc;
  readOnly: boolean;
  /** 폰: 캔버스가 읽기 전용이라 이 패널이 편집 수단이다 — 전폭으로 덮는다(O5). */
  touch?: boolean;
  /** `[[제목]]` 줄의 노트 링크 해석(동기). 없으면 링크 없는 노드. */
  resolveTitle?: (title: string) => NodeLink | undefined;
}) {
  const { d, apply } = doc;
  const [text, setText] = useState(() => serializeText(d));
  const [err, setErr] = useState<{ line: number; error: TextError } | null>(null);
  const focused = useRef(false);
  const coalesce = useRef(false); // 포커스 동안의 연속 편집은 되돌리기 한 단계로
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mirrorRef = useRef<HTMLPreElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const dRef = useRef(d);
  dRef.current = d;

  // 캔버스에서 고친 것이 텍스트로 — 입력 중이 아닐 때만(타이핑을 덮어쓰지 않는다).
  useEffect(() => {
    if (focused.current) return;
    setText(serializeText(d));
    setErr(null);
  }, [d]);

  // 대기 중인 파싱(350ms)을 즉시 적용 — 언마운트·창 닫기 때 입력이 사라지지 않게. 최신 값은 ref 로 읽는다.
  const textRef = useRef(text);
  const live = useRef({ apply, resolveTitle, readOnly, flush: doc.flush });
  live.current = { apply, resolveTitle, readOnly, flush: doc.flush };
  const applyPending = () => {
    if (!timer.current) return;
    clearTimeout(timer.current);
    timer.current = null;
    const L = live.current;
    if (L.readOnly) return;
    const r = parseText(textRef.current, dRef.current, { resolveTitle: L.resolveTitle });
    if (r.ok) {
      L.apply(r.diagram, { merge: coalesce.current });
      coalesce.current = true;
    }
  };
  const applyPendingRef = useRef(applyPending);
  applyPendingRef.current = applyPending;
  useEffect(() => {
    const unregister = registerFlush(async () => {
      applyPendingRef.current();
      await live.current.flush();
    });
    return () => {
      unregister();
      applyPendingRef.current();
    };
  }, []);

  const onChange = (v: string) => {
    setText(v);
    textRef.current = v;
    if (readOnly) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const r = parseText(v, dRef.current, { resolveTitle });
      if (!r.ok) {
        setErr({ line: r.line, error: r.error });
        return;
      }
      setErr(null);
      apply(r.diagram, { merge: coalesce.current });
      coalesce.current = true;
    }, DEBOUNCE_MS);
  };

  // 붙여 넣은 Mermaid(flowchart·mindmap) — 출입구(R6): 가져오면 문서를 그 구조로 바꾼다(되돌리기 한 단계).
  const looksMermaid = /^\s*(```mermaid|(flowchart|graph|mindmap)\b)/i.test(text);
  const runImport = async () => {
    const r = await importMermaid(text);
    if (!r.ok) {
      emitNotice(t(`diagram.mermaid_${r.error}`));
      return;
    }
    apply(r.diagram);
    setErr(null);
    setText(serializeText(r.diagram));
  };

  const mirror = useMemo(() => <Mirror text={text} />, [text]);

  return (
    <div className="map-text" data-testid="map-text-panel" data-touch={touch ? "true" : undefined}>
      <div className="map-text__head">{t("diagram.text_title")}</div>
      <div className="map-text__body">
        <pre ref={mirrorRef} className="map-text__mirror" aria-hidden>
          {mirror}
        </pre>
        <textarea
          ref={areaRef}
          className="map-text__area"
          data-testid="map-text-area"
          value={text}
          readOnly={readOnly}
          spellCheck={false}
          wrap="off"
          placeholder={t("diagram.text_placeholder")}
          onChange={(e) => onChange(e.target.value)}
          onScroll={(e) => {
            if (mirrorRef.current) {
              mirrorRef.current.scrollTop = e.currentTarget.scrollTop;
              mirrorRef.current.scrollLeft = e.currentTarget.scrollLeft;
            }
          }}
          onFocus={() => {
            focused.current = true;
            coalesce.current = false;
          }}
          onBlur={() => {
            focused.current = false;
            // 대기 중인 파싱을 끝내고, 성공이면 정규화된 텍스트(새 id 포함)로 되돌려 놓는다.
            if (timer.current) {
              clearTimeout(timer.current);
              timer.current = null;
              const r = parseText(areaRef.current?.value ?? "", dRef.current, { resolveTitle });
              if (r.ok) {
                apply(r.diagram, { merge: coalesce.current });
                setErr(null);
                setText(serializeText(r.diagram));
                return;
              }
              setErr({ line: r.line, error: r.error });
              return;
            }
            if (!err) setText(serializeText(dRef.current));
          }}
        />
      </div>
      {looksMermaid && !readOnly && (
        <button type="button" className="btn btn--sm map-text__import" data-testid="map-text-import-mermaid" onClick={() => void runImport()}>
          {t("diagram.mermaid_import")}
        </button>
      )}
      {err && (
        <div className="map-text__error" role="alert" data-testid="map-text-error">
          {t("diagram.text_error", { line: err.line, error: t(`diagram.text_err_${err.error}`) })}
        </div>
      )}
    </div>
  );
}
