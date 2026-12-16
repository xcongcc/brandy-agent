import {
  Circle,
  CircleAlert,
  CircleCheck,
  FileText,
  GitBranch,
  ListTodo,
  Loader2,
  PanelRightClose,
  RefreshCw,
  ScanSearch,
  Search,
  ShieldCheck,
  Undo2,
  Users,
} from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { api } from "../lib/api";
import { cn } from "../lib/cn";
import { canStage, stageState } from "../lib/git-changes";
import { t } from "../lib/i18n";
import { pathName } from "../lib/paths";
import { RIGHT_PANEL_ID } from "../lib/panel-widths";
import { REVIEW_STATUS, type ReviewTarget } from "../lib/review";
import { extractSubagents, type SubagentRun } from "../lib/subagents";
import { extractTodos, type TodoItem } from "../lib/todos";
import { toast } from "../lib/toast";
import type { File as GitFile, Hit, Info as TrustInfo, Status } from "../mygo";
import { useLiveTools, type SessionShell } from "../store/session-shell";
import type { Workspace } from "../lib/types";
import { CommitBox } from "./CommitBox";
import { ConfirmDialog } from "./ConfirmDialog";
import { DiffDialog } from "./DiffDialog";
import { DialogBoundary } from "./ErrorBoundary";
import { EarlierNotice } from "./EarlierNotice";
import { FilePreviewDialog } from "./FilePreviewDialog";
import { ReviewDialog } from "./ReviewDialog";
import { crashCheck } from "../lib/crash-switch";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { TextInput } from "./ui/field";
import { Tabs, TabsList, TabsPanel, TabsTab } from "./ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

type Tab = "changes" | "files" | "plan" | "agents";

/** Files listed without a query; one more is requested to detect a longer list. */
const LIST_LIMIT = 300;
/** Search results per query; `Files.Search` treats a larger limit as 12. */
const SEARCH_LIMIT = 50;
const SEARCH_DELAY_MS = 100;

type SearchResult = { query: string; hits: Hit[]; error: string | null };

/** The project's trust as last read; error is set when it could not be read. */
type TrustState = { info: TrustInfo | null; error: string | null };

/**
 * The panel is remounted for each project so rows, dialogs, and pending
 * confirmations from the previous project cannot act on the next one. Only
 * the selected tab carries over.
 */
export function RightPanel({
  workspace,
  session,
  onClose,
  trustRevision = 0,
  onRequestTrust,
  onLoadEarlier,
}: {
  workspace: Workspace | null;
  session?: SessionShell | null;
  onClose: () => void;
  /** Changes whenever a trust decision is saved, so the panel reads it again. */
  trustRevision?: number;
  /** Opens the trust dialog for the panel's project. */
  onRequestTrust?: () => void;
  /** Loads the session's earlier history page. */
  onLoadEarlier?: () => void;
}) {
  crashCheck("right-panel");
  const [tab, setTab] = useState<Tab>("changes");
  return (
    <ProjectPanel
      key={workspace?.path ?? ""}
      workspace={workspace}
      session={session}
      onClose={onClose}
      tab={tab}
      onTab={setTab}
      trustRevision={trustRevision}
      onRequestTrust={onRequestTrust}
      onLoadEarlier={onLoadEarlier}
    />
  );
}

function ProjectPanel({
  workspace,
  session,
  onClose,
  tab,
  onTab: setTab,
  trustRevision,
  onRequestTrust,
  onLoadEarlier,
}: {
  workspace: Workspace | null;
  session?: SessionShell | null;
  onClose: () => void;
  tab: Tab;
  onTab: (tab: Tab) => void;
  trustRevision: number;
  onRequestTrust?: () => void;
  onLoadEarlier?: () => void;
}) {
  const path = workspace?.path ?? null;
  const [trust, setTrust] = useState<TrustState | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [files, setFiles] = useState<Hit[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState<SearchResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [diffPath, setDiffPath] = useState<string | null>(null);
  const [filePath, setFilePath] = useState<string | null>(null);
  const [revertPath, setRevertPath] = useState<string | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const staging = useRef(false);

  // A review runs in the chat shown beside the panel; Go reads that chat's
  // own project (ADR-044).
  const sessionId = session?.appId;
  const reviewing = Boolean(session?.statuses[REVIEW_STATUS]);
  const reviewBusy = !sessionId
    ? t("Open a chat in this project to review its changes.")
    : session?.streaming
      ? t("Wait for the current run to finish before starting a review.")
      : reviewing
        ? t("A review is already running in this chat.")
        : null;
  const startReview = async (target: ReviewTarget, base: string) => {
    if (!sessionId) return;
    const started = await api.startReview({ sessionId, target, ...(base ? { base } : {}) });
    if (started.truncated) {
      toast.warning(
        t(
          "The diff was too large and was cut short; pi was told the review covers part of the change.",
        ),
      );
    }
    if (started.skippedCount > 0) {
      toast.warning(
        started.skippedCount === 1
          ? t("1 untracked file is not shown: it is binary, not a regular file, or unreadable.")
          : t(
              "{count} untracked files are not shown: they are binary, not regular files, or unreadable.",
              { count: started.skippedCount },
            ),
      );
    }
  };
  const cancelReview = async () => {
    if (!sessionId) return;
    try {
      await api.cancelReview(sessionId);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  // The row checkbox stages every change of a file, or unstages a fully
  // staged one; a partly staged file is staged in full. It stays enabled
  // while a change runs, so it keeps focus; a click meanwhile is ignored.
  const toggleStage = async (file: GitFile) => {
    if (!path || staging.current) return;
    staging.current = true;
    try {
      if (stageState(file) === "staged") await api.gitUnstageFile(path, file.path);
      else await api.gitStageFile(path, file.path);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      staging.current = false;
      setRefresh((v) => v + 1);
    }
  };

  // The project's trust is read again after every saved decision and on
  // Refresh. The effects below wait for it and run again when it changes.
  useEffect(() => {
    if (path === null) return;
    let alive = true;
    api.workspaceTrust(path).then(
      (info) => {
        if (alive) setTrust({ info, error: null });
      },
      (e) => {
        if (alive) setTrust({ info: null, error: e instanceof Error ? e.message : String(e) });
      },
    );
    return () => {
      alive = false;
    };
  }, [path, trustRevision, refresh]);

  // Git runs only when canRunGit; without it the file list and search use the
  // backend's directory walk, and Changes shows the trust state.
  const canRunGit = Boolean(trust?.info?.gitAllowed && trust.info.gitRoot);

  useEffect(() => {
    if (path === null || trust === null) return;
    let alive = true;
    setLoading(true);
    setError(null);
    void Promise.all([
      canRunGit
        ? api.gitStatus(path).catch((e) => {
            if (alive) setError(e instanceof Error ? e.message : String(e));
            return null;
          })
        : null,
      api.listFiles(path, LIST_LIMIT + 1).catch(() => []),
    ])
      .then(([st, list]) => {
        if (!alive) return;
        if (st || !canRunGit) setStatus(st);
        setFiles(list.slice(0, LIST_LIMIT));
        setTruncated(list.length > LIST_LIMIT);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [canRunGit, trust, path, session?.key, session?.entries.length, session?.streaming]);

  // A query searches the whole project file list, not only the listed files.
  const searchQuery = query.trim();
  useEffect(() => {
    if (path === null || trust === null || searchQuery === "") return;
    let alive = true;
    const timer = setTimeout(() => {
      api.searchFiles(path, searchQuery, SEARCH_LIMIT).then(
        (hits) => {
          if (alive) setSearch({ query: searchQuery, hits, error: null });
        },
        (e) => {
          if (alive) {
            setSearch({
              query: searchQuery,
              hits: [],
              error: e instanceof Error ? e.message : String(e),
            });
          }
        },
      );
    }, SEARCH_DELAY_MS);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [
    canRunGit,
    trust,
    path,
    searchQuery,
    session?.key,
    session?.entries.length,
    session?.streaming,
  ]);
  const searchResult = searchQuery !== "" && search?.query === searchQuery ? search : null;
  // The snapshot is the latest todo set before the loaded history (ADR-031).
  const todos = useMemo(() => {
    const entries = session?.entries ?? [];
    const snapshot = session?.todoSnapshot;
    return extractTodos(snapshot ? [snapshot, ...entries] : entries);
  }, [session?.entries, session?.todoSnapshot]);
  // Only the streaming message's tool calls: a text delta renders nothing here.
  const liveTools = useLiveTools(session?.key);
  const subagents = useMemo(
    () => extractSubagents(session?.entries ?? [], liveTools),
    [session?.entries, liveTools],
  );

  const changed = status?.files.length ?? 0;
  const stagedCount = status?.files.filter((file) => file.staged).length ?? 0;
  const canCommit = Boolean(
    workspace && canRunGit && status?.isRepo && !status.needsTrust && !error,
  );
  const doneTodos = todos.filter((todo) => todo.done).length;

  return (
    <Tabs
      value={tab}
      onValueChange={(next) => setTab(next as Tab)}
      render={<aside id={RIGHT_PANEL_ID} aria-label={t("Changes panel")} />}
      className="flex w-[var(--right-width)] shrink-0 flex-col border-l border-border bg-surface/50"
    >
      <div className="flex h-[52px] min-w-0 shrink-0 items-center gap-1 border-b border-border/70 px-2">
        <HeaderTabs
          active={tab}
          tabs={[
            {
              id: "changes",
              icon: <GitBranch size={12} />,
              label: t("Changes"),
              badge: changed > 0 ? changed : null,
            },
            { id: "files", icon: <FileText size={12} />, label: t("Files"), badge: null },
            {
              id: "plan",
              icon: <ListTodo size={12} />,
              label: t("Plan"),
              badge: todos.length > 0 ? `${doneTodos}/${todos.length}` : null,
            },
            {
              id: "agents",
              icon: <Users size={12} />,
              label: t("Agents"),
              badge: subagents.length > 0 ? subagents.length : null,
            },
          ]}
        />
        <Tooltip>
          <TooltipTrigger
            render={<button type="button" disabled={loading} />}
            onClick={() => setRefresh((v) => v + 1)}
            className="flex size-7 shrink-0 items-center justify-center rounded-md text-subtle transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-50"
            aria-label={t("Refresh panel")}
          >
            <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
          </TooltipTrigger>
          <TooltipContent>{t("Refresh panel")}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger
            onClick={onClose}
            className="flex size-7 shrink-0 items-center justify-center rounded-md text-subtle transition-colors hover:bg-surface-2 hover:text-fg"
            aria-label={t("Close panel")}
          >
            <PanelRightClose size={14} />
          </TooltipTrigger>
          <TooltipContent>{t("Close panel")}</TooltipContent>
        </Tooltip>
      </div>

      {workspace ? (
        <div className="flex items-center gap-2 border-b border-border/60 px-3 py-2 text-label text-subtle">
          <GitBranch size={11} className="text-faint" />
          <span className="truncate font-mono">{status?.branch || "—"}</span>
          {status?.ahead ? <span className="text-success">↑{status.ahead}</span> : null}
          {status?.behind ? <span className="text-warning">↓{status.behind}</span> : null}
          <span className="ml-auto truncate text-micro text-faint">
            {tab === "changes"
              ? t("{count} changed", { count: changed })
              : tab === "files"
                ? filesSummary(searchQuery, searchResult, files.length, truncated, loading)
                : tab === "plan"
                  ? t("{done}/{total} steps", { done: doneTodos, total: todos.length })
                  : t("{count} subagents", { count: subagents.length })}
          </span>
        </div>
      ) : null}

      <TabsPanel
        value={tab}
        className="flex min-h-0 flex-1 flex-col focus-visible:-outline-offset-2"
      >
        {tab === "files" ? (
          <div className="flex items-center gap-2 border-b border-border/60 px-3">
            <Search size={12} className="text-faint" />
            <TextInput
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("Filter files…")}
              aria-label={t("Filter files…")}
              className="h-8 min-w-0 flex-1 rounded-sm border-0 bg-transparent px-1.5 focus-visible:-outline-offset-2 text-label"
            />
          </div>
        ) : null}

        <div className="min-h-0 flex-1 overflow-y-auto scroll-thin p-1.5">
          {!workspace ? (
            <Empty
              icon={<GitBranch size={15} />}
              title={t("No project")}
              detail={t("Open a project to see changes.")}
            />
          ) : tab === "changes" ? (
            tabChanges(
              status,
              error,
              loading,
              trust,
              canRunGit,
              onRequestTrust,
              setDiffPath,
              setRevertPath,
              toggleStage,
            )
          ) : tab === "files" ? (
            tabFiles(searchQuery, searchResult, files, truncated, loading, setFilePath)
          ) : tab === "plan" ? (
            <TodoList todos={todos} />
          ) : (
            <>
              {session?.earlier && onLoadEarlier ? (
                <EarlierNotice
                  loading={session.loadingEarlier}
                  onLoad={onLoadEarlier}
                  className="px-2 py-1"
                />
              ) : null}
              <SubagentList runs={subagents} />
            </>
          )}
        </div>
        {tab === "changes" && canCommit && workspace ? (
          <div
            data-slot="review-bar"
            className="flex items-center gap-2 border-t border-border/60 px-2 py-1.5"
          >
            <p className="min-w-0 flex-1 text-micro leading-4 text-faint" aria-live="polite">
              {reviewing
                ? t("Reviewing. pi can only read until the review ends.")
                : t("Ask pi for a read-only review with a checked verdict.")}
            </p>
            {reviewing && !session?.streaming ? (
              <Button size="sm" variant="ghost" onClick={() => void cancelReview()}>
                {t("Cancel review")}
              </Button>
            ) : null}
            <Button size="sm" variant="outline" onClick={() => setReviewOpen(true)}>
              <ScanSearch size={12} />
              {t("Review…")}
            </Button>
          </div>
        ) : null}
        {tab === "changes" && canCommit && workspace ? (
          <CommitBox
            workspace={workspace.path}
            stagedCount={stagedCount}
            onCommitted={() => setRefresh((v) => v + 1)}
          />
        ) : null}
      </TabsPanel>

      {workspace && diffPath && status?.root ? (
        <DiffDialog
          open
          onOpenChange={(open) => !open && setDiffPath(null)}
          workspace={workspace.path}
          root={status.root}
          path={diffPath}
          onChanged={() => setRefresh((v) => v + 1)}
        />
      ) : null}
      <DialogBoundary region="review" open={reviewOpen} onOpenChange={setReviewOpen}>
        <ReviewDialog
          open={reviewOpen}
          onOpenChange={setReviewOpen}
          busy={reviewBusy}
          onStart={startReview}
        />
      </DialogBoundary>
      {workspace && filePath ? (
        <FilePreviewDialog
          open
          onOpenChange={(open) => !open && setFilePath(null)}
          workspace={workspace.path}
          path={filePath}
        />
      ) : null}
      <ConfirmDialog
        open={Boolean(revertPath)}
        onOpenChange={(next) => !next && setRevertPath(null)}
        title={t("Revert {path}?", { path: revertPath ?? "file" })}
        message={t(
          "This restores the file from HEAD and discards both staged and unstaged changes. This cannot be undone by brandy.",
        )}
        confirmLabel={t("Revert file")}
        danger
        onConfirm={async () => {
          if (!workspace || !revertPath) return;
          try {
            await api.revertFile(workspace.path, revertPath);
            setRevertPath(null);
            setRefresh((v) => v + 1);
            toast.success(t("File reverted"));
          } catch (err) {
            toast.error(err instanceof Error ? err.message : String(err));
          }
        }}
      />
    </Tabs>
  );
}

// Untracked, added, renamed, and copied rows have no HEAD version at their
// path, so the backend refuses to revert them; do not offer the action.
function canRevert(status: string): boolean {
  return status !== "??" && status !== "A" && status !== "R" && status !== "C";
}

function tabChanges(
  status: Status | null,
  error: string | null,
  loading: boolean,
  trust: TrustState | null,
  canRunGit: boolean,
  onRequestTrust: (() => void) | undefined,
  onOpenDiff: (path: string) => void,
  onRevert: (path: string) => void,
  onToggleStage: (file: GitFile) => void,
) {
  if (trust === null || (canRunGit && loading && !status)) {
    return <Loading label={t("Reading changes…")} />;
  }
  if (trust.error !== null || !trust.info) {
    return (
      <Empty
        icon={<GitBranch size={15} />}
        title={t("Could not read project trust")}
        detail={trust.error ?? ""}
      />
    );
  }
  const root = trust.info.gitRoot ?? "";
  if (!root) {
    return (
      <Empty
        icon={<GitBranch size={15} />}
        title={t("Not a git repository")}
        detail={t("Changes are shown for Git projects.")}
      />
    );
  }
  // status.needsTrust covers trust withdrawn between the two reads.
  if (!canRunGit || status?.needsTrust) {
    const commonDir = trust.info.gitCommonDir;
    return (
      <Empty
        icon={<ShieldCheck size={15} />}
        title={t("Changes need project trust")}
        detail={t(
          "brandy runs Git in the repository at {root} only after you trust this project, because repository settings can run commands.",
          { root: status?.needsTrust && status.root ? status.root : root },
        )}
        note={commonDir ? t("Its Git settings are in {commonDir}.", { commonDir }) : undefined}
        action={
          onRequestTrust ? (
            <Button size="sm" variant="outline" onClick={onRequestTrust}>
              <ShieldCheck size={12} />
              {t("Review trust")}
            </Button>
          ) : undefined
        }
      />
    );
  }
  if (error) {
    return <Empty icon={<GitBranch size={15} />} title={t("Git error")} detail={error} />;
  }
  if (status && !status.isRepo) {
    return (
      <Empty
        icon={<GitBranch size={15} />}
        title={t("Not a git repository")}
        detail={t("Changes are shown for Git projects.")}
      />
    );
  }
  if (!status || status.files.length === 0) {
    return (
      <Empty
        icon={<GitBranch size={15} />}
        title={t("No changes")}
        detail={t("Edits made by pi and your working tree changes appear here.")}
      />
    );
  }
  return (
    <ul className="space-y-0.5">
      {status.files.map((file) => (
        <li
          key={file.path}
          className="group flex items-center gap-1 rounded-md pr-1 transition-colors hover:bg-surface-2"
        >
          <Checkbox
            target
            checked={stageState(file) === "staged"}
            indeterminate={stageState(file) === "partial"}
            disabled={!canStage(file)}
            onCheckedChange={() => onToggleStage(file)}
            ariaLabel={t("Stage {path}", { path: file.path })}
            className="ml-1"
          />
          <button
            type="button"
            onClick={() => onOpenDiff(file.path)}
            className="flex min-w-0 flex-1 items-center gap-2 py-1.5 pr-2 pl-0.5 text-left"
          >
            <span
              className={cn(
                "flex size-4 shrink-0 items-center justify-center rounded text-micro font-semibold",
                file.status === "??"
                  ? "bg-success/10 text-success"
                  : file.status === "D"
                    ? "bg-danger/10 text-danger"
                    : "bg-surface-3 text-subtle",
              )}
            >
              {file.status === "??" ? "U" : file.status}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-label text-subtle group-hover:text-fg">
                {file.path}
              </span>
              {file.oldPath ? (
                <span className="block truncate text-micro text-faint">
                  {t("from {path}", { path: file.oldPath })}
                </span>
              ) : null}
            </span>
            <span className="shrink-0 text-micro tabular-nums text-faint">
              <span className="text-success">+{file.additions}</span>{" "}
              <span className="text-danger">−{file.deletions}</span>
            </span>
          </button>
          {canRevert(file.status) ? (
            <Tooltip>
              <TooltipTrigger
                onClick={() => onRevert(file.path)}
                className="flex size-6 shrink-0 items-center justify-center rounded text-faint opacity-0 transition-opacity hover:bg-danger/10 hover:text-danger group-hover:opacity-100 focus-visible:opacity-100"
                aria-label={t("Revert {path}", { path: file.path })}
              >
                <Undo2 size={11} />
              </TooltipTrigger>
              <TooltipContent>{t("Revert to HEAD")}</TooltipContent>
            </Tooltip>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function filesSummary(
  query: string,
  result: SearchResult | null,
  listed: number,
  truncated: boolean,
  loading: boolean,
): string {
  if (query) {
    if (!result || result.error) return "";
    return result.hits.length === 1
      ? t("1 match")
      : t("{count} matches", { count: result.hits.length });
  }
  if (loading && listed === 0) return "";
  return truncated
    ? t("First {count} files", { count: listed })
    : t("{count} files", { count: listed });
}

function tabFiles(
  query: string,
  result: SearchResult | null,
  files: Hit[],
  truncated: boolean,
  loading: boolean,
  onOpen: (path: string) => void,
) {
  if (!query) {
    if (loading && files.length === 0) {
      return <Loading label={t("Reading files…")} />;
    }
    if (files.length === 0) {
      return (
        <Empty
          icon={<FileText size={15} />}
          title={t("No files")}
          detail={t("No files match this project.")}
        />
      );
    }
    return (
      <FileList
        files={files}
        onOpen={onOpen}
        note={
          truncated
            ? t("Showing the first {count} files. Search to find others.", { count: files.length })
            : null
        }
      />
    );
  }
  if (!result) {
    return (
      <div className="flex items-center justify-center gap-2 py-16 text-label text-faint">
        <Loader2 size={13} className="animate-spin" />
        {t("Searching files…")}
      </div>
    );
  }
  if (result.error) {
    return <Empty icon={<Search size={15} />} title={t("Search failed")} detail={result.error} />;
  }
  if (result.hits.length === 0) {
    return (
      <Empty
        icon={<Search size={15} />}
        title={t("No matching files")}
        detail={t("No project file matches this search.")}
      />
    );
  }
  return (
    <FileList
      files={result.hits}
      onOpen={onOpen}
      note={
        result.hits.length >= SEARCH_LIMIT
          ? t("Showing the top {count} matches. Refine the search to narrow them.", {
              count: result.hits.length,
            })
          : null
      }
    />
  );
}

function FileList({
  files,
  onOpen,
  note,
}: {
  files: Hit[];
  onOpen: (path: string) => void;
  note: string | null;
}) {
  return (
    <ul className="space-y-0.5">
      {files.map((file) => {
        const name = pathName(file.path);
        const directory = file.path.slice(0, -name.length);
        return (
          <li key={file.path}>
            <button
              type="button"
              onClick={() => onOpen(file.path)}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-surface-2"
            >
              <FileText size={11} className="shrink-0 text-faint" />
              <span className="flex min-w-0 flex-1 overflow-hidden font-mono text-micro">
                <span className="max-w-full shrink-0 truncate text-subtle">{name}</span>
                {directory ? (
                  <>
                    {" "}
                    <span className="ml-2 min-w-0 truncate text-faint">{directory}</span>
                  </>
                ) : null}
              </span>
            </button>
          </li>
        );
      })}
      {note ? <li className="px-2 py-2 text-micro leading-4 text-faint">{note}</li> : null}
    </ul>
  );
}

function TodoList({ todos }: { todos: TodoItem[] }) {
  if (todos.length === 0) {
    return (
      <Empty
        icon={<ListTodo size={15} />}
        title={t("No plan yet")}
        detail={t("Plans and todo lists created by pi appear here.")}
      />
    );
  }
  return (
    <ul className="space-y-0.5 p-1">
      {todos.map((todo) => (
        <li
          key={todo.id}
          className="flex items-start gap-2 rounded-md px-2 py-1.5 text-label leading-5"
        >
          {todo.done ? (
            <CircleCheck size={13} className="mt-0.5 shrink-0 text-success" />
          ) : (
            <Circle
              size={13}
              className={cn("mt-0.5 shrink-0", todo.active ? "text-brand-ink" : "text-faint")}
            />
          )}
          <span
            className={cn(
              "min-w-0 flex-1",
              todo.done ? "text-faint line-through" : todo.active ? "text-fg" : "text-subtle",
            )}
          >
            {todo.text}
          </span>
          {todo.active ? (
            <span className="shrink-0 text-micro uppercase tracking-label text-brand-ink">
              {t("now")}
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function SubagentList({ runs }: { runs: SubagentRun[] }) {
  if (runs.length === 0) {
    return (
      <Empty
        icon={<Users size={15} />}
        title={t("No subagents yet")}
        detail={t("Subagent activity from pi appears here.")}
      />
    );
  }
  return (
    <ul className="space-y-0.5 p-1">
      {runs.map((run) => (
        <li
          key={run.id}
          className="flex items-start gap-2 rounded-md px-2 py-1.5 text-label leading-5"
        >
          {run.status === "running" ? (
            <Loader2 size={12} className="mt-1 shrink-0 animate-spin text-brand-ink" />
          ) : run.status === "error" ? (
            <CircleAlert size={13} className="mt-0.5 shrink-0 text-danger" />
          ) : (
            <CircleCheck size={13} className="mt-0.5 shrink-0 text-success" />
          )}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-subtle">{run.label}</span>
            {run.agent ? (
              <span className="mt-0.5 block truncate text-micro text-faint">{run.agent}</span>
            ) : null}
            {run.result ? (
              <span className="mt-0.5 line-clamp-2 block text-micro leading-4 text-faint">
                {run.result}
              </span>
            ) : null}
          </span>
          <span className="shrink-0 text-micro uppercase tracking-label text-faint">
            {t(run.status)}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Loading({ label }: { label: string }) {
  return (
    <div className="flex items-center justify-center gap-2 py-16 text-label text-faint">
      <Loader2 size={13} className="animate-spin" />
      {label}
    </div>
  );
}

function Empty({
  icon,
  title,
  detail,
  note,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  detail: string;
  note?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
      <div className="flex size-9 items-center justify-center rounded-xl border border-border bg-surface text-faint">
        {icon}
      </div>
      <div className="mt-3 text-label font-medium">{title}</div>
      <p className="mt-1 max-w-[240px] break-words text-label leading-4 text-faint">{detail}</p>
      {note ? (
        <p className="mt-1 max-w-[240px] break-words text-micro leading-4 text-faint">{note}</p>
      ) : null}
      {action ? <div className="mt-3">{action}</div> : null}
    </div>
  );
}

type HeaderTab = {
  id: Tab;
  icon: React.ReactNode;
  label: string;
  badge: string | number | null;
};

const tabBase = "flex h-7 items-center rounded-md text-label font-medium [&_svg]:shrink-0";
const tabSpacing = "gap-1 px-2";

function TabBadge({ value }: { value: string | number | null }) {
  if (value === null) return null;
  return (
    <span className="shrink-0 rounded-full bg-surface-3 px-1 text-micro tabular-nums text-subtle">
      {value}
    </span>
  );
}

/**
 * Header tabs. When the row with every label shown is wider than the space
 * it has, inactive tabs collapse to a compact icon and count; their labels
 * stay in the accessible name and the tooltip. The active tab always shows
 * its label, truncated on one line when space runs out. A hidden copy of the
 * full row is measured, so the result does not depend on the collapsed
 * layout.
 */
function HeaderTabs({ tabs, active }: { tabs: HeaderTab[]; active: Tab }) {
  const wrapper = useRef<HTMLDivElement>(null);
  const full = useRef<HTMLDivElement>(null);
  const [collapsed, setCollapsed] = useState(false);

  useLayoutEffect(() => {
    const box = wrapper.current;
    const row = full.current;
    if (!box || !row) return;
    const measure = () =>
      setCollapsed(row.getBoundingClientRect().width > box.getBoundingClientRect().width);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    observer.observe(row);
    return () => observer.disconnect();
  }, []);

  return (
    <TabsList
      ref={wrapper}
      data-slot="header-tabs"
      className="relative flex min-w-0 flex-1 items-center gap-0.5"
    >
      <div aria-hidden className="pointer-events-none invisible absolute inset-0 overflow-hidden">
        <div ref={full} data-slot="header-tabs-full" className="flex w-max gap-0.5">
          {tabs.map((tab) => (
            <span key={tab.id} className={cn(tabBase, tabSpacing, "shrink-0")}>
              {tab.icon}
              <span className="whitespace-nowrap">{tab.label}</span>
              <TabBadge value={tab.badge} />
            </span>
          ))}
        </div>
      </div>
      {tabs.map((tab) => {
        const isActive = tab.id === active;
        const compact = collapsed && !isActive;
        return (
          <Tooltip key={tab.id}>
            <TooltipTrigger
              render={<TabsTab value={tab.id} />}
              className={cn(
                tabBase,
                "transition-colors",
                compact ? "gap-0.5 px-1.5" : tabSpacing,
                isActive
                  ? "min-w-0 shrink bg-surface-3 text-fg"
                  : "shrink-0 text-subtle hover:bg-surface-2 hover:text-fg",
              )}
            >
              {tab.icon}
              <span className={cn("min-w-0", compact && "sr-only")}>
                <span className="block truncate">{tab.label}</span>
              </span>
              <TabBadge value={tab.badge} />
            </TooltipTrigger>
            <TooltipContent>{tab.label}</TooltipContent>
          </Tooltip>
        );
      })}
    </TabsList>
  );
}
