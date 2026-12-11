import type { ContextBreakdown } from "../mygo";
import type { MessageKey } from "./i18n";

/**
 * The pi system prompt sections a companion can leave out of its chats, in
 * the two groups the editor shows. The names are pi's section names; Go's
 * companions.HideSections and the bridge's HIDE_SECTIONS hold the same list.
 */
export const HIDE_GROUPS: {
  label: MessageKey;
  sections: { name: string; label: MessageKey }[];
}[] = [
  {
    label: "pi's built-in prompt",
    sections: [
      { name: "preamble", label: "Coding assistant introduction, or your SYSTEM.md" },
      { name: "tools", label: "Tool descriptions" },
      { name: "rules", label: "Usage guidelines" },
      { name: "docs", label: "pi documentation paths" },
    ],
  },
  {
    label: "Your and the project's content",
    sections: [
      { name: "addendum", label: "APPEND_SYSTEM.md" },
      { name: "project_context", label: "AGENTS.md files" },
      { name: "skills", label: "Skill list" },
    ],
  },
];

/** The context estimate without the sections the chat's companion hides. */
export function shownBreakdown(
  breakdown: ContextBreakdown,
  hide: readonly string[] | undefined,
): ContextBreakdown {
  const shown = { ...breakdown };
  for (const name of hide ?? []) {
    const tokens = breakdown.sections?.[name] ?? 0;
    const row =
      name === "tools"
        ? "tools"
        : name === "skills"
          ? "skills"
          : name === "project_context"
            ? "project"
            : "system";
    shown[row] = Math.max(0, shown[row] - tokens);
  }
  return shown;
}
