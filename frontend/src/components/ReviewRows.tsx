import { CircleAlert, ScanSearch } from "lucide-react";

import { Marker, MarkerContent, MarkerIcon } from "@/components/ui/marker";
import { t, type MessageKey } from "../lib/i18n";
import { findingPlace, type ReviewFindingView, type ReviewTarget } from "../lib/review";
import type { ChatItem } from "../lib/transcript";
import { StatusPill, type PillTone } from "./ui/status-pill";

const TARGET_LABELS: Record<ReviewTarget, MessageKey> = {
  uncommitted: "Uncommitted changes",
  staged: "Staged changes",
  branch: "Branch changes",
};

const SEVERITY: Record<ReviewFindingView["severity"], { label: MessageKey; tone: PillTone }> = {
  error: { label: "Must fix", tone: "danger" },
  warning: { label: "Should fix", tone: "warning" },
  info: { label: "Note", tone: "neutral" },
};

/** What a review looks at: the target, and the base of a branch review. */
export function reviewTargetText(target: ReviewTarget, base?: string): string {
  const label = t(TARGET_LABELS[target]);
  return target === "branch" && base ? t("{label} since {base}", { label, base }) : label;
}

/**
 * The separator for a review request (ADR-044). The model got the diff and
 * the instructions; the row names what was reviewed and what the size limit
 * left out.
 */
export function ReviewRequestRow({
  item,
}: {
  item: Extract<ChatItem, { kind: "review-request" }>;
}) {
  const { review } = item;
  const files = review.files === 1 ? t("1 file") : t("{count} files", { count: review.files });
  return (
    <div className="my-5" data-review-request>
      <Marker variant="separator">
        <MarkerIcon className="text-brand">
          <ScanSearch size={13} />
        </MarkerIcon>
        <MarkerContent className="text-label leading-5">
          {t("Review requested: {target} · {files}", {
            target: reviewTargetText(review.target, review.base),
            files,
          })}
        </MarkerContent>
      </Marker>
      {review.truncated ? (
        <p className="mt-1 text-center text-micro text-warning">
          {review.omittedCount > 0
            ? t(
                "The diff was too large: {count} more files were left out, and pi was told the review covers part of the change.",
                { count: review.omittedCount },
              )
            : t(
                "The diff was too large and was cut short; pi was told the review covers part of the change.",
              )}
        </p>
      ) : null}
      {review.skippedCount > 0 ? (
        <p className="mt-1 text-center text-micro text-subtle">
          {review.skippedCount === 1
            ? t("1 untracked file is not shown: it is binary, not a regular file, or unreadable.")
            : t(
                "{count} untracked files are not shown: they are binary, not regular files, or unreadable.",
                { count: review.skippedCount },
              )}
        </p>
      ) : null}
    </div>
  );
}

const STATUS_TEXT: Record<"invalid" | "missing" | "cancelled", MessageKey> = {
  invalid: "pi's verdict did not match the reviewed changes, so brandy did not accept it.",
  missing: "The review ended without a verdict.",
  cancelled: "The review was cancelled.",
};

/** A review's outcome: the verdict and findings, or why there is none. */
export function ReviewResultRow({ item }: { item: Extract<ChatItem, { kind: "review-result" }> }) {
  const { result } = item;
  if (result.status !== "done" || !result.verdict) {
    const status = result.status === "done" ? "invalid" : result.status;
    return (
      <section
        aria-label={t("Review result")}
        data-review-result={status}
        className="my-5 rounded-lg border border-border bg-surface-2/40 px-3 py-2"
      >
        <div className="flex items-center gap-2 text-label text-subtle">
          <CircleAlert
            size={13}
            className={status === "cancelled" ? "text-faint" : "text-danger"}
          />
          <span>{t(STATUS_TEXT[status])}</span>
        </div>
        {result.errors.length > 0 ? (
          <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-micro text-faint">
            {result.errors.map((error, index) => (
              <li key={index} className="break-words">
                {error}
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    );
  }
  const approved = result.verdict === "approve";
  return (
    <section
      aria-label={t("Review result")}
      data-review-result={result.verdict}
      className="my-5 rounded-lg border border-border bg-surface-2/40 px-3 py-2.5"
    >
      <div className="flex flex-wrap items-center gap-2">
        <StatusPill tone={approved ? "success" : "warning"}>
          {approved ? t("Approved") : t("Changes requested")}
        </StatusPill>
        <span className="text-micro text-faint">
          {result.findings.length === 1
            ? t("1 finding")
            : t("{count} findings", { count: result.findings.length })}
        </span>
      </div>
      {result.summary ? (
        <p className="mt-2 whitespace-pre-wrap break-words text-label leading-5 text-fg">
          {result.summary}
        </p>
      ) : null}
      {result.findings.length > 0 ? (
        <ol className="mt-2 flex flex-col gap-2" aria-label={t("Findings")}>
          {result.findings.map((finding, index) => (
            <li key={index} className="rounded-md border border-border/70 bg-surface px-2.5 py-2">
              <div className="flex flex-wrap items-center gap-2">
                <StatusPill tone={SEVERITY[finding.severity].tone} dot={false} className="h-5">
                  {t(SEVERITY[finding.severity].label)}
                </StatusPill>
                <code className="min-w-0 break-all font-mono text-micro text-subtle">
                  {findingPlace(finding)}
                </code>
              </div>
              {finding.title ? (
                <p className="mt-1 break-words text-label font-medium text-fg">{finding.title}</p>
              ) : null}
              {finding.body ? (
                <p className="mt-0.5 whitespace-pre-wrap break-words text-label leading-5 text-subtle">
                  {finding.body}
                </p>
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}
