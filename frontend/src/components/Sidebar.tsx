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
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { cn } from "../lib/cn";
import { relativeTime } from "../lib/format";
import { pathName, workspaceAt } from "../lib/paths";
import { pruneSelection } from "../lib/session-selection";
import { t } from "../lib/i18n";
import { sessionTitle, summaryTitle } from "../lib/session-title";
import type { Known, Summary } from "../mygo";
import type { ChatSession } from "../store/chat";
import type { Bootstrap, Workspace } from "../lib/types";
import { CompanionAvatar } from "./CompanionAvatar";
import { BrandMark } from "./BrandMark";
import { Button } from "./ui/button";
import { TextInput } from "./ui/field";
import { Checkbox } from "./ui/checkbox";
import { SectionLabel } from "./ui/section-label";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

type SidebarChat = {
  key: string;
  path?: string;
  title: string;
  meta: string;
  leading?: ReactNode;
  companion?: Known;
  active: boolean;
  liveKey?: string;
  summary?: Summary;
};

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
  openSessions: ChatSession[];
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

  const projects = useMemo(() => {
    const list = [...boot.recents];
    const known = new Set(list.map((project) => project.path));
    for (const session of openSessions) {
      if (!session.cwd || known.has(session.cwd)) continue;
      known.add(session.cwd);
      list.push(workspaceAt(session.cwd));
    }
    if (selected && !known.has(selected.path)) list.unshift(selected);
    return list;
  }, [boot.recents, openSessions, selected]);

  const nodes = useMemo(() => {
    const profiles = new Map(companionProfiles?.map((profile) => [profile.id, profile]));
    const profileOf = (id?: string) => (id ? profiles.get(id) : undefined);
    return projects.map((project) => {
      const summaries = projectSessions[project.path] ?? [];
      const indexedProfiles = new Map(
        summaries.map(({ path, companionId }) => [path, companionId]),
      );
      const live = openSessions.filter((session) => session.cwd === project.path);
      const livePaths = new Set(live.map((session) => session.path).filter(Boolean));
      const chats: SidebarChat[] = [
        ...live.map((session) => ({
          key: session.key,
          path: session.path,
          title: sessionTitle(session),
          companion: session.replacement
            ? undefined
            : profileOf(
                session.companionId ??
                  (session.status === "loading" && session.path && !session.appId
                    ? indexedProfiles.get(session.path)
                    : undefined),
              ),
          meta:
            session.dialogs.length > 0
              ? t("Needs input")
              : session.streaming
                ? t("Working")
                : session.status === "loading"
                  ? t("Starting pi…")
                  : session.status === "error" || session.status === "exited"
                    ? t("Stopped")
                    : t("Open"),
          leading: (
            <span
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                session.dialogs.length > 0
                  ? "bg-warning pulse-soft"
                  : session.status === "error" || session.status === "exited"
                    ? "bg-danger"
                    : session.streaming
                      ? "bg-brand pulse-soft"
                      : session.status === "loading"
                        ? "bg-warning pulse-soft"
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
            meta: relativeTime(summary.updatedAt),
            companion: profileOf(summary.companionId),
            active: false,
            summary,
          })),
      ];
      return { project, chats };
    });
  }, [activeKey, companionProfiles, openSessions, projectSessions, projects, boot.language]);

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
      openSessions
        .map((session) => session.cwd)
        .sort()
        .join("\n"),
    [openSessions],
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

  return (
    <aside className="drag flex w-[var(--sidebar-width)] shrink-0 flex-col border-r border-border bg-surface/60">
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
          <div className="rounded-lg px-2 py-2 text-label leading-4 text-faint">
            {t("No projects or chats match.")}
          </div>
        ) : (
          <ul className="flex flex-col gap-0.5">
            {visibleNodes.map(({ project, chats }) => {
              const active = selected?.path === project.path;
              const isOpen = term ? true : expanded.has(project.path);
              const FolderIcon = isOpen ? FolderOpen : Folder;
              const ArrowIcon = isOpen ? ChevronDown : ChevronRight;
              return (
                <li key={project.path}>
                  <div
                    className={cn(
                      "group/project flex min-w-0 items-center gap-2 rounded-md px-2 transition-colors hover:bg-surface-2",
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
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        onClick={() => toggleExpanded(project.path)}
                        aria-expanded={isOpen}
                        aria-label={isOpen ? t("Collapse project") : t("Expand project")}
                        className={cn(
                          "group/toggle size-4 border-0 hover:bg-transparent",
                          active ? "text-brand-ink" : "text-faint",
                        )}
                      >
                        <FolderIcon
                          size={15}
                          aria-hidden
                          className="group-hover/project:hidden group-focus-visible/toggle:hidden"
                        />
                        <ArrowIcon
                          size={14}
                          aria-hidden
                          className="hidden group-hover/project:block group-focus-visible/toggle:block"
                        />
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="md"
                      onClick={() => {
                        onSelect(project);
                        if (!isOpen) toggleExpanded(project.path);
                      }}
                      className="min-w-0 flex-1 justify-start gap-2 border-0 bg-transparent px-0 pr-2 text-left text-inherit hover:bg-transparent hover:text-inherit"
                    >
                      <span className="min-w-0 truncate text-body font-medium">
                        {pathName(project.path)}
                      </span>
                    </Button>
                  </div>
                  {isOpen ? (
                    <>
                      {chats.length === 0 ? (
                        <p className="px-2 py-1.5 text-micro leading-4 text-faint">
                          {t("No chats yet. Start one above.")}
                        </p>
                      ) : (
                        <ul className="flex flex-col gap-0.5 py-0.5">
                          {chats.map((chat) => (
                            <ChatRow
                              // A chat keeps its row (and focus) when opening turns
                              // its summary into a live session with a new key.
                              key={chat.path ?? chat.key}
                              id={chat.path}
                              title={chat.title}
                              meta={chat.meta}
                              leading={chat.leading}
                              companion={chat.companion}
                              active={chat.active}
                              selecting={selecting}
                              selected={Boolean(chat.path && selectedChats.has(chat.path))}
                              onOpen={() =>
                                chat.liveKey
                                  ? onSelectOpen(chat.liveKey)
                                  : chat.summary
                                    ? onOpenSummary(chat.summary)
                                    : undefined
                              }
                              onToggle={() => toggleSelected(chat.path)}
                              onDelete={() => chat.path && onDeleteSession(chat.path)}
                            />
                          ))}
                        </ul>
                      )}
                    </>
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
  id,
  title,
  meta,
  leading,
  companion,
  active,
  selecting,
  selected,
  onOpen,
  onToggle,
  onDelete,
}: {
  id?: string;
  title: string;
  meta: string;
  leading?: ReactNode;
  companion?: Known;
  active: boolean;
  selecting: boolean;
  selected: boolean;
  onOpen: () => void;
  onToggle: () => void;
  onDelete: () => void;
}) {
  const deletable = !selecting && Boolean(id);
  return (
    <li
      className={cn(
        "group/chat relative flex min-w-0 items-center gap-1 rounded-md transition-colors",
        active
          ? "bg-surface-3/80 text-fg"
          : selected
            ? "bg-brand-soft/30 text-fg"
            : "text-subtle hover:bg-surface-2 hover:text-fg",
      )}
    >
      {selecting && id ? (
        <Checkbox
          checked={selected}
          onCheckedChange={onToggle}
          className="absolute right-2 z-10"
          ariaLabel={t("Select {name}", { name: title })}
        />
      ) : null}
      <Button
        type="button"
        variant="ghost"
        onClick={selecting ? onToggle : onOpen}
        aria-current={active ? "true" : undefined}
        disabled={selecting && !id}
        className={cn(
          "min-w-0 flex-1 justify-start gap-2 border-0 px-2 text-left text-inherit hover:bg-transparent hover:text-inherit",
          selecting && id && "pr-8",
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
        <span className="min-w-0 flex-1 truncate text-body font-normal">{title}</span>
        {companion ? (
          <span className="sr-only">{t("Companion: {name}", { name: companion.name })}</span>
        ) : null}
        <span className="max-w-2/5 shrink-0 truncate text-micro font-normal text-faint">
          {meta}
        </span>
      </Button>
      {deletable ? (
        <Tooltip>
          <TooltipTrigger
            render={<Button variant="ghost" size="icon-sm" />}
            onClick={onDelete}
            className="absolute right-1 text-faint transition-opacity hover:bg-danger/10 hover:text-danger pointer-fine:pointer-events-none pointer-fine:opacity-0 pointer-fine:group-hover/chat:pointer-events-auto pointer-fine:group-hover/chat:opacity-100 pointer-fine:group-focus-within/chat:pointer-events-auto pointer-fine:group-focus-within/chat:opacity-100"
            aria-label={t("Delete {name}", { name: title })}
          >
            <Trash2 size={11} />
          </TooltipTrigger>
          <TooltipContent>{t("Delete chat")}</TooltipContent>
        </Tooltip>
      ) : null}
    </li>
  );
}
