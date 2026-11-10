import type { CSSProperties, JSX } from "react";
import { IconPin, IconMinimize, IconMaximize } from "./icons";
import { WindowCloseButton } from "./common/WindowCloseButton";
import { useWindowControls } from "../lib/hooks/useWindowControls";
import { isBrowser } from "../lib/env";
import { t } from "../i18n/t";

export interface WindowPinButtonProps {
  isPinned?: boolean;
  isPinBusy?: boolean;
  isPinnedBusy?: boolean;
  onTogglePin?: () => void | Promise<void>;
  testId?: string;
  className?: string;
  style?: CSSProperties;
}

/** Standalone Pin (Always-on-top) button for flexible placement. */
export function WindowPinButton(props: WindowPinButtonProps): JSX.Element {
  const isBusy = props.isPinBusy ?? props.isPinnedBusy;
  return (
    <button
      type="button"
      className={props.className ? `icon-btn ${props.className}` : "icon-btn"}
      onClick={props.onTogglePin ? () => void props.onTogglePin?.() : undefined}
      disabled={isBusy}
      title={t("window.always_on_top")}
      aria-label={t("window.always_on_top")}
      aria-pressed={props.isPinned}
      aria-busy={isBusy}
      data-testid={props.testId}
      style={{
        color: props.isPinned ? "var(--accent)" : undefined,
        opacity: isBusy ? 0.6 : 1,
        ...props.style,
      }}
    >
      <IconPin size={16} strokeWidth={1.8} />
    </button>
  );
}

export interface WindowMinimizeButtonProps {
  onMinimize?: () => void | Promise<void>;
  testId?: string;
  className?: string;
  style?: CSSProperties;
}

/** Standalone Minimize button. */
export function WindowMinimizeButton(props: WindowMinimizeButtonProps): JSX.Element {
  return (
    <button
      type="button"
      className={props.className ? `icon-btn ${props.className}` : "icon-btn"}
      onClick={props.onMinimize ? () => void props.onMinimize?.() : undefined}
      title={t("window.minimize")}
      aria-label={t("window.minimize")}
      data-testid={props.testId}
      style={props.style}
    >
      <IconMinimize size={14} strokeWidth={2} />
    </button>
  );
}

export interface WindowMaximizeButtonProps {
  onMaximize?: () => void | Promise<void>;
  testId?: string;
  className?: string;
  style?: CSSProperties;
}

/** Standalone Maximize/Restore button. */
export function WindowMaximizeButton(props: WindowMaximizeButtonProps): JSX.Element {
  return (
    <button
      type="button"
      className={props.className ? `icon-btn ${props.className}` : "icon-btn"}
      onClick={props.onMaximize ? () => void props.onMaximize?.() : undefined}
      title={t("window.maximize")}
      aria-label={t("window.maximize")}
      data-testid={props.testId}
      style={props.style}
    >
      <IconMaximize size={12} strokeWidth={2} />
    </button>
  );
}

export interface WindowControlsProps {
  /** Whether running in browser mode (Tauri IPC unavailable). Defaults to isBrowser(). Returns null if true. */
  browser?: boolean;
  /** Whether to show the Pin (Always-on-top) button. Defaults to true. */
  showPin?: boolean;
  /** Whether to show the Minimize button. Defaults to true. */
  showMinimize?: boolean;
  /** Whether to show the Maximize/Restore button. Defaults to true. */
  showMaximize?: boolean;
  /** Whether to show the Close button. Defaults to true. */
  showClose?: boolean;
  /** Custom handler for close. Defaults to closeWindow() from useWindowControls. */
  onClose?: () => void | Promise<void>;
  /** Custom handler for minimize. Defaults to minimizeWindow() from useWindowControls. */
  onMinimize?: () => void | Promise<void>;
  /** Custom handler for toggle maximize. Defaults to toggleMaximizeWindow() from useWindowControls. */
  onMaximize?: () => void | Promise<void>;
  /** Custom handler for pin toggle. Defaults to toggleAlwaysOnTop() from useWindowControls. */
  onTogglePin?: () => void | Promise<void>;
  /** Controlled pinned state. Overrides hook state if provided. */
  isPinned?: boolean;
  /** Controlled pin busy state. Overrides hook state if provided. */
  isPinBusy?: boolean;
  isPinnedBusy?: boolean;
  /** Test ID for pin button. */
  pinTestId?: string;
  /** Test ID for minimize button. */
  minimizeTestId?: string;
  /** Test ID for maximize button. */
  maximizeTestId?: string;
  /** Test ID for close button. */
  closeTestId?: string;
  /** Optional container className. */
  className?: string;
  /** Optional container style. */
  style?: CSSProperties;
}

/**
 * Shared window management controls (Pin, Minimize, Maximize, Close).
 * Used by Briefing Window (BriefingWindowApp.tsx via AuxWindowChrome). The main window (App.tsx) uses the
 * standalone buttons because it already owns a useWindowControls instance.
 */
export function WindowControls(props: WindowControlsProps): JSX.Element | null {
  const browser = props.browser ?? isBrowser();
  const hook = useWindowControls(browser);

  if (browser) return null;

  const {
    showPin = true,
    showMinimize = true,
    showMaximize = true,
    showClose = true,
    isPinned = hook.alwaysOnTop,
    onTogglePin = hook.toggleAlwaysOnTop,
    onMinimize = hook.minimizeWindow,
    onMaximize = hook.toggleMaximizeWindow,
    onClose = hook.closeWindow,
    pinTestId,
    minimizeTestId,
    maximizeTestId,
    closeTestId,
    className,
    style,
  } = props;

  const isPinBusy = props.isPinBusy ?? props.isPinnedBusy ?? hook.alwaysOnTopBusy;

  return (
    <div
      className={className}
      data-tauri-drag-region="false"
      style={{
        display: "flex",
        alignItems: "center",
        gap: "var(--space-2)",
        ...style,
      }}
    >
      {showPin && (
        <WindowPinButton
          isPinned={isPinned}
          isPinBusy={isPinBusy}
          onTogglePin={onTogglePin}
          testId={pinTestId}
        />
      )}
      {showMinimize && (
        <WindowMinimizeButton
          onMinimize={onMinimize}
          testId={minimizeTestId}
        />
      )}
      {showMaximize && (
        <WindowMaximizeButton
          onMaximize={onMaximize}
          testId={maximizeTestId}
        />
      )}
      {showClose && (
        <WindowCloseButton
          onClose={onClose ? () => void onClose() : () => {}}
          testId={closeTestId}
        />
      )}
    </div>
  );
}
