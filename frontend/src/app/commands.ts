import type { LucideIcon } from "lucide-react";
import {
  ChevronDown,
  ChevronUp,
  Copy,
  FolderGit2,
  FolderOpen,
  GitBranch,
  HelpCircle,
  LogIn,
  Minimize2,
  PanelLeft,
  Palette as PaletteIcon,
  PanelRight,
  Pencil,
  Plus,
  RefreshCw,
  RotateCw,
  Scissors,
  Search,
  Server,
  Settings2,
  ShieldAlert,
  Sparkles,
} from "lucide-react";

import type { PaletteAction } from "../components/CommandPalette";
import { api } from "../lib/api";
import { t, type MessageKey } from "../lib/i18n";
import { formatShortcut, matchesShortcut } from "../lib/platform";
import { toast } from "../lib/toast";
import type { Palette } from "../lib/types";
import type { Info as TrustInfo } from "../mygo";
import { useChat } from "../store/chat";

/** The dialogs a command opens. */
export type CommandDialog =
  | "palette"
  | "settings"
  | "sessionTree"
  | "rename"
  | "modelPicker"
  | "worktrees"
  | "login"
  | "piConfig"
  | "mcp";

/**
 * What a command can do in the window. App provides it; the table below says
 * which command does what.
 */
export interface CommandContext {
  open(dialog: CommandDialog): void;
  newChat(): void;
  openProject(): void;
  closeSession(): void;
  toggleSidebar(): void;
  toggleChanges(): void;
  stop(): void;
  compact(): void;
  compactFocus(): void;
  slimContext(): void;
  cloneBranch(): void;
  exportHtml(): void;
  revealSession(): void;
  find(): void;
  replyJump(direction: 1 | -1): void;
  choosePalette(palette: Palette): void;
  /** Reads the bootstrap again (pi status, settings, recents). */
  reload(): Promise<void>;
  previewTrust(info: TrustInfo): void;
}

/** What decides whether a palette row is shown. */
export interface CommandEnv {
  /** pi can sign in from the app (`Bootstrap.loginSupported`). */
  loginSupported: boolean;
  /** The mock page outside the desktop shell. */
  preview: boolean;
}

/** The native menu's submenus that hold page commands; the label is menu.go's English one. */
export type MenuSection = "File" | "View" | "Session";

export interface CommandDef {
  /** The id; for a menu command, the `emit` name in menu.go. */
  id: string;
  /** The page's name for the command, and the key menu.go's Chinese label must equal. */
  label: MessageKey;
  /**
   * The key, as `matchesShortcut` reads it. It is the native menu accelerator
   * with Mod for CmdOrCtrl, the window keydown, and the palette hint.
   */
  shortcut?: string;
  /**
   * false: only the native menu accelerator runs the command; the window does
   * not listen for the key.
   */
  windowKey?: false;
  /** The native menu item: its submenu and its English label. */
  menu?: { section: MenuSection; label: string };
  palette?: {
    group: MessageKey;
    icon: LucideIcon;
    /** The row's label when it differs from `label`. */
    label?: MessageKey;
    detail?: MessageKey;
    /** Runs after the palette has closed and returned focus (see PaletteAction). */
    afterClose?: true;
    /** Shows the row only when this holds. */
    visible?: (env: CommandEnv) => boolean;
  };
  /** Does nothing while a modal dialog is open, wherever it was run from. */
  blockedByModal?: true;
  run(ctx: CommandContext): void | Promise<void>;
}

const preview = (env: CommandEnv) => env.preview;

const previewTrustInfo = (changed: boolean): TrustInfo => ({
  path: "/Users/you/Projects/atlas",
  requiresTrust: true,
  resources: changed
    ? [".pi/extensions", ".pi/mcp.json", ".pi/settings.json"]
    : [".pi/settings.json", ".pi/extensions/local-tools.ts", ".pi/skills"],
  decision: "undecided",
  source: changed ? "app" : "none",
  effective: false,
  changed,
  gitAllowed: false,
  gitRoot: "/Users/you/Projects/atlas",
});

/** The pi session behind the chat shown, for the preview commands. */
function shownAppId(): string | undefined {
  const state = useChat.getState();
  return state.activeKey ? state.sessions[state.activeKey]?.appId : undefined;
}

/**
 * Every command the native menu, the window shortcuts, and the command palette
 * run. Palette rows appear in this order, grouped by first-seen group; the
 * native menu's order and separators are menu.go's. commands.test.ts fails when
 * menu.go's items, labels, or accelerators differ from this table.
 */
export const commands: readonly CommandDef[] = [
  {
    id: "newChat",
    label: "New chat",
    shortcut: "Mod+N",
    menu: { section: "File", label: "New Chat" },
    palette: { group: "Session", icon: Plus },
    run: (ctx) => ctx.newChat(),
  },
  {
    id: "openProject",
    label: "Open project…",
    shortcut: "Mod+O",
    menu: { section: "File", label: "Open Project…" },
    palette: { group: "Workspace", icon: FolderOpen },
    run: (ctx) => ctx.openProject(),
  },
  {
    id: "worktrees",
    label: "Manage worktrees…",
    palette: { group: "Workspace", icon: FolderGit2 },
    run: (ctx) => ctx.open("worktrees"),
  },
  {
    id: "sessionTree",
    label: "Session tree…",
    shortcut: "Mod+Shift+T",
    menu: { section: "Session", label: "Session Tree…" },
    palette: { group: "Session", icon: GitBranch },
    run: (ctx) => ctx.open("sessionTree"),
  },
  {
    id: "find",
    label: "Find in chat…",
    shortcut: "Mod+F",
    menu: { section: "Session", label: "Find in Chat…" },
    palette: { group: "Session", icon: Search, afterClose: true },
    blockedByModal: true,
    run: (ctx) => ctx.find(),
  },
  {
    id: "previousReply",
    label: "Previous reply",
    shortcut: "Mod+[",
    menu: { section: "Session", label: "Previous Reply" },
    palette: { group: "Session", icon: ChevronUp, afterClose: true },
    blockedByModal: true,
    run: (ctx) => ctx.replyJump(-1),
  },
  {
    id: "nextReply",
    label: "Next reply",
    shortcut: "Mod+]",
    menu: { section: "Session", label: "Next Reply" },
    palette: { group: "Session", icon: ChevronDown, afterClose: true },
    blockedByModal: true,
    run: (ctx) => ctx.replyJump(1),
  },
  {
    id: "cloneBranch",
    label: "Clone branch",
    palette: { group: "Session", icon: Copy },
    run: (ctx) => ctx.cloneBranch(),
  },
  {
    id: "compact",
    label: "Compact context",
    shortcut: "Mod+Shift+C",
    menu: { section: "Session", label: "Compact Context" },
    palette: { group: "Session", icon: Minimize2 },
    run: (ctx) => ctx.compact(),
  },
  {
    id: "compactFocus",
    label: "Compact with focus…",
    menu: { section: "Session", label: "Compact with Focus…" },
    palette: { group: "Session", icon: Minimize2 },
    run: (ctx) => ctx.compactFocus(),
  },
  {
    id: "slimContext",
    label: "Slim context…",
    menu: { section: "Session", label: "Slim Context…" },
    palette: { group: "Session", icon: Scissors },
    run: (ctx) => ctx.slimContext(),
  },
  {
    id: "renameSession",
    label: "Rename session…",
    menu: { section: "Session", label: "Rename Session…" },
    palette: { group: "Session", icon: Pencil },
    run: (ctx) => ctx.open("rename"),
  },
  {
    id: "login",
    label: "Connect a provider…",
    palette: { group: "Providers", icon: LogIn, visible: (env) => env.loginSupported },
    run: (ctx) => ctx.open("login"),
  },
  {
    id: "loginTerminal",
    label: "Sign in from a terminal…",
    palette: {
      group: "Providers",
      icon: LogIn,
      detail: "See Models and providers in Pi configuration.",
      visible: (env) => !env.loginSupported,
    },
    run: (ctx) => ctx.open("piConfig"),
  },
  {
    id: "mcp",
    label: "Manage MCP servers…",
    palette: { group: "Providers", icon: Server },
    run: (ctx) => ctx.open("mcp"),
  },
  {
    id: "modelPicker",
    label: "Model & thinking…",
    shortcut: "Mod+Shift+M",
    menu: { section: "Session", label: "Model & Thinking…" },
    palette: { group: "Preferences", icon: Sparkles },
    run: (ctx) => ctx.open("modelPicker"),
  },
  {
    id: "paletteAmber",
    label: "Palette: Amber",
    palette: { group: "Preferences", icon: PaletteIcon },
    run: (ctx) => ctx.choosePalette("amber"),
  },
  {
    id: "paletteGraphite",
    label: "Palette: Graphite",
    palette: { group: "Preferences", icon: PaletteIcon },
    run: (ctx) => ctx.choosePalette("graphite"),
  },
  {
    id: "paletteTeal",
    label: "Palette: Teal",
    palette: { group: "Preferences", icon: PaletteIcon },
    run: (ctx) => ctx.choosePalette("teal"),
  },
  {
    id: "paletteInk",
    label: "Palette: Ink",
    palette: { group: "Preferences", icon: PaletteIcon },
    run: (ctx) => ctx.choosePalette("ink"),
  },
  {
    id: "settings",
    label: "Settings",
    shortcut: "Mod+,",
    menu: { section: "File", label: "Settings…" },
    palette: { group: "Preferences", icon: Settings2, label: "Open settings" },
    run: (ctx) => ctx.open("settings"),
  },
  {
    id: "toggleSidebar",
    label: "Toggle sidebar",
    shortcut: "Mod+B",
    menu: { section: "View", label: "Toggle Sidebar" },
    palette: { group: "View", icon: PanelLeft },
    run: (ctx) => ctx.toggleSidebar(),
  },
  {
    id: "toggleChanges",
    label: "Toggle changes panel",
    shortcut: "Mod+Shift+G",
    menu: { section: "View", label: "Toggle Changes" },
    palette: { group: "View", icon: PanelRight },
    run: (ctx) => ctx.toggleChanges(),
  },
  {
    id: "checkPi",
    label: "Check pi installation",
    palette: { group: "Help", icon: RefreshCw },
    run: async (ctx) => {
      const st = await api.checkPi();
      toast(
        st.compatible
          ? t("pi {version} is ready", { version: st.version ?? "" })
          : (st.error ?? t("pi was not found")),
      );
      await ctx.reload();
    },
  },
  {
    id: "piDocs",
    label: "Open pi documentation",
    palette: { group: "Help", icon: HelpCircle },
    run: () => void api.openExternal("https://pi.dev/docs/latest"),
  },
  {
    id: "previewTrust",
    label: "Preview trust dialog",
    palette: { group: "Preview", icon: Settings2, visible: preview },
    run: (ctx) => ctx.previewTrust(previewTrustInfo(false)),
  },
  {
    id: "previewTrustChanged",
    label: "Preview changed trust dialog",
    palette: { group: "Preview", icon: Settings2, visible: preview },
    run: (ctx) => ctx.previewTrust(previewTrustInfo(true)),
  },
  {
    id: "previewApproval",
    label: "Preview approval dock",
    palette: { group: "Preview", icon: ShieldAlert, visible: preview },
    run: () => {
      const appId = shownAppId();
      if (!appId) {
        toast(t("Open a chat before previewing an approval."));
        return;
      }
      void api.previewApproval(appId);
    },
  },
  {
    id: "previewRetry",
    label: "Preview automatic retry",
    palette: { group: "Preview", icon: RotateCw, visible: preview },
    run: () => {
      const appId = shownAppId();
      if (!appId) {
        toast(t("Open a chat before previewing a retry."));
        return;
      }
      api.previewRetry(appId);
    },
  },
  {
    id: "previewOverflow",
    label: "Preview context overflow",
    palette: { group: "Preview", icon: Minimize2, visible: preview },
    run: () => {
      const appId = shownAppId();
      if (!appId) {
        toast(t("Open a chat before previewing a context overflow."));
        return;
      }
      void api.previewOverflow(appId);
    },
  },
  // Native menu only: the palette does not offer these.
  {
    id: "closeSession",
    label: "Close session",
    shortcut: "Mod+W",
    windowKey: false,
    menu: { section: "File", label: "Close Session" },
    run: (ctx) => ctx.closeSession(),
  },
  {
    id: "commandPalette",
    label: "Command palette",
    shortcut: "Mod+K",
    menu: { section: "View", label: "Command Palette…" },
    run: (ctx) => ctx.open("palette"),
  },
  {
    id: "stop",
    label: "Stop run",
    menu: { section: "Session", label: "Stop Run" },
    run: (ctx) => ctx.stop(),
  },
  {
    id: "exportHtml",
    label: "Export as HTML…",
    menu: { section: "Session", label: "Export as HTML…" },
    run: (ctx) => ctx.exportHtml(),
  },
  {
    id: "revealSession",
    label: "Reveal session file",
    menu: { section: "Session", label: "Reveal Session File" },
    run: (ctx) => ctx.revealSession(),
  },
];

const byId = new Map(commands.map((command) => [command.id, command]));

/** The command with this id, if the table has one. */
export function commandById(id: string): CommandDef | undefined {
  return byId.get(id);
}

/** A modal dialog holds focus, so find and reply jumps would act under it. */
export function modalOpen(): boolean {
  return Boolean(
    document.querySelector('[data-slot="dialog-popup"], [role="dialog"][aria-modal="true"]'),
  );
}

/**
 * Runs a command by id, from the native menu, a window shortcut, or the
 * palette. An id the table does not have (a menu.go item without a page
 * command) is reported rather than ignored.
 */
export function runCommand(id: string, ctx: CommandContext): void {
  const command = byId.get(id);
  if (!command) {
    toast(t("Unhandled menu command: {command}", { command: id }));
    return;
  }
  if (command.blockedByModal && modalOpen()) return;
  void command.run(ctx);
}

/** The commands the window keydown runs. */
const windowKeys = commands.filter(
  (command): command is CommandDef & { shortcut: string } =>
    command.shortcut !== undefined && command.windowKey !== false,
);

/** Returns the command whose window shortcut the keydown is, if any. */
export function shortcutCommand(e: KeyboardEvent): string | undefined {
  return windowKeys.find((command) => matchesShortcut(e, command.shortcut))?.id;
}

/** The command's shortcut as the platform shows it, or "" when it has none. */
export function shortcutHint(id: string): string {
  const shortcut = byId.get(id)?.shortcut;
  return shortcut ? formatShortcut(shortcut) : "";
}

/** The palette rows for the window, each running its command through runCommand. */
export function paletteActions(ctx: CommandContext, env: CommandEnv): PaletteAction[] {
  const rows: PaletteAction[] = [];
  for (const command of commands) {
    const row = command.palette;
    if (!row || (row.visible && !row.visible(env))) continue;
    rows.push({
      id: command.id,
      label: row.label ?? command.label,
      group: row.group,
      icon: row.icon,
      ...(command.shortcut ? { shortcut: formatShortcut(command.shortcut) } : {}),
      ...(row.detail ? { detail: t(row.detail) } : {}),
      ...(row.afterClose ? { afterClose: true } : {}),
      run: () => runCommand(command.id, ctx),
    });
  }
  return rows;
}
