import * as Dialog from "@/components/ui/dialog-compat";
import { Button } from "@/components/ui/button";
import { DialogHeader, DialogOverlay, DialogSurface } from "@/components/ui/dialog-shell";
import { Select } from "@/components/ui/select";
import { useEffect, useId, useRef, useState } from "react";

import {
  DEFAULT_SLIM_KEEP,
  isEmptySlim,
  parseSlimStatus,
  SLIM_KEEP_OPTIONS,
  SLIM_STATUS,
  slimPreview,
  type SlimCount,
  type SlimTurn,
} from "../lib/context-slim";
import { localeTag, t } from "../lib/i18n";
import { canEditMessages, useChat } from "../store/chat";

/** What slimming takes out, as short phrases: tool outputs, images, thinking blocks. */
export function slimParts(slim: SlimCount): string[] {
  const parts: string[] = [];
  if (slim.tools > 0) {
    parts.push(
      slim.tools === 1 ? t("1 tool output") : t("{count} tool outputs", { count: slim.tools }),
    );
  }
  if (slim.images > 0) {
    parts.push(slim.images === 1 ? t("1 image") : t("{count} images", { count: slim.images }));
  }
  if (slim.thinking > 0) {
    parts.push(
      slim.thinking === 1
        ? t("1 thinking block")
        : t("{count} thinking blocks", { count: slim.thinking }),
    );
  }
  return parts;
}

/** Joins `slimParts` as a list in the interface language. */
export function slimList(slim: SlimCount): string {
  return slimParts(slim).join(t(", "));
}

/** pi's estimate of the tokens slimming saves, rounded for display. */
export function slimTokens(tokens: number): string {
  if (tokens < 1000) return t("about {count} tokens", { count: tokens });
  return t("about {count}k tokens", {
    count: Math.round(tokens / 1000).toLocaleString(localeTag()),
  });
}

function keepLabel(keep: number): string {
  return keep === 1 ? t("The last turn") : t("The last {count} turns", { count: keep });
}

/**
 * Shows what slimming the context takes out and asks how many recent turns to
 * keep intact. `turns` is the bridge's preview; null means it has not sent
 * one, and Slim stays disabled.
 */
export function SlimContextDialog({
  open,
  onOpenChange,
  turns,
  busy,
  onSlim,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  turns: SlimTurn[] | null;
  /** pi is running or compacting this session; the bridge would refuse. */
  busy?: boolean;
  onSlim: (keep: number) => void;
}) {
  const [keep, setKeep] = useState<number>(DEFAULT_SLIM_KEEP);
  const keepId = useId();
  const summaryId = useId();
  const select = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) setKeep(DEFAULT_SLIM_KEEP);
  }, [open]);

  const slim = turns ? slimPreview(turns, keep) : null;
  const empty = !slim || isEmptySlim(slim);
  const ready = !empty && !busy;

  const submit = () => {
    if (!ready) return;
    onOpenChange(false);
    onSlim(keep);
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <DialogOverlay />
        <DialogSurface
          width="sm"
          initialFocus={() => select.current?.querySelector<HTMLElement>("button") ?? true}
        >
          <DialogHeader
            title={t("Slim context")}
            description={t(
              "Replaces old tool outputs and images with short placeholders and leaves out old thinking, without a model call. The chat and the session file keep everything.",
            )}
            closeLabel={t("Close slim dialog")}
          />
          <div className="flex flex-col gap-3 px-5 py-4">
            <div ref={select} className="flex items-center gap-2 text-label text-subtle">
              <span id={keepId}>{t("Keep intact")}</span>
              <Select
                value={String(keep)}
                options={SLIM_KEEP_OPTIONS.map((n) => ({ value: String(n), label: keepLabel(n) }))}
                onValueChange={(value) => setKeep(Number(value))}
                ariaLabel={t("Keep intact")}
                className="w-40"
              />
            </div>
            <div
              id={summaryId}
              data-slim-preview
              aria-live="polite"
              className="rounded-md border border-border bg-surface-2 px-3 py-2 text-label leading-5"
            >
              {turns === null ? (
                <span className="text-faint">{t("Waiting for the context preview from pi.")}</span>
              ) : empty ? (
                <span className="text-faint">
                  {t("Nothing to slim before the turns you keep.")}
                </span>
              ) : (
                <>
                  <span className="text-fg">
                    {t("Takes out {what}", { what: slimList(slim!) })}
                  </span>
                  <span className="block text-micro text-faint">{slimTokens(slim!.tokens)}</span>
                </>
              )}
            </div>
            <p className="text-micro leading-4 text-faint">
              {busy
                ? t("Wait for the current run to finish before slimming the context.")
                : t(
                    "The model sees the placeholders from your next message on. Tool outputs under 1,000 characters and your own text stay. This cannot be undone on this branch.",
                  )}
            </p>
            <div className="flex justify-end gap-2">
              <Dialog.Close asChild>
                <Button variant="outline" size="md">
                  {t("Cancel")}
                </Button>
              </Dialog.Close>
              <Button
                variant="primary"
                size="md"
                disabled={!ready}
                aria-describedby={summaryId}
                onClick={submit}
              >
                {t("Slim")}
              </Button>
            </div>
          </div>
        </DialogSurface>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * The slim dialog for one chat: the session that was active when it opened,
 * since the native menu can switch chats while it is open. It closes when
 * that session stops running and is busy while that session cannot edit
 * its messages.
 */
export function SessionSlimContextDialog({
  sessionKey,
  onClose,
  onSlim,
}: {
  /** The chat to slim; null while the dialog is closed. */
  sessionKey: string | null;
  onClose: () => void;
  onSlim: (sessionKey: string, keep: number) => void;
}) {
  const live = useChat((s) => (sessionKey ? Boolean(s.sessions[sessionKey]?.appId) : false));
  const busy = useChat((s) => {
    const session = sessionKey ? s.sessions[sessionKey] : undefined;
    return session ? !canEditMessages(session) : false;
  });
  const status = useChat((s) =>
    sessionKey ? s.sessions[sessionKey]?.statuses[SLIM_STATUS] : undefined,
  );

  useEffect(() => {
    if (sessionKey && !live) onClose();
  }, [sessionKey, live, onClose]);

  return (
    <SlimContextDialog
      open={sessionKey !== null && live}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      turns={parseSlimStatus(status)}
      busy={busy}
      onSlim={(keep) => {
        if (sessionKey) onSlim(sessionKey, keep);
      }}
    />
  );
}
