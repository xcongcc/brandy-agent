import { useLayoutEffect, useRef } from "react";

import { composerField } from "../lib/focus-return";
import { t } from "../lib/i18n";
import { ConfirmDialog } from "./ConfirmDialog";
import type { DeleteRequest } from "./DeletedMessages";

/**
 * Confirms deleting a message (ADR-037). A user message goes with its whole
 * turn, a reply with the results of its tool calls. The copy says that the
 * session file keeps the messages.
 */
export function DeleteMessageDialog({
  request,
  busy,
  onCancel,
  onConfirm,
}: {
  request: DeleteRequest | null;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (request: DeleteRequest) => void | Promise<void>;
}) {
  // The Delete button that opened the dialog. After a deletion its row is
  // folded away, so focus goes to the composer instead.
  const opener = useRef<HTMLElement | null>(null);
  const open = request !== null;
  useLayoutEffect(() => {
    // Runs before the dialog takes focus.
    opener.current =
      open && document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }, [open]);
  const user = request?.kind === "user";
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onCancel();
      }}
      busy={busy}
      title={user ? t("Delete this message and its replies?") : t("Delete this reply?")}
      message={[
        user
          ? t(
              "pi stops sending this message, the replies to it, and their tool calls to the model. You can undo this until you send the next message.",
            )
          : t(
              "pi stops sending this reply and the results of its tool calls to the model. You can undo this until you send the next message.",
            ),
        t("The messages stay in the session file, so this frees no disk space."),
      ].join("\n\n")}
      confirmLabel={t("Delete")}
      danger
      finalFocus={() => {
        const el = opener.current;
        return el?.isConnected ? el : composerField();
      }}
      onConfirm={() => (request ? onConfirm(request) : undefined)}
    />
  );
}
