import { ChevronDown, ChevronRight, Pencil, Plus } from "lucide-react";
import { useId, useState } from "react";

import { cn } from "../lib/cn";
import { t } from "../lib/i18n";
import type { Companion } from "../mygo";
import { CompanionAvatar } from "./CompanionAvatar";
import { Button } from "./ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "./ui/context-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

export function CompanionSection({
  companions,
  onCreate,
  onStart,
  onEdit,
}: {
  companions: Companion[];
  onCreate: () => void;
  onStart: (companion: Companion) => void;
  onEdit: (companion: Companion) => void;
}) {
  const [compact, setCompact] = useState(false);
  const listId = useId();
  const headingId = useId();
  const Chevron = compact ? ChevronRight : ChevronDown;

  return (
    <section aria-labelledby={headingId} className="mb-3 border-b border-border/70 px-1 pb-3">
      <div className="flex items-center justify-between gap-1 px-1">
        <Button
          variant="ghost"
          size="sm"
          className="px-1"
          aria-expanded={!compact}
          aria-controls={listId}
          onClick={() => setCompact((value) => !value)}
        >
          <span
            id={headingId}
            className="text-micro font-medium uppercase tracking-label text-faint"
          >
            {t("Companions")}
          </span>
          <Chevron className="text-faint" aria-hidden />
        </Button>
        <Tooltip>
          <TooltipTrigger
            render={<Button variant="ghost" size="icon-sm" />}
            aria-label={t("New companion")}
            onClick={onCreate}
          >
            <Plus className="size-4" aria-hidden />
          </TooltipTrigger>
          <TooltipContent>{t("New companion")}</TooltipContent>
        </Tooltip>
      </div>
      <ul
        id={listId}
        className={cn(
          "mt-1 min-w-0",
          compact ? "flex flex-wrap items-center gap-1.5 px-1" : "flex flex-col gap-0.5",
        )}
      >
        {companions.map((companion) => (
          <CompanionRow
            key={companion.id}
            companion={companion}
            compact={compact}
            onStart={() => onStart(companion)}
            onEdit={() => onEdit(companion)}
          />
        ))}
      </ul>
      {!compact && companions.length === 0 ? (
        <p className="px-2 pb-0.5 text-micro text-faint">
          {t("Save a role prompt to reuse in chats.")}
        </p>
      ) : null}
    </section>
  );
}

function CompanionRow({
  companion,
  compact,
  onStart,
  onEdit,
}: {
  companion: Companion;
  compact: boolean;
  onStart: () => void;
  onEdit: () => void;
}) {
  const startLabel = t("New chat with {name}", { name: companion.name });
  const editLabel = t("Edit companion {name}", { name: companion.name });
  const avatar = <CompanionAvatar name={companion.name} avatar={companion.avatar} />;

  return (
    <li className="min-w-0">
      <ContextMenu>
        <ContextMenuTrigger
          className={cn(
            "group/companion relative flex items-center rounded-md",
            !compact && "hover:bg-surface-2 focus-within:bg-surface-2",
          )}
        >
          {compact ? (
            <Tooltip>
              <TooltipTrigger
                render={<Button variant="ghost" size="icon-lg" className="rounded-full" />}
                aria-label={startLabel}
                onClick={onStart}
              >
                {avatar}
              </TooltipTrigger>
              <TooltipContent>{companion.name}</TooltipContent>
            </Tooltip>
          ) : (
            <Button
              variant="ghost"
              className="h-auto min-w-0 flex-1 justify-start gap-2 rounded-md px-2 py-1.5 text-left"
              aria-label={startLabel}
              onClick={onStart}
            >
              {avatar}
              <span className="min-w-0">
                <span className="block truncate text-label font-medium text-fg">
                  {companion.name}
                </span>
                <span className="block truncate text-micro font-normal text-subtle">
                  {companion.prompt}
                </span>
              </span>
            </Button>
          )}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant={compact ? "secondary" : "ghost"}
                  size={compact ? "icon-xs" : "icon-sm"}
                  className={cn(
                    "opacity-0 group-hover/companion:opacity-100 group-focus-within/companion:opacity-100",
                    compact
                      ? "pointer-events-none absolute -right-1.5 -bottom-1.5 group-hover/companion:pointer-events-auto group-focus-within/companion:pointer-events-auto"
                      : "mr-1",
                  )}
                />
              }
              aria-label={editLabel}
              onClick={onEdit}
            >
              <Pencil className="size-3" aria-hidden />
            </TooltipTrigger>
            <TooltipContent>{t("Edit companion")}</TooltipContent>
          </Tooltip>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem onClick={onEdit}>
            <Pencil className="size-3.5 text-subtle" aria-hidden />
            {t("Edit companion")}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    </li>
  );
}
