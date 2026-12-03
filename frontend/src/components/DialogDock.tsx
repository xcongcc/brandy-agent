import { ArrowRight, CircleAlert, HelpCircle, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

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
import {
  focusComposer,
  focusIsLost,
  requestTakesFocus,
  returnFocusFromDock,
} from "../lib/focus-return";
import { isImeEnter } from "../lib/ime";
import { t } from "../lib/i18n";
import { formatShortcut, matchesShortcut } from "../lib/platform";
import type { ExtensionDialog, ExtensionUIResponse } from "../lib/pi-types";
import { ErrorBoundary, InlineErrorFallback } from "./ErrorBoundary";
import { FocusReturn } from "./FocusReturn";

const POPUP = '[data-slot="dialog-popup"]';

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
  // When the request leaves (answered, cancelled, timed out) while it holds
  // focus, focus goes to the next request or the composer.
  return (
    <FocusReturn onLeave={returnFocusFromDock}>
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
    </FocusReturn>
  );
}

/** The heading of a request, by its kind. */
function requestLabel(dialog: ExtensionDialog, approval: ApprovalRequest | undefined): string {
  if (dialog.method === "confirm" || approval) return t("Approval needed");
  if (dialog.method === "select") return t("Choose an answer");
  if (dialog.method === "editor") return t("Edit text");
  return t("Input needed");
}

/** What `SessionAnnouncer` reads when a request arrives: its kind and its question. */
export function requestAnnouncement(dialog: ExtensionDialog): string {
  const approval = parseApprovalRequest(dialog);
  const label = requestLabel(dialog, approval);
  const detail = approval
    ? t("Allow {tool}?", { tool: approval.tool })
    : (dialog.title ?? "").split("\n")[0]!.trim();
  return detail ? t("{label}: {detail}", { label, detail }) : label;
}

/**
 * Only the dock UI; `DialogDockBoundary` owns the timeout and the error boundary.
 *
 * When the request appears, it takes focus if focus is nowhere, already in the
 * dock slot, or in the composer the dock handed it to (`requestTakesFocus`).
 * Focus goes to the request itself, never to an option, so a pending Enter or
 * Space cannot answer it; a text request focuses its field. Esc moves focus to
 * the composer and leaves the request pending. A request that arrives while a
 * modal dialog holds focus takes focus when that dialog closes and leaves
 * focus nowhere.
 */
export function DialogDock({ dialog, pending, onRespond }: Omit<DockProps, "onTimeout">) {
  crashCheck("approval");
  const [text, setText] = useState(dialog.prefill ?? "");
  const options = (dialog.options ?? []).filter(
    (option) => !/type something\.?$/i.test(option.trim()),
  );
  const approval = parseApprovalRequest(dialog);
  const section = useRef<HTMLElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const titleId = useId();
  const detailsId = useId();
  const questionId = useId();
  const hasDetails = Boolean(approval || dialog.title || dialog.message);
  const groupLabel = approval || dialog.title ? questionId : titleId;

  useLayoutEffect(() => {
    const el = section.current;
    if (!el || !requestTakesFocus(el.closest("[data-dock-slot]"))) return;
    (field.current ?? el).focus();
  }, []);

  // A modal dialog (the command palette, for example) that held focus when the
  // request arrived returns focus to its opener when it closes. When that
  // opener was nothing, focus would fall to body; it goes to the request.
  // Watch for the dialog leaving the document rather than for focusout: an
  // engine may remove the focused field without a blur event.
  useEffect(() => {
    let frame = 0;
    let dialogOpen = document.querySelector(POPUP) !== null;
    const observer = new MutationObserver(() => {
      const wasOpen = dialogOpen;
      dialogOpen = document.querySelector(POPUP) !== null;
      if (!wasOpen || dialogOpen) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (focusIsLost()) (field.current ?? section.current)?.focus();
      });
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);

  const submitText = () => {
    if (text.trim()) onRespond({ value: text });
  };

  return (
    <div className="mx-auto w-full max-w-chat px-5 pb-2">
      <section
        ref={section}
        tabIndex={-1}
        data-dock-request
        aria-labelledby={titleId}
        aria-describedby={hasDetails ? detailsId : undefined}
        onKeyDown={(e) => {
          if (e.key !== "Escape" || e.defaultPrevented || isImeEnter(e)) return;
          if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
          // Leave the request pending; the window handler sees the default prevented.
          e.preventDefault();
          focusComposer();
        }}
        className="overflow-hidden rounded-xl border border-brand/30 bg-surface shadow-float"
      >
        <div className="flex items-start gap-2.5 border-b border-border/70 bg-brand-soft/40 px-3.5 py-2.5">
          <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-md border border-brand/30 bg-surface text-brand-ink">
            {dialog.method === "confirm" ? (
              <CircleAlert aria-hidden size={11} />
            ) : (
              <HelpCircle aria-hidden size={11} />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h2 id={titleId} className="text-label font-medium text-brand-ink">
                {requestLabel(dialog, approval)}
              </h2>
              {pending > 1 ? (
                <span className="rounded-full border border-brand/25 px-1.5 py-0.5 text-micro text-brand-ink">
                  {t("1 of {count}", { count: pending })}
                </span>
              ) : null}
            </div>
            {hasDetails ? (
              <div id={detailsId}>
                {approval ? (
                  <ApprovalDetails request={approval} questionId={questionId} />
                ) : dialog.title ? (
                  <div
                    id={questionId}
                    className="mt-1 whitespace-pre-wrap text-label font-medium leading-5"
                  >
                    {dialog.title}
                  </div>
                ) : null}
                {dialog.message ? (
                  <div className="mt-1 whitespace-pre-wrap text-label leading-5 text-subtle">
                    {dialog.message}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
          <Tooltip>
            <TooltipTrigger
              onClick={() => onRespond({ cancelled: true })}
              className="flex size-6 shrink-0 items-center justify-center rounded text-faint hover:bg-surface-2 hover:text-fg"
              aria-label={t("Cancel request")}
            >
              <X aria-hidden size={13} />
            </TooltipTrigger>
            <TooltipContent>{t("Cancel request")}</TooltipContent>
          </Tooltip>
        </div>

        <div className="px-3.5 py-2.5">
          {dialog.method === "confirm" ? (
            <div role="group" aria-labelledby={groupLabel} className="flex justify-end gap-2">
              <Button variant="outline" size="md" onClick={() => onRespond({ confirmed: false })}>
                {t("Deny")}
              </Button>
              <Button variant="primary" size="md" onClick={() => onRespond({ confirmed: true })}>
                {t("Allow")}
              </Button>
            </div>
          ) : dialog.method === "select" ? (
            <div>
              <div
                role="group"
                aria-labelledby={groupLabel}
                className="max-h-[260px] space-y-1 overflow-y-auto scroll-thin"
              >
                {options.map((option, i) => (
                  <button
                    key={option}
                    type="button"
                    onClick={() => onRespond({ value: option })}
                    className="flex w-full items-start gap-2 rounded-md border border-border/70 bg-canvas px-2.5 py-2 text-left text-label leading-5 transition-colors hover:border-border-strong hover:bg-surface-2"
                  >
                    <span
                      aria-hidden
                      className="mt-0.5 w-4 shrink-0 text-right text-micro tabular-nums text-faint"
                    >
                      {i + 1}
                    </span>
                    <span className="min-w-0 flex-1 whitespace-pre-wrap">
                      {approval ? approvalOptionLabel(option) : option}
                    </span>
                    <ArrowRight aria-hidden size={11} className="mt-1 shrink-0 text-faint" />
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
                  <Button variant="outline" size="md" disabled={!text.trim()} onClick={submitText}>
                    {t("Send")}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : (
            <div>
              <Textarea
                ref={field}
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
                aria-label={
                  dialog.title || (dialog.method === "editor" ? t("Edit text") : t("Input needed"))
                }
                className="resize-y text-label"
              />
              <div className="mt-2 flex items-center justify-end gap-2">
                <span className="mr-auto text-micro text-faint">
                  {t("{shortcut} to send", { shortcut: formatShortcut("Mod+Enter") })}
                </span>
                <Button variant="primary" size="md" disabled={!text.trim()} onClick={submitText}>
                  {t("Send")}
                </Button>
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
      </section>
    </div>
  );
}

/** What an approval request asks about, translated; the AI check's reason is data. */
function ApprovalDetails({
  request,
  questionId,
}: {
  request: ApprovalRequest;
  questionId: string;
}) {
  const target = [
    request.command ? `$ ${request.command}` : "",
    request.path ? `${t("Path")}: ${request.path}` : "",
    request.glob ? `${t("Pattern")}: ${request.glob}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <div data-approval-request className="mt-1 space-y-1.5">
      <div id={questionId} className="text-label font-medium leading-5">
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
