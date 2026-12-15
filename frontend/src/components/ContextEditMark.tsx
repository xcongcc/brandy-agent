import { EyeOff, PencilLine } from "lucide-react";

import { t } from "../lib/i18n";
import type { ContextEdit } from "../lib/transcript";
import { cn } from "../lib/cn";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

/**
 * Marks a transcript row whose entry pi changed in the model context with a
 * context_edit. The row stays on screen and in the session file.
 */
export function ContextEditMark({ edit, className }: { edit: ContextEdit; className?: string }) {
  const removed = edit === "removed";
  return (
    <Tooltip>
      <TooltipTrigger
        data-context-edit={edit}
        className={cn("flex items-center gap-1 rounded-sm text-micro text-faint", className)}
      >
        {removed ? <EyeOff size={11} aria-hidden /> : <PencilLine size={11} aria-hidden />}
        {removed ? t("Removed from context") : t("Edited in context")}
      </TooltipTrigger>
      <TooltipContent>
        {removed
          ? t("pi no longer sends this message to the model. It stays in the session file.")
          : t(
              "pi sends an edited version of this message to the model. The original stays in the session file.",
            )}
      </TooltipContent>
    </Tooltip>
  );
}
