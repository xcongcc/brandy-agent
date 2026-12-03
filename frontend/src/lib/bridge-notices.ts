import { t, type MessageKey } from "./i18n";

/**
 * Notices the bundled bridge sends in English (`companionNotice` in
 * internal/bridge/bridge.ts), matched exactly and shown in the interface
 * language. Any other notice text is shown as is.
 */
const NOTICES: [RegExp, MessageKey][] = [
  [/^Reopen this chat to apply companion (.+)$/s, "Reopen this chat to apply companion {name}"],
  [
    /^Companion (.+) changed; it applies again after the project's trust review$/s,
    "Companion {name} changed; it applies again after the project's trust review",
  ],
];

export function localizeNotice(text: string): string {
  for (const [pattern, key] of NOTICES) {
    const match = pattern.exec(text);
    if (match) return t(key, { name: match[1]! });
  }
  return text;
}
