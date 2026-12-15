import * as Dialog from "@/components/ui/dialog-compat";
import { Button } from "@/components/ui/button";
import { DialogHeader, DialogOverlay, DialogSurface } from "@/components/ui/dialog-shell";
import { Field, Textarea } from "@/components/ui/field";
import { useEffect, useId, useRef, useState } from "react";

import { cn } from "../lib/cn";
import { COMPACT_FOCUS_LIMIT, cleanFocus, focusLength } from "../lib/compact-focus";
import { localeTag, t } from "../lib/i18n";
import { isImeEnter } from "../lib/ime";
import { formatShortcut, matchesShortcut } from "../lib/platform";
import { useChat } from "../store/chat";

const SUBMIT = "Mod+Enter";

/**
 * Asks for the focus of a manual compaction: text pi adds to its summary
 * prompt. The dialog closes when the compaction starts; the chat's compaction
 * row, the announcer, and a toast report how it went.
 */
export function CompactFocusDialog({
  open,
  onOpenChange,
  busy,
  onCompact,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** pi is already compacting this session. */
  busy?: boolean;
  onCompact: (focus: string) => void;
}) {
  const [focus, setFocus] = useState("");
  const fieldId = useId();
  const hintId = useId();
  const field = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (open) setFocus("");
  }, [open]);

  const length = focusLength(focus);
  const tooLong = length > COMPACT_FOCUS_LIMIT;
  const ready = length > 0 && !tooLong && !busy;

  const submit = () => {
    if (!ready) return;
    onOpenChange(false);
    onCompact(cleanFocus(focus));
  };

  const hint = tooLong
    ? t("{count} of {limit} characters. Shorten the focus to compact.", {
        count: length.toLocaleString(localeTag()),
        limit: COMPACT_FOCUS_LIMIT.toLocaleString(localeTag()),
      })
    : busy
      ? t("pi is compacting this chat. Wait for it to finish.")
      : length === 0
        ? t("Enter a focus to compact with it.")
        : t("{shortcut} compacts", { shortcut: formatShortcut(SUBMIT) });

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <DialogOverlay />
        <DialogSurface width="sm" initialFocus={field}>
          <DialogHeader
            title={t("Compact with focus")}
            description={t(
              "pi summarizes the earlier conversation and keeps the recent messages. Say what the summary must keep.",
            )}
            closeLabel={t("Close compact dialog")}
          />
          <div className="px-5 py-4">
            <Field label={t("Focus")} htmlFor={fieldId}>
              <Textarea
                id={fieldId}
                ref={field}
                rows={4}
                value={focus}
                aria-describedby={hintId}
                aria-invalid={tooLong || undefined}
                placeholder={t(
                  "For example: the failing tests, the API decisions, and the next steps",
                )}
                className="max-h-60 resize-y"
                onChange={(e) => setFocus(e.target.value)}
                onKeyDown={(e) => {
                  if (matchesShortcut(e.nativeEvent, SUBMIT) && !isImeEnter(e)) {
                    e.preventDefault();
                    submit();
                  }
                }}
              />
              <p
                id={hintId}
                className={cn("text-micro leading-4", tooLong ? "text-danger" : "text-faint")}
              >
                {hint}
              </p>
            </Field>
            <div className="mt-4 flex justify-end gap-2">
              <Dialog.Close asChild>
                <Button variant="outline" size="md">
                  {t("Cancel")}
                </Button>
              </Dialog.Close>
              <Button variant="primary" size="md" disabled={!ready} onClick={submit}>
                {t("Compact")}
              </Button>
            </div>
          </div>
        </DialogSurface>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * The focus dialog for one chat: the session that was active when it opened,
 * not whichever is active when Compact is pressed, since the native menu can
 * switch chats while the dialog is open. It closes when that session stops
 * running (closed, exited, or removed) and is busy while that session compacts.
 */
export function SessionCompactFocusDialog({
  sessionKey,
  onClose,
  onCompact,
}: {
  /** The chat to compact; null while the dialog is closed. */
  sessionKey: string | null;
  onClose: () => void;
  onCompact: (sessionKey: string, focus: string) => void;
}) {
  const live = useChat((s) => (sessionKey ? Boolean(s.sessions[sessionKey]?.appId) : false));
  const busy = useChat((s) => (sessionKey ? s.sessions[sessionKey]?.compacting : false));

  useEffect(() => {
    if (sessionKey && !live) onClose();
  }, [sessionKey, live, onClose]);

  return (
    <CompactFocusDialog
      open={sessionKey !== null && live}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      busy={busy}
      onCompact={(focus) => {
        if (sessionKey) onCompact(sessionKey, focus);
      }}
    />
  );
}
