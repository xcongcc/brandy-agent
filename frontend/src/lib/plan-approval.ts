import type { Entry } from "../mygo";
import { LIVE_ENTRY_PREFIX, type ChatSession } from "../store/session-reducer";

/** Status that is "plan" while the bridge's plan mode is on. */
export const PLAN_STATUS = "brandy-agent:plan";
/** Status holding the entry id of the plan reply the bridge offers for approval. */
export const PLAN_CANDIDATE_STATUS = "brandy-agent:plan-candidate";
/** Custom message the bridge saves when the user approves a plan. */
export const PLAN_EXECUTE_ENTRY = "brandy-agent-plan-execute";

type PlanSession = Pick<
  ChatSession,
  | "appId"
  | "status"
  | "replacement"
  | "statuses"
  | "streaming"
  | "submitting"
  | "compacting"
  | "retry"
  | "dialogs"
  | "queues"
>;

/**
 * The entry id of the plan reply to offer for approval, or null. The bridge
 * decides which reply is the plan (`planReply` in internal/bridge/bridge.ts);
 * the page only adds that the session is idle and nothing else waits for the
 * user: no run, queued message, retry, compaction, or extension dialog.
 */
export function planCandidate(session: PlanSession | null | undefined): string | null {
  if (!session?.appId || session.status !== "ready" || session.replacement) return null;
  if (session.statuses[PLAN_STATUS] !== "plan") return null;
  const id = session.statuses[PLAN_CANDIDATE_STATUS];
  if (!id) return null;
  if (session.streaming || session.submitting || session.compacting || session.retry) return null;
  if (session.dialogs.length > 0) return null;
  if (session.queues.steering.length > 0 || session.queues.followUp.length > 0) return null;
  return id;
}

/** What the user changed in plan review; an absent field means no change. */
export type PlanReview = { plan?: string; notes?: string };

type ReviewEntry = Pick<Entry, "id" | "type"> & { message?: unknown };

/**
 * The Markdown of the plan reply the bridge offers, to start the plan review
 * from: the text of the last message entry when it is that reply. The bridge
 * offers only the last message on the branch (`planReply`), so a reply the
 * page added before reading the file again (a `live-` id) is that reply too.
 * Null when the last message is not a finished assistant reply with text.
 */
export function planText(entries: readonly ReviewEntry[], entryId: string): string | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!;
    if (entry.type !== "message") continue;
    if (entry.id !== entryId && !entry.id.startsWith(LIVE_ENTRY_PREFIX)) return null;
    const msg = entry.message as { role?: string; content?: unknown } | undefined;
    if (msg?.role !== "assistant" || !Array.isArray(msg.content)) return null;
    const text = (msg.content as { type?: string; text?: unknown }[])
      .filter((block) => block?.type === "text" && typeof block.text === "string")
      .map((block) => block.text as string)
      .join("\n\n")
      .trim();
    return text || null;
  }
  return null;
}

/**
 * The review to send: the edited plan only when it differs from the offered
 * text, and the notes only when they are not blank. Both absent means a
 * plain approval, exactly as without the review.
 */
export function planReview(original: string, edited: string, notes: string): PlanReview {
  const review: PlanReview = {};
  const plan = edited.replace(/\r\n?/g, "\n").trim();
  if (plan !== original.replace(/\r\n?/g, "\n").trim()) review.plan = plan;
  if (notes.trim()) review.notes = notes.trim();
  return review;
}

/** The bridge command that approves `entryId`, with the review when it changes anything. */
export function approveCommand(entryId: string, review: PlanReview = {}): string {
  const base = `/brandy-agent-plan approve ${entryId}`;
  return review.plan || review.notes ? `${base} ${JSON.stringify(review)}` : base;
}
