import { ChevronDown, ChevronRight, Pencil, Plus, TriangleAlert } from "lucide-react";
import { useId, useState } from "react";

import { cn } from "../lib/cn";
import { t, type MessageKey } from "../lib/i18n";
import { pathName } from "../lib/paths";
import type { Companion, Issue, List } from "../mygo";
import { CompanionAvatar } from "./CompanionAvatar";
import { Button } from "./ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "./ui/context-menu";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

/** Reason codes from internal/companions, mapped to copy. Unknown codes show as is. */
const ISSUE_REASONS: Record<string, MessageKey> = {
  unreadable: "The file could not be read.",
  "too-large": "The file is larger than 256 KB.",
  "invalid-utf8": "The file is not UTF-8 text.",
  "missing-frontmatter": "The file does not start with --- frontmatter.",
  yaml: "The frontmatter is not valid YAML.",
  "not-mapping": "The frontmatter is not a set of keys.",
  "name-missing": "The frontmatter has no name.",
  "name-not-string": "The name is not text.",
  "name-too-long": "The name is longer than 80 characters.",
  "description-not-string": "The description is not text.",
  "description-too-long": "The description is longer than 1000 characters.",
  "prompt-empty": "The file has no role prompt after the frontmatter.",
  "prompt-too-long": "The role prompt is longer than 16000 characters.",
  "duplicate-name": "Another file in this folder already uses this name.",
};

export function issueReason(issue: Issue): string {
  const key = ISSUE_REASONS[issue.code];
  return key ? t(key) : issue.code;
}

export function CompanionSection({
  list,
  onCreate,
  onStart,
  onEdit,
  onRetry,
  onReset,
}: {
  list: List | null;
  onCreate: () => void;
  onStart: (companion: Companion) => void;
  onEdit: (companion: Companion) => void;
  onRetry: () => void;
  onReset: () => void;
}) {
  const [compact, setCompact] = useState(false);
  const listId = useId();
  const headingId = useId();
  const Chevron = compact ? ChevronRight : ChevronDown;
  const companions = list?.companions ?? [];
  const issues = list?.issues ?? [];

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
      {list?.migrationError ? (
        <div role="alert" className="mx-1 mt-1 flex flex-col gap-1.5 px-1 py-1">
          <p className="text-label text-danger">
            {t("Companions could not be moved from settings.json to companion files.")}
          </p>
          <p className="break-words text-micro text-subtle">{list.migrationError}</p>
          <p className="text-micro text-faint">
            {t("Chats with these companions run without their role prompt until this succeeds.")}
          </p>
          <Button variant="outline" size="sm" className="self-start" onClick={onRetry}>
            {t("Retry")}
          </Button>
        </div>
      ) : null}
      {list?.indexError ? (
        <div role="alert" className="mx-1 mt-1 flex flex-col gap-1.5 px-1 py-1">
          <p className="text-label text-danger">{t("brandy cannot use companions.json.")}</p>
          <p className="break-words text-micro text-subtle">{list.indexError}</p>
          {list.indexResettable ? (
            <>
              <p className="text-micro text-faint">
                {t(
                  "Reset keeps the damaged file as a backup and starts a new index. Companion files stay; their avatars are lost.",
                )}
              </p>
              <Button variant="outline" size="sm" className="self-start" onClick={onReset}>
                {t("Reset index")}
              </Button>
            </>
          ) : (
            <p className="text-micro text-faint">
              {t("Fix the file's permissions or remove it, then reopen the window.")}
            </p>
          )}
        </div>
      ) : null}
      <ul
        id={listId}
        className={cn(
          "mt-1 min-w-0",
          compact ? "flex flex-wrap items-center gap-1.5 px-1" : "flex flex-col gap-0.5",
        )}
      >
        {companions.map((companion) => (
          <CompanionRow
            key={`${companion.scope}:${companion.file}`}
            companion={companion}
            compact={compact}
            onStart={() => onStart(companion)}
            onEdit={() => onEdit(companion)}
          />
        ))}
      </ul>
      {!compact && list && companions.length === 0 && !list.migrationError ? (
        <p className="px-2 pb-0.5 text-micro text-faint">
          {t("Save a role prompt to reuse in chats.")}
        </p>
      ) : null}
      {!compact && list?.projectHidden ? (
        <p className="px-2 pt-1 text-micro text-faint">
          {t("Project companions in .brandy-agent/agents load after you trust this project.")}
        </p>
      ) : null}
      {!compact
        ? list?.renamed.map((rename) => (
            <p key={rename.to} className="px-2 pt-1 text-micro text-faint">
              {t("{from} was renamed {to} because another companion uses that name.", {
                from: rename.from,
                to: rename.to,
              })}
            </p>
          ))
        : null}
      {!compact && issues.length > 0 ? <IssueList issues={issues} /> : null}
    </section>
  );
}

function IssueList({ issues }: { issues: Issue[] }) {
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="sm"
            className="mt-1 h-auto w-full justify-start gap-1.5 px-2 py-1 text-left text-micro font-normal text-warning"
          />
        }
      >
        <TriangleAlert className="size-3.5 shrink-0" aria-hidden />
        {issues.length === 1
          ? t("1 companion file could not be loaded")
          : t("{count} companion files could not be loaded", { count: issues.length })}
      </PopoverTrigger>
      <PopoverContent side="right" align="start" className="w-80 p-0">
        <ul className="flex max-h-80 flex-col divide-y divide-border overflow-y-auto scroll-thin">
          {issues.map((issue) => (
            <li key={issue.path} className="flex flex-col gap-0.5 px-3 py-2">
              <span className="truncate text-label font-medium text-fg">
                {pathName(issue.path)}
              </span>
              <span className="text-micro text-subtle">{issueReason(issue)}</span>
              {issue.detail && issue.code !== "duplicate-name" ? (
                <span className="break-words text-micro text-faint">{issue.detail}</span>
              ) : null}
              <span className="break-all text-micro text-faint">{issue.path}</span>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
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
  const project = companion.scope === "project";
  const actionId = useId();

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
              // The name is the visible text (WCAG 2.5.3), so the parts are
              // separated by spaces; the action is the description.
              aria-describedby={actionId}
              onClick={onStart}
            >
              <span id={actionId} hidden>
                {t("New chat")}
              </span>
              {avatar}
              <span className="min-w-0">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate text-label font-medium text-fg">{companion.name}</span>{" "}
                  {project ? (
                    <span className="shrink-0 rounded-sm border border-border px-1 text-micro font-normal text-subtle">
                      {t("Project")}
                    </span>
                  ) : null}
                </span>{" "}
                <span className="block truncate text-micro font-normal text-subtle">
                  {companion.description || companion.prompt}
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
