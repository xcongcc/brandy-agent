import { ArrowRight, CircleAlert, HelpCircle, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Textarea, TextInput } from "@/components/ui/field";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

import {
  approvalOptionLabel,
  floorLabel,
  judgeNoteText,
  parseApprovalRequest,
  riskLabel,
  type ApprovalRequest,
} from "../lib/approval";
import { crashCheck } from "../lib/crash-switch";
import { isImeEnter } from "../lib/ime";
import { t } from "../lib/i18n";
import { formatShortcut, matchesShortcut } from "../lib/platform";
import type { ExtensionDialog, ExtensionUIResponse } from "../lib/pi-types";
import { ErrorBoundary, InlineErrorFallback } from "./ErrorBoundary";

type DockProps = {
  dialog: ExtensionDialog;
  pending: number;
  onRespond: (response: Omit<ExtensionUIResponse, "id">) => void;
  onTimeout?: () => void;
};

/**
 * The dock behind an error boundary. pi waits for an answer, so the fallback
 * keeps a way to answer: Cancel request.
 */
export function DialogDockBoundary({ onTimeout, ...props }: DockProps) {
  const { dialog } = props;
  // pi resolves a dialog with a timeout on its own; the dock must not linger.
  // The timer lives here so it also runs while the fallback is shown.
  const expired = useRef(onTimeout);
  useEffect(() => {
    expired.current = onTimeout;
  }, [onTimeout]);
  useEffect(() => {
    if (!dialog.timeout) return;
    const timer = setTimeout(() => expired.current?.(), dialog.timeout);
    return () => clearTimeout(timer);
  }, [dialog.id, dialog.timeout]);
  return (
    <ErrorBoundary
      region="dialog-dock"
      resetKeys={[props.dialog.id]}
      fallback={({ reset, repeated }) => (
        <div className="mx-auto w-full max-w-chat px-5 pb-2">
          <InlineErrorFallback
            message={t("Could not display this request")}
            reset={reset}
            repeated={repeated}
          />
          <div className="-mt-1 flex justify-end">
            <Button
              variant="outline"
              size="xs"
              onClick={() => props.onRespond({ cancelled: true })}
            >
              {t("Cancel request")}
            </Button>
          </div>
        </div>
      )}
    >
      <DialogDock {...props} />
    </ErrorBoundary>
  );
}

/** Only the dock UI; `DialogDockBoundary` owns the timeout and the error boundary. */
export function DialogDock({ dialog, pending, onRespond }: Omit<DockProps, "onTimeout">) {
  crashCheck("approval");
  const [text, setText] = useState(dialog.prefill ?? "");
  const options = (dialog.options ?? []).filter(
    (option) => !/type something\.?$/i.test(option.trim()),
  );
  const approval = parseApprovalRequest(dialog);

  const submitText = () => {
    if (text.trim()) onRespond({ value: text });
  };

  return (
    <div className="mx-auto w-full max-w-chat px-5 pb-2">
      <div className="overflow-hidden rounded-xl border border-brand/30 bg-surface shadow-float">
        <div className="flex items-start gap-2.5 border-b border-border/70 bg-brand-soft/40 px-3.5 py-2.5">
          <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-md border border-brand/30 bg-surface text-brand-ink">
            {dialog.method === "confirm" ? <CircleAlert size={11} /> : <HelpCircle size={11} />}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="text-label font-medium text-brand-ink">
                {dialog.method === "confirm" || approval
                  ? t("Approval needed")
                  : dialog.method === "select"
                    ? t("Choose an answer")
                    : dialog.method === "editor"
                      ? t("Edit text")
                      : t("Input needed")}
              </span>
              {pending > 1 ? (
                <span className="rounded-full border border-brand/25 px-1.5 py-0.5 text-micro text-brand-ink">
                  {t("1 of {count}", { count: pending })}
                </span>
              ) : null}
            </div>
            {approval ? (
              <ApprovalDetails request={approval} />
            ) : dialog.title ? (
              <div className="mt-1 whitespace-pre-wrap text-label font-medium leading-5">
                {dialog.title}
              </div>
            ) : null}
            {dialog.message ? (
              <div className="mt-1 whitespace-pre-wrap text-label leading-5 text-subtle">
                {dialog.message}
              </div>
            ) : null}
          </div>
          <Tooltip>
            <TooltipTrigger
              onClick={() => onRespond({ cancelled: true })}
              className="flex size-6 shrink-0 items-center justify-center rounded text-faint hover:bg-surface-2 hover:text-fg"
              aria-label={t("Cancel request")}
            >
              <X size={13} />
            </TooltipTrigger>
            <TooltipContent>{t("Cancel request")}</TooltipContent>
          </Tooltip>
        </div>

        <div className="px-3.5 py-2.5">
          {dialog.method === "confirm" ? (
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => onRespond({ confirmed: false })}
                className="h-8 rounded-md border border-control px-3 text-label text-subtle hover:bg-surface-2 hover:text-fg"
              >
                {t("Deny")}
              </button>
              <button
                type="button"
                onClick={() => onRespond({ confirmed: true })}
                className="h-8 rounded-md bg-primary px-3 text-label font-medium text-primary-foreground hover:opacity-90"
              >
                {t("Allow")}
              </button>
            </div>
          ) : dialog.method === "select" ? (
            <div>
              <div className="max-h-[260px] space-y-1 overflow-y-auto scroll-thin">
                {options.map((option, i) => (
                  <button
                    key={option}
                    type="button"
                    onClick={() => onRespond({ value: option })}
                    className="flex w-full items-start gap-2 rounded-md border border-border/70 bg-canvas px-2.5 py-2 text-left text-label leading-5 transition-colors hover:border-border-strong hover:bg-surface-2"
                  >
                    <span className="mt-0.5 w-4 shrink-0 text-right text-micro tabular-nums text-faint">
                      {i + 1}
                    </span>
                    <span className="min-w-0 flex-1 whitespace-pre-wrap">
                      {approval ? approvalOptionLabel(option) : option}
                    </span>
                    <ArrowRight size={11} className="mt-1 shrink-0 text-faint" />
                  </button>
                ))}
              </div>
              {!approval ? (
                <div className="mt-2 flex gap-2">
                  <TextInput
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !isImeEnter(e)) submitText();
                    }}
                    placeholder={t("Or type your own answer…")}
                    aria-label={t("Your answer")}
                    className="min-w-0 flex-1 text-label"
                  />
                  <button
                    type="button"
                    disabled={!text.trim()}
                    onClick={submitText}
                    className="h-8 rounded-md border border-control px-3 text-label text-subtle hover:bg-surface-2 hover:text-fg disabled:opacity-40"
                  >
                    {t("Send")}
                  </button>
                </div>
              ) : null}
            </div>
          ) : (
            <div>
              <Textarea
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (matchesShortcut(e.nativeEvent, "Mod+Enter") && !isImeEnter(e)) {
                    e.preventDefault();
                    submitText();
                  }
                }}
                placeholder={dialog.placeholder ?? ""}
                rows={dialog.method === "editor" ? 6 : 3}
                autoFocus
                aria-label={
                  dialog.title || (dialog.method === "editor" ? t("Edit text") : t("Input needed"))
                }
                className="resize-y text-label"
              />
              <div className="mt-2 flex items-center justify-end gap-2">
                <span className="mr-auto text-micro text-faint">
                  {t("{shortcut} to send", { shortcut: formatShortcut("Mod+Enter") })}
                </span>
                <button
                  type="button"
                  disabled={!text.trim()}
                  onClick={submitText}
                  className="h-8 rounded-md bg-primary px-3 text-label font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40"
                >
                  {t("Send")}
                </button>
              </div>
            </div>
          )}
          {dialog.timeout ? (
            <p className="mt-2 text-micro text-faint">
              {t("This request may resolve automatically after {seconds}s.", {
                seconds: Math.round(dialog.timeout / 1000),
              })}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** What an approval request asks about, translated; the AI check's reason is data. */
function ApprovalDetails({ request }: { request: ApprovalRequest }) {
  const target = [
    request.command ? `$ ${request.command}` : "",
    request.path ? `${t("Path")}: ${request.path}` : "",
    request.glob ? `${t("Pattern")}: ${request.glob}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <div data-approval-request className="mt-1 space-y-1.5">
      <div className="text-label font-medium leading-5">
        {t("Allow {tool}?", { tool: request.tool })}
      </div>
      {target ? (
        <pre className="max-h-32 overflow-auto scroll-thin whitespace-pre-wrap break-words rounded-md border border-border bg-canvas px-2 py-1.5 font-mono text-micro leading-4 text-subtle">
          {target}
        </pre>
      ) : null}
      {request.risks.length > 0 ? (
        <ul className="space-y-0.5 text-label leading-5 text-subtle">
          {request.risks.map((code) => (
            <li key={code}>{riskLabel(code)}</li>
          ))}
        </ul>
      ) : null}
      {request.floor.length > 0 ? (
        <p className="text-micro leading-4 text-warning">
          {t("Auto always asks before {items}.", {
            items: request.floor.map(floorLabel).join(t(", ")),
          })}
        </p>
      ) : null}
      {request.judge ? (
        <div className="text-micro leading-4 text-faint">
          <p>{judgeNoteText(request.judge)}</p>
          {request.judge.status === "ask" && request.judge.reason ? (
            <p data-judge-reason className="mt-0.5 text-subtle">
              “{request.judge.reason}”
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
