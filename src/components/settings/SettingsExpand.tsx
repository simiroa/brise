/**
 * 설정 표의 펼침 줄(AUDIT-2026-11-27 C5) — 브리프 블록 표와 문구 소스 목록이 같이 쓰는 두 가지: "한 번에 하나만 펼침" 상태와
 * 펼침 버튼(캐럿·aria-expanded). 줄의 모양(마크업·CSS)은 목록마다 다르므로 각자 갖는다. 상태는 목록마다 따로다 — 문구 목록은
 * 블록 표의 펼친 칸 안에 들어 있어, 공유하면 소스를 펼칠 때 바깥 칸이 닫힌다.
 */
import { useState, type ReactNode } from "react";
import { IconCaret } from "../icons";

export function useSingleOpen<T extends string>() {
  const [open, setOpen] = useState<T | null>(null);
  const toggle = (id: T) => setOpen((o) => (o === id ? null : id));
  return { open, setOpen, toggle };
}

/** `disabled` = 펼칠 것이 없는 줄(캐럿 없음, aria-expanded 없음). */
export function SettingsExpandButton({ open, onToggle, disabled, className, testid, children }: {
  open: boolean;
  onToggle: () => void;
  disabled?: boolean;
  className: string;
  testid?: string;
  children: ReactNode;
}) {
  return (
    <button type="button" className={className} aria-expanded={disabled ? undefined : open} disabled={disabled} onClick={onToggle} data-testid={testid}>
      {!disabled && <IconCaret dir={open ? "down" : "right"} size={12} aria-hidden />}
      {children}
    </button>
  );
}
