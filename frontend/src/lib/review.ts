/**
 * Review mode (ADR-044). Go reads the diff and starts the review through the
 * bridge (`Agent.StartReview`); the bridge records the request as a custom
 * message and the outcome as a custom entry. This module reads both from the
 * session, defensively: they come from the session file.
 */

/** Custom message that starts a review; its details describe the files. */
export const REVIEW_ENTRY = "brandy-agent-review";
/** Custom entry with a review's outcome. */
export const REVIEW_RESULT_ENTRY = "brandy-agent-review-result";
/** Status holding the id of the review in progress. */
export const REVIEW_STATUS = "brandy-agent:review";

export type ReviewTarget = "uncommitted" | "staged" | "branch";
export const REVIEW_TARGETS: readonly ReviewTarget[] = ["uncommitted", "staged", "branch"];

/** The review request row: what was reviewed. */
export type ReviewRequestView = {
  reviewId: string;
  target: ReviewTarget;
  base?: string;
  branch?: string;
  files: number;
  partial: number;
  omittedCount: number;
  /** Untracked files not shown because they are binary, special, or unreadable. */
  skippedCount: number;
  truncated: boolean;
};

export type ReviewFindingView = {
  path: string;
  line: number;
  endLine?: number;
  severity: "error" | "warning" | "info";
  title: string;
  body: string;
};

/** The review result row. */
export type ReviewOutcomeView = {
  reviewId: string;
  status: "done" | "invalid" | "missing" | "cancelled";
  verdict?: "approve" | "request_changes";
  summary?: string;
  findings: ReviewFindingView[];
  errors: string[];
};

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value : undefined;

const count = (value: unknown): number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;

/** The request row from the custom message's details, or null when they are not a review's. */
export function reviewRequestOf(details: unknown): ReviewRequestView | null {
  const d = record(details);
  if (!d || typeof d.id !== "string" || !REVIEW_TARGETS.includes(d.target as ReviewTarget)) {
    return null;
  }
  const files = Array.isArray(d.files) ? d.files : [];
  return {
    reviewId: d.id,
    target: d.target as ReviewTarget,
    base: text(d.base),
    branch: text(d.branch),
    files: files.length,
    partial: files.filter((file) => record(file)?.partial === true).length,
    omittedCount: count(d.omittedCount),
    skippedCount: count(d.skippedCount),
    truncated: d.truncated === true,
  };
}

const SEVERITIES = new Set(["error", "warning", "info"]);

/** The result row from the custom entry's data, or null when it is not a review outcome. */
export function reviewOutcomeOf(data: unknown): ReviewOutcomeView | null {
  const d = record(data);
  const statuses = ["done", "invalid", "missing", "cancelled"];
  if (!d || typeof d.id !== "string" || !statuses.includes(d.status as string)) return null;
  const findings: ReviewFindingView[] = [];
  for (const item of Array.isArray(d.findings) ? d.findings : []) {
    const f = record(item);
    if (!f || typeof f.path !== "string" || !SEVERITIES.has(f.severity as string)) continue;
    const line = count(f.line);
    if (line < 1) continue;
    const endLine = count(f.endLine);
    findings.push({
      path: f.path,
      line,
      ...(endLine > line ? { endLine } : {}),
      severity: f.severity as ReviewFindingView["severity"],
      title: typeof f.title === "string" ? f.title : "",
      body: typeof f.body === "string" ? f.body : "",
    });
  }
  const verdict =
    d.verdict === "approve" || d.verdict === "request_changes" ? d.verdict : undefined;
  return {
    reviewId: d.id,
    status: d.status === "done" && !verdict ? "invalid" : (d.status as ReviewOutcomeView["status"]),
    verdict,
    summary: text(d.summary),
    findings,
    errors: Array.isArray(d.errors)
      ? d.errors.filter((e): e is string => typeof e === "string")
      : [],
  };
}

/** `path:line` or `path:line-end`. */
export function findingPlace(finding: ReviewFindingView): string {
  return finding.endLine
    ? `${finding.path}:${finding.line}-${finding.endLine}`
    : `${finding.path}:${finding.line}`;
}
