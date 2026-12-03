import type { ChatSession } from "../store/session-reducer";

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
