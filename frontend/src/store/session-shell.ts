import { useRef } from "react";
import { useShallow } from "zustand/react/shallow";

import type { LiveAssistant, ToolBlock } from "../lib/transcript";
import type { ChatSession } from "./session-reducer";
import { useChat } from "./chat";

/**
 * A session without its streaming message. A text or tool-argument delta
 * replaces only `live`, so a component that reads a shell renders again only
 * when something else about the session changes (#25, #301). Read `live`
 * through `useLive` in the component that shows it.
 */
export type SessionShell = Omit<ChatSession, "live">;

type Shells = {
  from: Record<string, ChatSession>;
  shells: Record<string, SessionShell>;
};

function sameExceptLive(a: ChatSession, b: ChatSession): boolean {
  let count = 0;
  for (const key in a) {
    count++;
    if (key !== "live" && a[key as keyof ChatSession] !== b[key as keyof ChatSession]) {
      return false;
    }
  }
  for (const _ in b) count--;
  return count === 0;
}

function shellOf(session: ChatSession): SessionShell {
  const { live: _, ...shell } = session;
  return shell;
}

function nextShells(prev: Shells | null, sessions: Record<string, ChatSession>): Shells {
  if (prev?.from === sessions) return prev;
  const shells: Record<string, SessionShell> = {};
  let changed = !prev || Object.keys(prev.shells).length !== Object.keys(sessions).length;
  for (const key in sessions) {
    const session = sessions[key]!;
    const before = prev?.from[key];
    const kept = prev?.shells[key];
    if (before && kept && (before === session || sameExceptLive(before, session))) {
      shells[key] = kept;
    } else {
      shells[key] = shellOf(session);
      changed = true;
    }
  }
  return { from: sessions, shells: changed ? shells : prev!.shells };
}

/**
 * The open sessions as shells, keyed like `sessions`. The record and each
 * shell keep their identity while only streaming output changes.
 */
export function useSessionShells(): Record<string, SessionShell> {
  const memo = useRef<Shells | null>(null);
  return useChat((state) => {
    memo.current = nextShells(memo.current, state.sessions);
    return memo.current.shells;
  });
}

/** The streaming message of the session `key`, or null. */
export function useLive(key: string | undefined): LiveAssistant | null {
  return useChat((state) => (key ? (state.sessions[key]?.live ?? null) : null));
}

const NO_TOOLS: ToolBlock[] = [];

/**
 * The tool calls of the session's streaming message. Text deltas copy the
 * other blocks by reference, so the array keeps its identity while only text
 * streams.
 */
export function useLiveTools(key: string | undefined): ToolBlock[] {
  return useChat(
    useShallow((state) => {
      const blocks = key ? state.sessions[key]?.live?.blocks : undefined;
      if (!blocks) return NO_TOOLS;
      const tools = blocks.filter((block): block is ToolBlock => block.kind === "tool");
      return tools.length ? tools : NO_TOOLS;
    }),
  );
}
