import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/toast", () => ({ toast: vi.fn() }));
const api = vi.hoisted(() => ({
  checkPi: vi.fn(async () => ({ compatible: true, version: "1.8.0" })),
  openExternal: vi.fn(async () => {}),
  previewApproval: vi.fn(async () => {}),
  previewRetry: vi.fn(),
  previewOverflow: vi.fn(async () => {}),
}));
vi.mock("../lib/api", () => ({ api, insideShell: false }));

import { zh } from "../lib/i18n";
import { formatShortcut, matchesShortcut, setPlatform } from "../lib/platform";
import { toast } from "../lib/toast";
import { useChat } from "../store/chat";
import {
  commands,
  paletteActions,
  runCommand,
  shortcutCommand,
  shortcutHint,
  type CommandContext,
  type CommandEnv,
} from "./commands";

const initialChat = useChat.getState();

afterEach(() => {
  useChat.setState(initialChat, true);
  for (const spy of Object.values(api)) spy.mockClear();
  setPlatform("");
  document.body.innerHTML = "";
  vi.mocked(toast).mockClear();
});

const keydown = (init: KeyboardEventInit) => new KeyboardEvent("keydown", init);

/** The keydown that `spec` names on the current platform. */
function press(spec: string, mac: boolean) {
  const parts = spec.split("+");
  const key = parts.pop()!;
  return keydown({
    key: parts.includes("Shift") ? key.toUpperCase() : key.toLowerCase(),
    metaKey: mac && parts.includes("Mod"),
    ctrlKey: !mac && parts.includes("Mod"),
    altKey: parts.includes("Alt"),
    shiftKey: parts.includes("Shift"),
  });
}

/** A context whose every capability is a spy. */
function spyContext() {
  const spies = {
    open: vi.fn(),
    newChat: vi.fn(),
    openProject: vi.fn(),
    closeSession: vi.fn(),
    toggleSidebar: vi.fn(),
    toggleChanges: vi.fn(),
    stop: vi.fn(),
    compact: vi.fn(),
    compactFocus: vi.fn(),
    slimContext: vi.fn(),
    cloneBranch: vi.fn(),
    exportHtml: vi.fn(),
    revealSession: vi.fn(),
    find: vi.fn(),
    replyJump: vi.fn(),
    choosePalette: vi.fn(),
    reload: vi.fn(async () => {}),
    previewTrust: vi.fn(),
  } satisfies CommandContext;
  return spies;
}

const PLATFORMS = [
  ["darwin", true],
  ["linux", false],
  ["windows", false],
] as const;

// Under jsdom, `URL` resolves against the page, so derive the path from the module path.
const repoRoot = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));

type MenuItem = { section: string; label: string; accelerator: string; command: string };

/**
 * The page commands in menu.go's menuItems: each `emit` item with the
 * submenu it is in. Items in a submenu are one per line, as gofmt keeps them.
 */
function menuGoItems(): MenuItem[] {
  const source = readFileSync(join(repoRoot, "menu.go"), "utf8");
  const items: MenuItem[] = [];
  let section = "";
  for (const line of source.split("\n")) {
    const submenu = /\{Label: tr\("([^"]+)"\), Submenu:/.exec(line);
    if (submenu) section = submenu[1]!;
    const item =
      /\{Label: tr\("([^"]+)"\),(?: Accelerator: "([^"]*)",)? Click: emit\("(\w+)"\)\}/.exec(line);
    if (item) {
      items.push({ section, label: item[1]!, accelerator: item[2] ?? "", command: item[3]! });
    }
  }
  return items;
}

/** menu.go's menuZh, English label to Chinese. */
function menuGoZh(): Map<string, string> {
  const source = readFileSync(join(repoRoot, "menu.go"), "utf8");
  const body = /var menuZh = map\[string\]string\{\n([\s\S]*?)\n\}/.exec(source)![1]!;
  return new Map(
    [...body.matchAll(/^\s*"([^"]+)":\s*"([^"]+)",\s*(?:\/\/.*)?$/gm)].map((m) => [m[1]!, m[2]!]),
  );
}

describe("command table", () => {
  it("has unique ids", () => {
    const ids = commands.map((command) => command.id);
    expect(ids.length).toBe(new Set(ids).size);
  });

  it("reaches every command from the menu, a window key, or the palette", () => {
    for (const command of commands) {
      const windowKey = command.shortcut !== undefined && command.windowKey !== false;
      expect(Boolean(command.menu || command.palette || windowKey), command.id).toBe(true);
    }
  });

  it("gives every command a translated label", () => {
    for (const command of commands) {
      for (const key of [command.label, command.palette?.label, command.palette?.group]) {
        if (key === undefined) continue;
        expect(zh[key], `${command.id}: ${key}`).toBeTruthy();
      }
    }
  });

  it("keeps window-key-only exceptions on the native menu", () => {
    for (const command of commands.filter((c) => c.windowKey === false)) {
      expect(command.shortcut, command.id).toBeDefined();
      expect(command.menu, command.id).toBeDefined();
    }
  });

  it.each(PLATFORMS)("has unique shortcuts on %s", (platform, mac) => {
    setPlatform(platform);
    const keyed = commands.filter((c) => c.shortcut !== undefined);
    const shown = keyed.map((c) => formatShortcut(c.shortcut!));
    expect(shown.length).toBe(new Set(shown).size);
    // No keydown matches two shortcuts: each key runs only its own command.
    for (const command of keyed) {
      const event = press(command.shortcut!, mac);
      const matched = keyed.filter((other) => matchesShortcut(event, other.shortcut!));
      expect(matched.map((other) => other.id)).toEqual([command.id]);
    }
  });
});

describe("shortcutCommand", () => {
  it.each(PLATFORMS)("matches every window shortcut on %s", (platform, mac) => {
    setPlatform(platform);
    for (const command of commands) {
      if (!command.shortcut) continue;
      const expected = command.windowKey === false ? undefined : command.id;
      expect(shortcutCommand(press(command.shortcut, mac)), command.shortcut).toBe(expected);
    }
  });

  it("leaves macOS Ctrl text-editing keys alone", () => {
    setPlatform("darwin");
    for (const key of ["b", "f", "k", "n", "o"]) {
      expect(shortcutCommand(keydown({ key, ctrlKey: true })), key).toBeUndefined();
    }
  });

  it("does not run Find for Mod+Shift+F", () => {
    setPlatform("linux");
    expect(shortcutCommand(keydown({ key: "F", ctrlKey: true, shiftKey: true }))).toBeUndefined();
  });

  it("formats the hint for the platform", () => {
    setPlatform("darwin");
    expect(shortcutHint("commandPalette")).toBe("⌘K");
    setPlatform("linux");
    expect(shortcutHint("commandPalette")).toBe("Ctrl+K");
    expect(shortcutHint("stop")).toBe("");
  });
});

describe("native menu", () => {
  const items = menuGoItems();

  it("reads every emit item in menu.go", () => {
    // An item the line pattern misses (split over lines, another field order)
    // would escape the comparison below.
    const source = readFileSync(join(repoRoot, "menu.go"), "utf8");
    expect(items.length).toBe(source.match(/\bemit\("/g)?.length);
    for (const item of items) {
      expect(
        ["File", "View", "Session"],
        `menu.go emit("${item.command}") is outside the File, View, and Session submenus (section "${item.section}")`,
      ).toContain(item.section);
    }
  });

  it("has exactly the table's menu commands", () => {
    const fromTable = commands
      .filter((command) => command.menu)
      .map((command) => ({
        section: command.menu!.section,
        label: command.menu!.label,
        accelerator: command.shortcut?.replace("Mod", "CmdOrCtrl") ?? "",
        command: command.id,
      }));
    const byCommand = (a: MenuItem, b: MenuItem) => a.command.localeCompare(b.command);
    expect([...items].sort(byCommand)).toEqual(fromTable.sort(byCommand));
  });

  it("labels each command in Chinese as the page does", () => {
    const menuZh = menuGoZh();
    for (const command of commands) {
      if (!command.menu) continue;
      let want = zh[command.label];
      // The menu adds an ellipsis when its item opens a dialog the page names without one.
      if (command.menu.label.endsWith("…") && !command.label.endsWith("…")) want += "…";
      expect(menuZh.get(command.menu.label), command.id).toBe(want);
    }
  });
});

describe("runCommand", () => {
  it("runs every command through the context or the IPC it names", async () => {
    useChat.setState({ activeKey: "s1", sessions: { s1: { appId: "app-1" } } } as never);
    for (const command of commands) {
      const ctx = spyContext();
      for (const spy of Object.values(api)) spy.mockClear();
      runCommand(command.id, ctx);
      await vi.waitFor(() => {
        const used = [...Object.values(ctx), ...Object.values(api)].some(
          (spy) => spy.mock.calls.length > 0,
        );
        expect(used, command.id).toBe(true);
      });
    }
  });

  it("runs Check pi installation, then reads the bootstrap again", async () => {
    const ctx = spyContext();
    runCommand("checkPi", ctx);
    await vi.waitFor(() => expect(ctx.reload).toHaveBeenCalled());
    expect(toast).toHaveBeenCalledWith("pi 1.8.0 is ready");
  });

  it("asks for a chat before a preview that needs one", () => {
    useChat.setState({ activeKey: null, sessions: {} } as never);
    for (const id of ["previewApproval", "previewRetry", "previewOverflow"]) {
      runCommand(id, spyContext());
    }
    expect(api.previewApproval).not.toHaveBeenCalled();
    expect(vi.mocked(toast).mock.calls.length).toBe(3);
  });

  it("reports an id the table does not have", () => {
    runCommand("noSuchCommand", spyContext());
    expect(toast).toHaveBeenCalledWith("Unhandled menu command: noSuchCommand");
  });

  it("guards exactly find and the reply jumps, and leaves only Close session's key to the menu", () => {
    expect(commands.filter((c) => c.blockedByModal).map((c) => c.id)).toEqual([
      "find",
      "previousReply",
      "nextReply",
    ]);
    expect(commands.filter((c) => c.windowKey === false).map((c) => c.id)).toEqual([
      "closeSession",
    ]);
  });

  it("does not find or jump while a modal dialog is open", () => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    document.body.append(dialog);
    const ctx = spyContext();
    for (const id of ["find", "previousReply", "nextReply"]) runCommand(id, ctx);
    expect(ctx.find).not.toHaveBeenCalled();
    expect(ctx.replyJump).not.toHaveBeenCalled();
    // Other commands still run.
    runCommand("settings", ctx);
    expect(ctx.open).toHaveBeenCalledWith("settings");
    dialog.remove();
    runCommand("previousReply", ctx);
    runCommand("nextReply", ctx);
    runCommand("find", ctx);
    expect(ctx.replyJump.mock.calls).toEqual([[-1], [1]]);
    expect(ctx.find).toHaveBeenCalledTimes(1);
  });
});

describe("paletteActions", () => {
  const rows = (env: CommandEnv) => paletteActions(spyContext(), env).map((row) => row.id);

  it("lists the rows in order for each environment", () => {
    const common = ["newChat", "openProject", "worktrees", "sessionTree", "find"];
    const session = ["previousReply", "nextReply", "cloneBranch", "compact", "compactFocus"];
    const rest = [
      "slimContext",
      "renameSession",
      "@login",
      "mcp",
      "modelPicker",
      "paletteAmber",
      "paletteGraphite",
      "paletteTeal",
      "paletteInk",
      "settings",
      "toggleSidebar",
      "toggleChanges",
      "checkPi",
      "piDocs",
    ];
    const expected = (login: string) =>
      [...common, ...session, ...rest].map((id) => (id === "@login" ? login : id));
    const previews = [
      "previewTrust",
      "previewTrustChanged",
      "previewApproval",
      "previewRetry",
      "previewOverflow",
    ];
    expect(rows({ loginSupported: true, preview: false })).toEqual(expected("login"));
    expect(rows({ loginSupported: false, preview: false })).toEqual(expected("loginTerminal"));
    expect(rows({ loginSupported: true, preview: true })).toEqual([
      ...expected("login"),
      ...previews,
    ]);
  });

  it("shows the shortcut, label, and options of each row", () => {
    setPlatform("darwin");
    const env = { loginSupported: false, preview: true };
    for (const row of paletteActions(spyContext(), env)) {
      const command = commands.find((c) => c.id === row.id)!;
      expect(row.label, row.id).toBe(command.palette!.label ?? command.label);
      expect(zh[row.label as keyof typeof zh], row.id).toBeTruthy();
      expect(row.shortcut, row.id).toBe(
        command.shortcut ? formatShortcut(command.shortcut) : undefined,
      );
      expect(row.afterClose, row.id).toBe(command.palette!.afterClose);
    }
    const byId = new Map(paletteActions(spyContext(), env).map((row) => [row.id, row]));
    expect(byId.get("settings")?.label).toBe("Open settings");
    expect(byId.get("newChat")?.shortcut).toBe("⌘N");
    expect(byId.get("loginTerminal")?.detail).toBe("See Models and providers in Pi configuration.");
    expect([...byId.values()].filter((row) => row.afterClose).map((row) => row.id)).toEqual([
      "find",
      "previousReply",
      "nextReply",
    ]);
  });

  it("runs the command of a row, guards included", () => {
    const ctx = spyContext();
    const byId = new Map(
      paletteActions(ctx, { loginSupported: true, preview: false }).map((row) => [row.id, row]),
    );
    byId.get("paletteTeal")!.run();
    expect(ctx.choosePalette).toHaveBeenCalledWith("teal");
    byId.get("login")!.run();
    expect(ctx.open).toHaveBeenCalledWith("login");
    document.body.innerHTML = '<div data-slot="dialog-popup"></div>';
    byId.get("find")!.run();
    expect(ctx.find).not.toHaveBeenCalled();
  });
});
