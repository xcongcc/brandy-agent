import { Trash2, Undo2 } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { composerField, returnFocusTo, useFocusLeave } from "../lib/focus-return";
import { t } from "../lib/i18n";
import type { ChatItem } from "../lib/transcript";

/** Asks to delete a user message (with its turn) or an assistant reply. */
export type DeleteRequest = { id: string; kind: "user" | "assistant" };

/**
 * The Delete action of a message footer. A message that a compaction
 * summarized is no longer in the model context, so the action stays visible
 * but explains why it does nothing.
 */
export function DeleteMessageButton({
  item,
  onDelete,
}: {
  item: Extract<ChatItem, { kind: "user" | "assistant" }>;
  onDelete: (request: DeleteRequest) => void;
}) {
  const label = item.kind === "user" ? t("Delete message") : t("Delete reply");
  if (item.compacted) {
    return (
      <Tooltip>
        <TooltipTrigger
          render={<Button variant="ghost" size="xs" aria-disabled="true" />}
          className="cursor-default opacity-50 hover:bg-transparent hover:text-subtle"
          aria-label={label}
          data-delete-message="compacted"
        >
          <Trash2 size={11} />
          {t("Delete")}
        </TooltipTrigger>
        <TooltipContent>
          {t("This message is part of a compaction summary and can no longer be deleted.")}
        </TooltipContent>
      </Tooltip>
    );
  }
  return (
    <Button
      variant="ghost"
      size="xs"
      aria-label={label}
      data-delete-message={item.kind}
      onClick={() => onDelete({ id: item.id, kind: item.kind })}
    >
      <Trash2 size={11} />
      {t("Delete")}
    </Button>
  );
}

/** The group says pi no longer sends these rows; pi's own edit needs no second mark. */
function withoutEdit(row: ChatItem): ChatItem {
  return "contextEdit" in row && row.contextEdit ? { ...row, contextEdit: undefined } : row;
}

/**
 * A run of deleted messages, folded into one muted line that opens to the
 * messages. Undo is offered while pi has not applied the deletion yet.
 */
export function DeletedMessages({
  item,
  onRestore,
  renderRow,
}: {
  item: Extract<ChatItem, { kind: "deleted" }>;
  onRestore?: (entryIds: string[]) => void;
  renderRow: (row: ChatItem) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  // Undo replaces this row with the restored messages.
  const root = useFocusLeave<HTMLDivElement>(() => returnFocusTo(composerField));
  const count = item.rows.length;
  const pending = item.state === "pending";
  return (
    <div ref={root} className="my-2" data-deleted-messages={item.state}>
      <Trace>
        <TraceCollapsible open={open} onOpenChange={setOpen}>
          <div className="flex items-center gap-2">
            <TraceCollapsibleTrigger className="text-faint hover:text-subtle [&_svg]:size-3">
              <TraceLine className="gap-1.5 text-micro text-faint">
                <TraceIcon>
                  <Trash2 className="size-3" />
                </TraceIcon>
                <TraceTitle>
                  {count === 1 ? t("1 message deleted") : t("{count} messages deleted", { count })}
                </TraceTitle>
              </TraceLine>
            </TraceCollapsibleTrigger>
            {pending && onRestore ? (
              <Button
                variant="ghost"
                size="xs"
                aria-label={t("Undo deleting these messages")}
                onClick={() => onRestore(item.rows.map((row) => row.id))}
              >
                <Undo2 size={11} />
                {t("Undo")}
              </Button>
            ) : null}
          </div>
          <TraceCollapsibleContent className="pt-1">
            <p className="text-micro text-faint">
              {pending
                ? t(
                    "pi no longer sends these messages to the model. You can undo this until you send the next message. They stay in the session file.",
                  )
                : t(
                    "pi no longer sends these messages to the model. They stay in the session file.",
                  )}
            </p>
            {open ? (
              <div className="opacity-60" data-deleted-rows>
                {item.rows.map((row) => (
                  <div key={row.id}>{renderRow(withoutEdit(row))}</div>
                ))}
              </div>
            ) : null}
          </TraceCollapsibleContent>
        </TraceCollapsible>
      </Trace>
    </div>
  );
}
