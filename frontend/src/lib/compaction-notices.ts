import { t } from "./i18n";

/**
 * The bridge's status while it compacts at brandy's threshold (ADR-038,
 * COMPACTION_STATUS in internal/bridge/bridge.ts); the value is the
 * threshold in percent.
 */
export const COMPACTION_STATUS = "brandy-agent:compaction";

/**
 * The error the session shows for a compaction that pi ended with
 * aborted:true and no errorMessage: after abort, abortCompaction, or an
 * extension's cancel.
 */
export const COMPACTION_ABORTED = "compaction aborted";

/**
 * A compaction outcome in the interface language. `compactAgain` is false
 * when compacting now cannot help: pi found nothing to compact or the
 * context is already compacted.
 */
export type CompactionNotice = { text: string; compactAgain: boolean };

/**
 * pi's compaction_end errorMessage texts and the error compaction_end's
 * aborted flag stands for (pi 1.6 and 1.7, agent-session.js compact and
 * _runAutoCompaction). Details from pi or the provider stay as they are;
 * unknown texts are shown unchanged.
 */
const NOTICES: [RegExp, (m: RegExpExecArray) => CompactionNotice][] = [
  [
    /^Compaction failed: Nothing to compact \(session too small\)$/,
    () => ({
      text: t(
        "Nothing to compact yet: the conversation is too short. If one message is too large for the model, start a new chat without it or switch to a model with a larger context window.",
      ),
      compactAgain: false,
    }),
  ],
  [
    /^Compaction failed: Already compacted$/,
    () => ({
      text: t(
        "The context is already compacted. Send a message to continue, or switch to a model with a larger context window.",
      ),
      compactAgain: false,
    }),
  ],
  [
    /^Context overflow recovery failed after one compact-and-retry attempt\./,
    () => ({
      text: t(
        "The conversation is still too long for the model after pi compacted it and tried again. Compact again, start a new chat, or switch to a model with a larger context window. For a custom model, check its context window in Settings → Models and providers.",
      ),
      compactAgain: true,
    }),
  ],
  [
    /^Truncated response recovery failed after one compact-and-retry attempt\.$/,
    () => ({
      text: t(
        "The reply was cut off again after pi compacted the context and tried again. Lower the model's maximum output or switch to a model with a larger context window.",
      ),
      compactAgain: true,
    }),
  ],
  [
    /^Context overflow recovery failed: (.+)$/s,
    (m) => ({
      text: t("The context overflowed and pi could not compact it: {reason}", { reason: m[1]! }),
      compactAgain: true,
    }),
  ],
  [
    /^Auto-compaction failed: (.+)$/s,
    (m) => ({
      text: t("Automatic compaction failed: {reason}", { reason: m[1]! }),
      compactAgain: true,
    }),
  ],
  [
    /^Compaction failed: (.+)$/s,
    (m) => ({
      text: t("Compaction failed: {reason}", { reason: m[1]! }),
      compactAgain: true,
    }),
  ],
];

export function compactionNotice(text: string): CompactionNotice {
  if (text === COMPACTION_ABORTED) {
    return { text: t("Compaction stopped. The context did not change."), compactAgain: true };
  }
  for (const [pattern, render] of NOTICES) {
    const match = pattern.exec(text);
    if (match) return render(match);
  }
  return { text, compactAgain: true };
}

/**
 * What pi's compaction_start reason means, for the row shown while pi
 * compacts; "" when the reason is not known, for example in a chat opened
 * while pi was compacting.
 */
export function compactionReasonText(reason: string | undefined): string {
  switch (reason) {
    case "manual":
      return t("Compacting the context as requested");
    case "threshold":
      return t("The context reached the compaction threshold; pi is compacting it");
    case "overflow":
      return t(
        "The last request did not fit in the context window; pi is compacting and will try again",
      );
    case undefined:
    case "":
      return "";
    default:
      return reason;
  }
}
