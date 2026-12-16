import { t, type MessageKey } from "./i18n";

/**
 * Notices the bundled bridge sends in English (`companionNotice`, the plan
 * command, `thresholdFailedNotice`, `DELETE_NOTICES`, `SLIM_NOTICES`,
 * `GRANTS_DAMAGED`, and `REVIEW_NOTICES` in internal/bridge/bridge.ts),
 * matched exactly
 * and shown in the interface language. Any other notice text is shown as is.
 */
const exact = (text: string) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);

const NOTICES: [RegExp, MessageKey][] = [
  [/^The plan changed\. Review the latest plan\.$/, "The plan changed. Review the latest plan."],
  [/^Reopen this chat to apply companion (.+)$/s, "Reopen this chat to apply companion {name}"],
  [
    /^Compaction at the threshold could not start: (.+)$/s,
    "Compaction at the threshold could not start: {name}",
  ],
  [
    /^Companion (.+) changed; it applies again after the project's trust review$/s,
    "Companion {name} changed; it applies again after the project's trust review",
  ],
  ...(
    [
      "The plan review could not be read. Nothing was approved.",
      "Wait for the current run to finish before deleting messages.",
      "This message is not on the current branch.",
      "Only your messages and pi's replies can be deleted.",
      "This message is part of a compaction summary and can no longer be deleted.",
      "This message is already removed from the model context.",
      "This deletion can no longer be undone.",
      "A deleted message could not be told apart from another message, so both were left out of the request.",
      "Wait for the current run to finish before slimming the context.",
      "Nothing to slim before the turns you keep.",
      "brandy could not read the saved approvals, so none of them apply. Review them in Settings → Approvals.",
      "The review request could not be read. No review started.",
      "A review is already running in this chat.",
    ] satisfies MessageKey[]
  ).map((key): [RegExp, MessageKey] => [exact(key), key]),
];

export function localizeNotice(text: string): string {
  for (const [pattern, key] of NOTICES) {
    const match = pattern.exec(text);
    if (match) return match[1] === undefined ? t(key) : t(key, { name: match[1] });
  }
  return text;
}
