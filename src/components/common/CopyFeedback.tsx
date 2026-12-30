import { useCallback, useEffect, useRef, useState } from "react";
import { COPIED_MS, copyText } from "../../lib/clipboard";
import { IconCopy } from "../icons";
import { CheckDraw } from "./CheckDraw";
import "./feedbackMotion.css";

/** 복사 버튼의 "복사됨" 상태 한 벌 — 성공하면 잠깐 켜지고, 실패는 copyText 가 알림·진단으로 알린다. */
export function useCopied(feature: string, code: string) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      clearTimeout(timer.current);
    };
  }, []);
  const copy = useCallback(
    async (text: string) => {
      if (!(await copyText(text, feature, code)) || !alive.current) return;
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), COPIED_MS);
    },
    [feature, code],
  );
  return { copied, copy };
}

/** 복사 ↔ 체크 아이콘. */
export function CopyIcon({ copied, size = 14 }: { copied: boolean; size?: number }) {
  return (
    <span className="copy-icon" data-on={copied}>
      <span>
        <IconCopy size={size} />
      </span>
      <CheckDraw on={copied} size={size} />
    </span>
  );
}

/** 바뀌는 글 — 처음 그릴 때는 조용하고, 글이 바뀌면 아래에서 떠오른다. */
export function SwapText({ children }: { children: string }) {
  const first = useRef<string | null>(children);
  if (first.current !== children) first.current = null;
  return (
    <span key={children} className={first.current === null ? "swap-text" : undefined}>
      {children}
    </span>
  );
}
