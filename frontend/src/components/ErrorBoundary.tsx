import { CircleAlert, Clipboard, RefreshCw, RotateCcw } from "lucide-react";
import { Component, type ErrorInfo, type ReactNode } from "react";
import type { RootOptions } from "react-dom/client";

import * as Dialog from "@/components/ui/dialog-compat";
import { Button } from "@/components/ui/button";
import { DialogHeader, DialogOverlay, DialogSurface } from "@/components/ui/dialog-shell";
import { api } from "../lib/api";
import { cn } from "../lib/cn";
import { crashReset } from "../lib/crash-switch";
import { t } from "../lib/i18n";
import { supportReport } from "../lib/support-report";
import { toast } from "../lib/toast";
import { recordUiError, uiErrors } from "../lib/ui-errors";

/**
 * How the user recovers from a render error:
 * - `retry`: the region can render again (Try again, or new data).
 * - `restart`: the window needs a fresh start (the root, or a region that
 *   failed again right after Try again).
 * - `config`: the region shows configuration that may hold a value brandy
 *   cannot render; the user checks the file, then tries again.
 */
export type Recovery = "retry" | "restart" | "config";

export type FallbackProps = {
  error: unknown;
  reset: () => void;
  /** True when the region failed again after Try again without new data. */
  repeated: boolean;
};

type Props = {
  /** A stable region id for the error record, such as "tool-card" or "dialog:settings". */
  region: string;
  /** Any change (shallow) clears the error and counts as new data. */
  resetKeys?: unknown[];
  fallback: (props: FallbackProps) => ReactNode;
  children?: ReactNode;
};

type State = { failed: boolean; error: unknown; catches: number };

/**
 * Catches errors thrown while its subtree renders, in effects, and in
 * constructors, including subtrees in portals. Event handlers and promises are
 * not covered; they catch their own errors and show a toast.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { failed: false, error: null, catches: 0 };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { failed: true, error };
  }

  /** The resetKeys of the last catch; other keys start a new generation. */
  private caughtKeys: unknown[] | undefined;

  componentDidCatch(error: unknown, info: ErrorInfo) {
    recordUiError(this.props.region, error, info.componentStack);
    const fresh = changed(this.caughtKeys, this.props.resetKeys);
    this.caughtKeys = this.props.resetKeys;
    // The first catch for new data is a first failure, not a repeat.
    this.setState((state) => ({ catches: fresh ? 1 : state.catches + 1 }));
  }

  componentDidUpdate(prev: Props, prevState: State) {
    // Only an error from an earlier commit is cleared by new data. When the
    // new data itself threw in this commit, the fallback stays.
    if (prevState.failed && this.state.failed && changed(prev.resetKeys, this.props.resetKeys)) {
      this.setState({ failed: false, error: null });
    }
  }

  reset = () => {
    crashReset();
    this.setState({ failed: false, error: null });
  };

  render() {
    if (!this.state.failed) return this.props.children;
    return this.props.fallback({
      error: this.state.error,
      reset: this.reset,
      repeated: this.state.catches > 1,
    });
  }
}

/**
 * Options for every React root. React reports a caught error to the console by
 * default; the boundary records it already (`componentDidCatch`), so a caught
 * error is logged once. An uncaught one (the root boundary itself failed) is
 * recorded here.
 */
export const rootErrorOptions: RootOptions = {
  onCaughtError: () => {},
  onUncaughtError: (error, info) => recordUiError("root", error, info.componentStack),
};

function changed(a: unknown[] | undefined, b: unknown[] | undefined): boolean {
  if (a === b) return false;
  if (!a || !b || a.length !== b.length) return true;
  return a.some((value, i) => !Object.is(value, b[i]));
}

/** Copies the support report with the recent interface errors. */
export async function copyErrorDetails() {
  const diag = await api.diagnostics().catch(() => null);
  try {
    await navigator.clipboard.writeText(supportReport(diag, uiErrors()));
    toast.success(t("Details copied"));
  } catch {
    toast.error(t("Could not access the clipboard"));
  }
}

function reloadWindow() {
  window.location.reload();
}

/** A one-line notice for one transcript item. */
export function InlineErrorFallback({
  message,
  reset,
  repeated,
}: {
  message: string;
  reset: () => void;
  repeated?: boolean;
}) {
  return (
    <div
      role="alert"
      className="my-2 flex flex-wrap items-center gap-2 rounded-md border border-danger/20 bg-danger/5 px-3 py-1.5 text-label text-danger"
    >
      <CircleAlert size={13} className="shrink-0" />
      <span className="min-w-0 flex-1">{message}</span>
      <Button variant="ghost" size="xs" onClick={reset}>
        <RotateCcw />
        {t("Try again")}
      </Button>
      {repeated ? (
        <Button variant="ghost" size="xs" onClick={reloadWindow}>
          <RefreshCw />
          {t("Reload window")}
        </Button>
      ) : null}
    </div>
  );
}

function hint(kind: Recovery): string | null {
  if (kind === "config") {
    return t("A settings file may contain a value brandy cannot show. Check it, then try again.");
  }
  if (kind === "restart") {
    return `${t("Try again keeps your drafts, and open chats keep running.")} ${t(
      "After a reload, brandy reopens the last chat from its history.",
    )}`;
  }
  return null;
}

function Actions({
  kind,
  reset,
  onClose,
  closeLabel,
}: {
  kind: Recovery;
  reset: () => void;
  onClose?: () => void;
  closeLabel?: string;
}) {
  return (
    <div className="flex flex-wrap items-center justify-center gap-2">
      <Button variant={kind === "restart" ? "primary" : "secondary"} size="sm" onClick={reset}>
        <RotateCcw />
        {t("Try again")}
      </Button>
      {kind === "restart" ? (
        <Button variant="outline" size="sm" onClick={reloadWindow}>
          <RefreshCw />
          {t("Reload window")}
        </Button>
      ) : null}
      <Button variant="outline" size="sm" onClick={() => void copyErrorDetails()}>
        <Clipboard />
        {t("Copy details")}
      </Button>
      {onClose ? (
        <Button variant="ghost" size="sm" onClick={onClose}>
          {closeLabel ?? t("Close")}
        </Button>
      ) : null}
    </div>
  );
}

/** A centred notice that replaces a panel or region. */
export function PanelErrorFallback({
  kind = "retry",
  reset,
  repeated,
  onClose,
  closeLabel,
  className,
}: {
  kind?: Recovery;
  reset: () => void;
  repeated?: boolean;
  onClose?: () => void;
  closeLabel?: string;
  className?: string;
}) {
  const shown = repeated && kind === "retry" ? "restart" : kind;
  const note = hint(shown);
  return (
    <div
      role="alert"
      className={cn("flex h-full min-h-0 items-center justify-center p-4 text-center", className)}
    >
      <div className="flex max-w-[420px] flex-col items-center gap-2">
        <CircleAlert size={16} className="text-danger" />
        <p className="text-label font-medium text-fg">
          {shown === "restart"
            ? t("brandy hit an interface error")
            : t("This part of the window hit an error.")}
        </p>
        {note ? <p className="text-label leading-5 text-subtle">{note}</p> : null}
        <div className="mt-1">
          <Actions kind={shown} reset={reset} onClose={onClose} closeLabel={closeLabel} />
        </div>
      </div>
    </div>
  );
}

/** Replaces a dialog that failed to render, so it can still be closed. */
export function DialogErrorFallback({
  open,
  onOpenChange,
  kind = "retry",
  reset,
  repeated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  kind?: Recovery;
  reset: () => void;
  repeated?: boolean;
}) {
  const shown = repeated && kind === "retry" ? "restart" : kind;
  const note = hint(shown);
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <DialogOverlay />
        <DialogSurface width="sm">
          <DialogHeader
            icon={<CircleAlert size={15} className="text-danger" />}
            title={
              shown === "restart"
                ? t("brandy hit an interface error")
                : t("This part of the window hit an error.")
            }
          />
          <div role="alert" className="flex flex-col gap-3 px-5 py-4">
            {note ? <p className="text-label leading-5 text-subtle">{note}</p> : null}
            <Actions kind={shown} reset={reset} />
          </div>
        </DialogSurface>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * Wraps an App-level dialog. A crash shows a dialog that still closes; closing
 * and reopening it tries the real dialog again.
 */
export function DialogBoundary({
  region,
  open,
  onOpenChange,
  kind = "retry",
  children,
}: {
  region: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  kind?: Recovery;
  children?: ReactNode;
}) {
  return (
    <ErrorBoundary
      region={`dialog:${region}`}
      resetKeys={[open]}
      fallback={({ reset, repeated }) => (
        <DialogErrorFallback
          open={open}
          onOpenChange={onOpenChange}
          kind={kind}
          reset={reset}
          repeated={repeated}
        />
      )}
    >
      {children}
    </ErrorBoundary>
  );
}
