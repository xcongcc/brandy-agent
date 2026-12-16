import { useCallback, useEffect, useMemo, useState } from "react";

import type { PaletteAction } from "../components/CommandPalette";
import type { ReplyJumpRequest } from "../components/SessionTranscript";
import { api, insideShell } from "../lib/api";
import { isImeEnter } from "../lib/ime";
import type { Bootstrap, Palette } from "../lib/types";
import type { Info as TrustInfo } from "../mygo";
import { useChat } from "../store/chat";
import {
  paletteActions,
  runCommand,
  shortcutCommand,
  type CommandContext,
  type CommandDialog,
} from "./commands";

/** What the commands act on; App gathers it from its other hooks. */
export interface CommandWiringInput {
  boot: Bootstrap | null;
  activeKey: string | null;
  open: (dialog: CommandDialog) => void;
  newChat: () => Promise<void>;
  openProject: () => Promise<unknown>;
  toggleSidebar: () => void;
  toggleChanges: () => void;
  stop: () => void;
  compact: () => Promise<void>;
  compactFocus: () => void;
  slimContext: () => void;
  cloneBranch: () => Promise<void>;
  exportHtml: () => Promise<void>;
  revealSession: () => Promise<void>;
  choosePalette: (palette: Palette) => Promise<void>;
  reload: () => Promise<void>;
  previewTrust: (info: TrustInfo) => void;
}

/**
 * Connects the command table to the window: the native menu event, the
 * window keydown (the table's shortcuts and Esc), and the palette rows. It
 * owns the signals that find in chat and the reply jumps send to the
 * transcript.
 */
export function useCommandWiring({
  boot,
  activeKey,
  open,
  newChat,
  openProject,
  toggleSidebar,
  toggleChanges,
  stop,
  compact,
  compactFocus,
  slimContext,
  cloneBranch,
  exportHtml,
  revealSession,
  choosePalette,
  reload,
  previewTrust,
}: CommandWiringInput) {
  // Bumped to open find in chat or move focus back to it (the find command).
  const [findSignal, setFindSignal] = useState(0);
  // A new object for each Previous reply or Next reply command.
  const [replyJump, setReplyJump] = useState<ReplyJumpRequest | null>(null);

  const context = useMemo<CommandContext>(
    () => ({
      open,
      newChat: () => void newChat(),
      openProject: () => void openProject(),
      closeSession: () => {
        if (activeKey) void useChat.getState().close(activeKey);
      },
      toggleSidebar,
      toggleChanges,
      stop,
      compact: () => void compact(),
      compactFocus,
      slimContext,
      cloneBranch: () => void cloneBranch(),
      exportHtml: () => void exportHtml(),
      revealSession: () => void revealSession(),
      find: () => setFindSignal((n) => n + 1),
      replyJump: (direction) => setReplyJump({ direction }),
      choosePalette: (palette) => void choosePalette(palette),
      reload,
      previewTrust,
    }),
    [
      activeKey,
      choosePalette,
      cloneBranch,
      compact,
      compactFocus,
      exportHtml,
      newChat,
      open,
      openProject,
      previewTrust,
      reload,
      revealSession,
      slimContext,
      stop,
      toggleChanges,
      toggleSidebar,
    ],
  );
  const run = useCallback((command: string) => runCommand(command, context), [context]);

  useEffect(() => api.onMenuCommand((p) => run(p.command)), [run]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        if (e.defaultPrevented || isImeEnter({ nativeEvent: e })) return;
        if (
          document.querySelector(
            '[data-slot="dialog-popup"], [role="dialog"][aria-modal="true"], [role="menu"]',
          )
        )
          return;
        const session = useChat.getState().activeSession();
        if (session?.held) {
          e.preventDefault();
          useChat.getState().cancelHeld(session.key);
          return;
        }
        if (!session?.dialogs.length && session?.streaming) {
          e.preventDefault();
          stop();
        }
        return;
      }
      const command = shortcutCommand(e);
      if (!command) return;
      e.preventDefault();
      run(command);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [run, stop]);

  const actions = useMemo<PaletteAction[]>(
    () =>
      boot
        ? paletteActions(context, { loginSupported: boot.loginSupported, preview: !insideShell })
        : [],
    [boot, context],
  );

  return { actions, findSignal, replyJump };
}
