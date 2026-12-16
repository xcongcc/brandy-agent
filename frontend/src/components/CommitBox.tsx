import { GitCommitHorizontal, Loader2 } from "lucide-react";
import { useId, useRef, useState } from "react";

import { api } from "../lib/api";
import { t } from "../lib/i18n";
import { isImeEnter } from "../lib/ime";
import { formatShortcut, matchesShortcut } from "../lib/platform";
import { toast } from "../lib/toast";
import { Button } from "./ui/button";
import { Textarea } from "./ui/field";

const SUBMIT = "Mod+Enter";

/**
 * Commits the index as it stands (ADR-042). The message is required; Go
 * refuses an empty index, a conflict, an operation in progress, and a
 * configuration that signs commits. Hooks do not run.
 */
export function CommitBox({
  workspace,
  stagedCount,
  onCommitted,
}: {
  workspace: string;
  /** Files with staged changes. */
  stagedCount: number;
  onCommitted: () => void;
}) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const hintId = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const ready = message.trim() !== "" && stagedCount > 0 && !busy;

  const commit = async () => {
    if (!ready) return;
    // Commit is disabled from here on, so focus waits in the field.
    field.current?.focus();
    setBusy(true);
    try {
      const result = await api.gitCommit(workspace, message);
      setMessage("");
      toast.success(t("Committed {hash}", { hash: result.hash }), {
        description: result.subject,
      });
      onCommitted();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const hint =
    stagedCount === 0
      ? t("Stage changes to commit them.")
      : stagedCount === 1
        ? t("1 file staged. {shortcut} commits.", { shortcut: formatShortcut(SUBMIT) })
        : t("{count} files staged. {shortcut} commits.", {
            count: stagedCount,
            shortcut: formatShortcut(SUBMIT),
          });

  return (
    <div data-slot="commit-box" className="space-y-1.5 border-t border-border/60 p-2">
      <Textarea
        ref={field}
        rows={2}
        value={message}
        readOnly={busy}
        aria-label={t("Commit message")}
        aria-describedby={hintId}
        placeholder={t("Commit message")}
        className="max-h-40 resize-y text-label"
        onChange={(e) => setMessage(e.target.value)}
        onKeyDown={(e) => {
          if (matchesShortcut(e.nativeEvent, SUBMIT) && !isImeEnter(e)) {
            e.preventDefault();
            void commit();
          }
        }}
      />
      <div className="flex items-start gap-2">
        <p id={hintId} className="min-w-0 flex-1 text-micro leading-4 text-faint">
          {hint} {t("Hooks and commit signing do not run.")}
        </p>
        <Button size="sm" variant="primary" disabled={!ready} onClick={() => void commit()}>
          {busy ? (
            <Loader2 size={12} className="animate-spin" />
          ) : (
            <GitCommitHorizontal size={12} />
          )}
          {t("Commit")}
        </Button>
      </div>
    </div>
  );
}
