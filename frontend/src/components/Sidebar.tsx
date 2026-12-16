import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  ListChecks,
  MessageSquare,
  Plus,
  Search,
  Settings2,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useId, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";

import { cn } from "../lib/cn";
import { relativeTime } from "../lib/format";
import { pathName, workspaceAt } from "../lib/paths";
import { SIDEBAR_ID } from "../lib/panel-widths";
import { pruneSelection } from "../lib/session-selection";
import { t } from "../lib/i18n";
import { oneLineTitle, sessionTitle, summaryTitle } from "../lib/session-title";
import { useRovingTree, type TreeNode } from "../lib/use-roving-tree";
import type { Known, Summary } from "../mygo";
import type { SessionShell } from "../store/session-shell";
import type { Bootstrap, Workspace } from "../lib/types";
import { CompanionAvatar } from "./CompanionAvatar";
import { BrandMark } from "./BrandMark";
import { Button } from "./ui/button";
import { TextInput } from "./ui/field";
import { Checkbox } from "./ui/checkbox";
import { SectionLabel } from "./ui/section-label";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

const projectId = (path: string) => `project:${path}`;
// The row key: opening a summary keeps the chat's path, so the item and its
// focus survive the change to a live session.
const chatId = (chat: SidebarChat) => `chat:${chat.path ?? chat.key}`;

function treeItemId(target: EventTarget): string | undefined {
  return (target as Element).closest<HTMLElement>("[data-tree-id]")?.dataset.treeId;
}

type SidebarChat = {
  key: string;
  path?: string;
  title: string;
  leading?: ReactNode;
  companion?: Known;
  active: boolean;
} & (
  | { meta: string; liveKey: string; summary?: never }
  | { summary: Summary; meta?: never; liveKey?: never }
);

function sidebarSession(session: SessionShell) {
  return {
    key: session.key,
    cwd: session.cwd,
    path: session.path,
    name: session.name,
    firstMessage: session.firstMessage,
    companionId: session.companionId,
    replacing: Boolean(session.replacement),
    hasApp: Boolean(session.appId),
    needsInput: session.dialogs.length > 0,
    streaming: session.streaming,
    status: session.status,
  };
}

type SidebarSession = ReturnType<typeof sidebarSession>;

function sameSidebarSession(row: SidebarSession, session: SessionShell) {
  return (
    row.key === session.key &&
    row.cwd === session.cwd &&
    row.path === session.path &&
    row.name === session.name &&
    row.firstMessage === session.firstMessage &&
    row.companionId === session.companionId &&
    row.replacing === Boolean(session.replacement) &&
    row.hasApp === Boolean(session.appId) &&
    row.needsInput === session.dialogs.length > 0 &&
    row.streaming === session.streaming &&
    row.status === session.status
  );
}

function useSidebarSessions(sessions: SessionShell[]) {
  const [rows, setRows] = useState(() => sessions.map(sidebarSession));
  // React retries this render before its children render. Keep only row inputs,
  // so a stream neither invalidates the nodes memo nor retains an old transcript.
  if (
    rows.length !== sessions.length ||
    !sessions.every((session, index) => sameSidebarSession(rows[index]!, session))
  ) {
    setRows(sessions.map(sidebarSession));
  }
  return rows;
}

export function Sidebar({
  boot,
  selected,
  onSelect,
  onNewChat,
  onOpenProject,
  onSettings,
  companions,
  companionProfiles,
  projectSessions,
  openSessions,
  activeKey,
  onOpenSummary,
  onSelectOpen,
  onDeleteSession,
  onDeleteSessions,
}: {
  boot: Bootstrap;
  selected: Workspace | null;
  onSelect: (workspace: Workspace) => void;
  onNewChat: () => void;
  onOpenProject: () => void;
  onSettings: () => void;
  companions: ReactNode;
  companionProfiles: Known[] | null;
  projectSessions: Record<string, Summary[]>;
  openSessions: SessionShell[];
  activeKey: string | null;
  onOpenSummary: (summary: Summary) => void;
  onSelectOpen: (key: string) => void;
  onDeleteSession: (path: string) => void;
  onDeleteSessions: (paths: string[]) => void;
}) {
  const [selecting, setSelecting] = useState(false);
  const [selectedChats, setSelectedChats] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const term = query.trim().toLowerCase();
  const sidebarSessions = useSidebarSessions(openSessions);

  const projects = useMemo(() => {
    const list = [...boot.recents];
    const known = new Set(list.map((project) => project.path));
    for (const session of sidebarSessions) {
      if (!session.cwd || known.has(session.cwd)) continue;
      known.add(session.cwd);
      list.push(workspaceAt(session.cwd));
    }
    if (selected && !known.has(selected.path)) list.unshift(selected);
    return list;
  }, [boot.recents, sidebarSessions, selected]);

  const nodes = useMemo(() => {
    const profiles = new Map(companionProfiles?.map((profile) => [profile.id, profile]));
    const profileOf = (id?: string) => (id ? profiles.get(id) : undefined);
    return projects.map((project) => {
      const summaries = projectSessions[project.path] ?? [];
      const indexedProfiles = new Map(
        summaries.map(({ path, companionId }) => [path, companionId]),
      );
      const live = sidebarSessions.filter((session) => session.cwd === project.path);
      const livePaths = new Set(live.map((session) => session.path).filter(Boolean));
      const chats: SidebarChat[] = [
        ...live.map((session) => ({
          key: session.key,
          path: session.path,
          title: oneLineTitle(sessionTitle(session)),
          companion: session.replacing
            ? undefined
            : profileOf(
                session.companionId ??
                  ((session.status === "loading" || session.status === "dormant") &&
                  session.path &&
                  !session.hasApp
                    ? indexedProfiles.get(session.path)
                    : undefined),
              ),
          meta: session.needsInput
            ? t("Needs input")
            : session.streaming
              ? t("Working")
              : session.status === "loading"
                ? t("Starting pi…")
                : session.status === "error" || session.status === "exited"
                  ? t("Stopped")
                  : session.status === "dormant"
                    ? t("Not started")
                    : t("Open"),
          leading: (
            <span
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                session.needsInput
                  ? "bg-warning pulse-soft"
                  : session.status === "error" || session.status === "exited"
                    ? "bg-danger"
                    : session.streaming
                      ? "bg-brand pulse-soft"
                      : session.status === "loading"
                        ? "bg-warning pulse-soft"
                        : session.status === "dormant"
                          ? "bg-faint/60"
                          : "bg-success/70",
              )}
            />
          ),
          active: activeKey === session.key,
          liveKey: session.key,
        })),
        ...summaries
          .filter((summary) => !livePaths.has(summary.path))
          .map((summary) => ({
            key: summary.path,
            path: summary.path,
            title: summaryTitle(summary),
            companion: profileOf(summary.companionId),
            active: false,
            summary,
          })),
      ];
      return { project, chats };
    });
  }, [activeKey, companionProfiles, sidebarSessions, projectSessions, projects, boot.language]);

  const visibleNodes = useMemo(() => {
    if (!term) return nodes;
    return nodes.flatMap((node) => {
      const projectMatch = `${pathName(node.project.path)} ${node.project.path}`
        .toLowerCase()
        .includes(term);
      const chats = projectMatch
        ? node.chats
        : node.chats.filter((chat) => chat.title.toLowerCase().includes(term));
      return projectMatch || chats.length > 0 ? [{ ...node, chats }] : [];
    });
  }, [nodes, term]);

  const allPaths = useMemo(
    () => nodes.flatMap((node) => node.chats.map((chat) => chat.path)).filter(Boolean),
    [nodes],
  );
  const hasChats = allPaths.length > 0;
  const openCwds = useMemo(
    () =>
      sidebarSessions
        .map((session) => session.cwd)
        .sort()
        .join("\n"),
    [sidebarSessions],
  );

  useEffect(() => {
    setSelecting(false);
    setSelectedChats(new Set());
  }, [selected?.path]);
  useEffect(() => {
    setSelectedChats((current) => pruneSelection(current, allPaths));
  }, [allPaths]);
  useEffect(() => {
    setExpanded((current) => {
      const next = new Set(current);
      if (selected?.path) next.add(selected.path);
      for (const cwd of openCwds.split("\n")) if (cwd) next.add(cwd);
      return next;
    });
  }, [selected?.path, openCwds]);

  const toggleSelected = (path?: string) => {
    if (!path) return;
    setSelectedChats((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };
  const toggleExpanded = (path: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };
  const pi = boot.pi;

  // The tree in display order, with the action of each item.
  const tree = (() => {
    const items: TreeNode[] = [];
    const actions = new Map<string, { activate: () => void; remove?: () => void }>();
    let current: string | undefined;
    for (const { project, chats } of visibleNodes) {
      const id = projectId(project.path);
      const isOpen = term ? true : expanded.has(project.path);
      items.push({ id, expandable: true, expanded: isOpen });
      actions.set(id, {
        activate: () => {
          onSelect(project);
          if (!isOpen) toggleExpanded(project.path);
        },
      });
      if (selected?.path === project.path) current ??= id;
      if (!isOpen) continue;
      for (const chat of chats) {
        const key = chatId(chat);
        items.push({ id: key, parent: id, expandable: false, expanded: false });
        if (chat.active) current = key;
        const path = chat.path;
        actions.set(key, {
          activate: selecting
            ? () => toggleSelected(path)
            : chat.liveKey
              ? () => onSelectOpen(chat.liveKey!)
              : chat.summary
                ? () => onOpenSummary(chat.summary!)
                : () => {},
          remove: !selecting && path ? () => onDeleteSession(path) : undefined,
        });
      }
    }
    return { items, actions, current };
  })();

  const roving = useRovingTree({
    nodes: tree.items,
    fallback: tree.current,
    onExpand: (id, open) => {
      const path = id.slice("project:".length);
      if (term || expanded.has(path) === open) return;
      toggleExpanded(path);
    },
  });
  const treeId = useId();
  const activate = (id: string) => tree.actions.get(id)?.activate();

  const onTreeKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    // Only keys on an item itself; the controls inside items are not focusable.
    const id = (event.target as HTMLElement).dataset.treeId;
    if (!id) return;
    const plain = !(event.altKey || event.ctrlKey || event.metaKey || event.shiftKey);
    if (plain && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      activate(id);
    } else if (plain && (event.key === "Delete" || event.key === "Backspace")) {
      const remove = tree.actions.get(id)?.remove;
      if (!remove) return;
      event.preventDefault();
      remove();
    } else {
      roving.onKeyDown(event, id);
    }
  };

  return (
    <aside
      id={SIDEBAR_ID}
      aria-label={t("Sidebar")}
      className="drag flex w-[var(--sidebar-width)] shrink-0 flex-col border-r border-border bg-surface/60"
    >
      <div className="sidebar-head select-none px-3 pb-2">
        <div className="flex items-center gap-2.5 px-1">
          <BrandMark size={26} />
          <div className="min-w-0">
            <img
              src="/brand-wordmark-light.png"
              alt="brandy"
              width={53}
              height={18}
              className="dark:hidden"
            />
            <img
              src="/brand-wordmark-dark.png"
              alt="brandy"
              width={53}
              height={18}
              className="hidden dark:block"
            />
          </div>
        </div>
      </div>

      <div className="no-drag px-3">
        <Button
          variant="outline"
          type="button"
          onClick={onNewChat}
          className="h-9 w-full rounded-lg"
        >
          <Plus size={15} strokeWidth={2.2} />
          {t("New chat")}
        </Button>
      </div>

      {/* pt-1 keeps the first row's focus ring inside the scroll area. */}
      <div className="no-drag mt-3 min-h-0 flex-1 overflow-y-auto scroll-thin px-2 pt-1 pb-3">
        {companions}
        <div className="relative mx-2 mb-2">
          <Search
            size={13}
            className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-faint"
          />
          <TextInput
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              // Down from the search field enters the tree at its first item.
              const first = tree.items[0];
              if (event.key !== "ArrowDown" || !first || event.nativeEvent.isComposing) return;
              event.preventDefault();
              roving.focusItem(first.id);
            }}
            placeholder={t("Search projects and chats…")}
            aria-label={t("Search projects and chats…")}
            className="pl-7 pr-7 text-label"
          />
          {query ? (
            <Button
              variant="ghost"
              size="icon-xs"
              type="button"
              onClick={() => setQuery("")}
              aria-label={t("Clear search")}
              className="absolute right-1 top-1/2 -translate-y-1/2"
            >
              <X size={11} />
            </Button>
          ) : null}
        </div>

        <div className="flex items-center justify-between px-2 pb-1.5">
          <SectionLabel>{t("Projects")}</SectionLabel>
          <div className="flex items-center gap-0.5">
            {selecting ? (
              <>
                <Tooltip>
                  <TooltipTrigger
                    onClick={() => {
                      setSelecting(false);
                      setSelectedChats(new Set());
                    }}
                    className="flex size-6 items-center justify-center rounded-md text-faint hover:bg-surface-2 hover:text-subtle"
                    aria-label={t("Cancel selection")}
                  >
                    <X size={12} />
                  </TooltipTrigger>
                  <TooltipContent>{t("Cancel selection")}</TooltipContent>
                </Tooltip>
                <button
                  type="button"
                  disabled={selectedChats.size === 0}
                  onClick={() => onDeleteSessions([...selectedChats])}
                  aria-label={t("Delete selected chats")}
                  className="flex h-6 items-center gap-1 rounded-md px-1.5 text-micro text-danger hover:bg-danger/10 disabled:opacity-40"
                >
                  <Trash2 size={11} />
                  {t("Delete")}
                  {selectedChats.size > 0 ? ` ${selectedChats.size}` : ""}
                </button>
              </>
            ) : (
              <>
                <Tooltip>
                  <TooltipTrigger
                    onClick={onOpenProject}
                    className="rounded p-1 text-faint transition-colors hover:bg-surface-2 hover:text-subtle"
                    aria-label={t("Open a project folder")}
                  >
                    <Plus size={13} />
                  </TooltipTrigger>
                  <TooltipContent>{t("Open a project folder")}</TooltipContent>
                </Tooltip>
                {hasChats ? (
                  <Tooltip>
                    <TooltipTrigger
                      onClick={() => {
                        setSelectedChats(new Set());
                        setSelecting(true);
                      }}
                      className="flex size-6 items-center justify-center rounded-md text-faint hover:bg-surface-2 hover:text-subtle"
                      aria-label={t("Select chats")}
                    >
                      <ListChecks size={12} />
                    </TooltipTrigger>
                    <TooltipContent>{t("Select chats")}</TooltipContent>
                  </Tooltip>
                ) : null}
              </>
            )}
          </div>
        </div>

        {projects.length === 0 ? (
          <button
            type="button"
            onClick={onOpenProject}
            className="mx-1 mt-1 flex w-[calc(100%-8px)] items-center gap-2 rounded-lg border border-dashed border-border px-3 py-2.5 text-left text-label text-subtle transition-colors hover:border-border-strong hover:text-fg"
          >
            <Folder size={14} />
            {t("Open a project folder")}
          </button>
        ) : visibleNodes.length === 0 ? (
          <div role="status" className="rounded-lg px-2 py-2 text-label leading-4 text-faint">
            {t("No projects or chats match.")}
          </div>
        ) : (
          <ul
            role="tree"
            aria-label={t("Projects and chats")}
            aria-multiselectable={selecting || undefined}
            onKeyDown={onTreeKeyDown}
            onFocus={(event) => {
              const id = treeItemId(event.target);
              if (id) roving.remember(id);
            }}
            className="flex flex-col gap-0.5"
          >
            {visibleNodes.map(({ project, chats }) => {
              const active = selected?.path === project.path;
              const isOpen = term ? true : expanded.has(project.path);
              const FolderIcon = isOpen ? FolderOpen : Folder;
              const ArrowIcon = isOpen ? ChevronDown : ChevronRight;
              const id = projectId(project.path);
              const titleId = `${treeId}-${id}`;
              const groupId = `${titleId}-chats`;
              return (
                // The item is the row and owns its chats, so its visible text is
                // the project name alone, as is its name (WCAG 2.5.3). The wrapper
                // is "presentation", not "none": WebKit rejects the tree otherwise.
                <li key={project.path} role="presentation">
                  <div
                    ref={roving.itemRef(id)}
                    role="treeitem"
                    aria-level={1}
                    aria-expanded={isOpen}
                    aria-labelledby={titleId}
                    aria-owns={isOpen ? groupId : undefined}
                    tabIndex={roving.tabStop === id ? 0 : -1}
                    data-tree-id={id}
                    data-tree-row
                    onClick={() => activate(id)}
                    className={cn(
                      "group/project flex h-8 min-w-0 cursor-default items-center gap-2 rounded-md px-2 transition-colors hover:bg-surface-2",
                      active ? "text-fg" : "text-subtle",
                    )}
                  >
                    {term ? (
                      <span
                        className="flex size-4 shrink-0 items-center justify-center text-faint"
                        aria-hidden
                      >
                        <FolderIcon size={15} className="group-hover/project:hidden" />
                        <ArrowIcon size={14} className="hidden group-hover/project:block" />
                      </span>
                    ) : (
                      // The tree item carries the expanded state and the arrow keys
                      // expand it; the chevron is for the pointer only.
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        tabIndex={-1}
                        aria-hidden
                        onClick={(event) => {
                          event.stopPropagation();
                          toggleExpanded(project.path);
                        }}
                        className={cn(
                          "group/toggle size-4 border-0 hover:bg-transparent",
                          active ? "text-brand-ink" : "text-faint",
                        )}
                      >
                        <FolderIcon
                          size={15}
                          className="group-hover/project:hidden group-focus-visible/project:hidden"
                        />
                        <ArrowIcon
                          size={14}
                          className="hidden group-hover/project:block group-focus-visible/project:block"
                        />
                      </Button>
                    )}
                    <span id={titleId} className="min-w-0 truncate text-body font-medium">
                      {pathName(project.path)}
                    </span>
                  </div>
                  {isOpen ? (
                    chats.length === 0 ? (
                      <div id={groupId} className="px-2 py-1.5 text-micro leading-4 text-faint">
                        {t("No chats yet. Start one above.")}
                      </div>
                    ) : (
                      <ul id={groupId} role="group" className="flex flex-col gap-0.5 py-0.5">
                        {chats.map((chat) => {
                          const chatKey = chatId(chat);
                          // Saved ages depend on the clock, not the cached row inputs.
                          const meta = chat.summary
                            ? relativeTime(chat.summary.updatedAt)
                            : chat.meta;
                          return (
                            <ChatRow
                              // A chat keeps its row (and focus) when opening turns
                              // its summary into a live session with a new key.
                              key={chat.path ?? chat.key}
                              treeId={chatKey}
                              titleId={`${treeId}-${chatKey}`}
                              itemRef={roving.itemRef(chatKey)}
                              tabStop={roving.tabStop === chatKey}
                              id={chat.path}
                              title={chat.title}
                              meta={meta}
                              leading={chat.leading}
                              companion={chat.companion}
                              active={chat.active}
                              selecting={selecting}
                              selected={Boolean(chat.path && selectedChats.has(chat.path))}
                              onActivate={() => activate(chatKey)}
                              onDelete={() => chat.path && onDeleteSession(chat.path)}
                            />
                          );
                        })}
                      </ul>
                    )
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="no-drag border-t border-border/70 px-2 py-2">
        <button
          type="button"
          onClick={onSettings}
          className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-label text-subtle transition-colors hover:bg-surface-2 hover:text-fg"
        >
          <Settings2 size={14} />
          {t("Settings")}
        </button>
        <div className="mt-1 flex items-center gap-2 px-2 py-1.5 text-micro text-faint">
          <span
            className={cn(
              "size-1.5 rounded-full",
              pi.compatible ? "bg-success" : pi.checking ? "bg-warning pulse-soft" : "bg-danger",
            )}
          />
          <span className="truncate">
            {pi.checking
              ? t("Finding pi…")
              : pi.compatible
                ? `pi ${pi.version}`
                : pi.found
                  ? t("pi version unsupported")
                  : t("pi not found")}
          </span>
        </div>
      </div>
    </aside>
  );
}

function ChatRow({
  treeId,
  titleId,
  itemRef,
  tabStop,
  id,
  title,
  meta,
  leading,
  companion,
  active,
  selecting,
  selected,
  onActivate,
  onDelete,
}: {
  treeId: string;
  titleId: string;
  itemRef: (el: HTMLElement | null) => void;
  tabStop: boolean;
  id?: string;
  title: string;
  meta: string;
  leading?: ReactNode;
  companion?: Known;
  active: boolean;
  selecting: boolean;
  selected: boolean;
  onActivate: () => void;
  onDelete: () => void;
}) {
  const deletable = !selecting && Boolean(id);
  const checkable = selecting && Boolean(id);
  return (
    <li
      ref={itemRef}
      role="treeitem"
      aria-level={2}
      // The visible title and meta, in display order (WCAG 2.5.3).
      aria-labelledby={`${titleId} ${titleId}-meta`}
      aria-describedby={companion ? `${titleId}-companion` : undefined}
      aria-current={active ? "true" : undefined}
      aria-checked={checkable ? selected : undefined}
      aria-disabled={selecting && !id ? true : undefined}
      aria-keyshortcuts={deletable ? "Delete Backspace" : undefined}
      tabIndex={tabStop ? 0 : -1}
      data-tree-id={treeId}
      className="group/chat"
    >
      <div
        data-tree-row
        onClick={onActivate}
        className={cn(
          "relative flex h-8 min-w-0 cursor-default items-center gap-2 rounded-md px-2 text-left transition-colors",
          active
            ? "bg-surface-3/80 text-fg"
            : selected
              ? "bg-brand-soft/30 text-fg"
              : "text-subtle hover:bg-surface-2 hover:text-fg",
          selecting && !id && "opacity-50",
          checkable && "pr-8",
          deletable &&
            "pr-8 pointer-fine:pr-2 pointer-fine:group-hover/chat:pr-8 pointer-fine:group-focus-within/chat:pr-8",
        )}
      >
        <span className="flex size-4 shrink-0 items-center justify-center">
          {companion ? (
            <CompanionAvatar
              name={companion.name}
              avatar={companion.avatar}
              className="size-4 text-micro"
            />
          ) : (
            (leading ?? <MessageSquare size={12} aria-hidden className="text-faint" />)
          )}
        </span>
        <span id={titleId} className="min-w-0 flex-1 truncate text-body font-normal">
          {title}
        </span>{" "}
        {companion ? (
          <span id={`${titleId}-companion`} className="sr-only">
            {t("Companion: {name}", { name: companion.name })}
          </span>
        ) : null}
        <span
          id={`${titleId}-meta`}
          aria-hidden
          className="max-w-2/5 shrink-0 truncate text-micro font-normal text-faint"
        >
          {meta}
        </span>
        {checkable ? (
          // The tree item carries the checked state; a click on the box reaches the row.
          <span aria-hidden className="pointer-events-none absolute right-2 z-10 flex">
            <Checkbox
              checked={selected}
              onCheckedChange={() => {}}
              tabIndex={-1}
              ariaLabel={t("Select {name}", { name: title })}
            />
          </span>
        ) : null}
        {deletable ? (
          // Delete or Backspace on the focused item deletes it from the keyboard.
          <Tooltip>
            <TooltipTrigger
              render={<Button variant="ghost" size="icon-sm" tabIndex={-1} aria-hidden />}
              onClick={(event) => {
                event.stopPropagation();
                onDelete();
              }}
              className="absolute right-1 text-faint transition-opacity hover:bg-danger/10 hover:text-danger pointer-fine:pointer-events-none pointer-fine:opacity-0 pointer-fine:group-hover/chat:pointer-events-auto pointer-fine:group-hover/chat:opacity-100 pointer-fine:group-focus-within/chat:pointer-events-auto pointer-fine:group-focus-within/chat:opacity-100"
              aria-label={t("Delete {name}", { name: title })}
            >
              <Trash2 size={11} />
            </TooltipTrigger>
            <TooltipContent>{t("Delete chat")}</TooltipContent>
          </Tooltip>
        ) : null}
      </div>
    </li>
  );
}
