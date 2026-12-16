import type { ChatItem } from "./transcript";

/**
 * The rows where pi's replies start: the first assistant or tool row after a
 * user message or an approved plan, which both start a run. Rows between
 * replies (compaction, notes, background task notices, deleted messages) are
 * not stops and do not split a reply, so a reply that pi continues after an
 * automatic compaction is one stop. User messages are not stops: the prompt
 * sits right above the reply it starts, and stopping at both would double the
 * presses for each turn.
 */
export function replyStarts(items: readonly ChatItem[]): number[] {
  const starts: number[] = [];
  let inReply = false;
  items.forEach((item, index) => {
    if (item.kind === "user" || item.kind === "plan-approved") {
      inReply = false;
    } else if ((item.kind === "assistant" || item.kind === "tool") && !inReply) {
      inReply = true;
      starts.push(index);
    }
  });
  return starts;
}

/** Where a reply jump goes. `ordinal` counts from 1 among the loaded replies. */
export type ReplyJump =
  | { kind: "row"; index: number; ordinal: number }
  /** Back to the latest output, following it again; `ordinal` names the reply shown there, if any. */
  | { kind: "latest"; index?: number; ordinal?: number }
  /** No reply before the view, or the view already shows the latest output. */
  | { kind: "none" };

/** Offsets closer than this count as the same place (rounding, subpixel layout). */
const SLACK = 2;

/**
 * Chooses the target of a reply jump from the replies' top offsets in the
 * scroller (`starts`, in reply order), the scroll offset `top`, and the
 * largest offset the scroller can reach, `maxTop`.
 *
 * Previous goes to the start of the reply whose top is above the view's top:
 * from inside a reply, that is its own start. Next goes to the first reply
 * starting below the view's top. A reply the scroller cannot bring to the top
 * (it starts within the last screen), or no later reply at all, means the
 * latest output, where the transcript follows new output again; from there,
 * Next does nothing.
 */
export function replyJumpTarget(
  starts: readonly { index: number; start: number }[],
  top: number,
  maxTop: number,
  direction: 1 | -1,
): ReplyJump {
  if (direction === -1) {
    for (let i = starts.length - 1; i >= 0; i--) {
      if (starts[i]!.start < top - SLACK) {
        return { kind: "row", index: starts[i]!.index, ordinal: i + 1 };
      }
    }
    return { kind: "none" };
  }
  if (top >= maxTop - SLACK) return { kind: "none" };
  const next = starts.findIndex((reply) => reply.start > top + SLACK);
  if (next === -1) return { kind: "latest" };
  const reply = starts[next]!;
  if (reply.start >= maxTop - SLACK) {
    return { kind: "latest", index: reply.index, ordinal: next + 1 };
  }
  return { kind: "row", index: reply.index, ordinal: next + 1 };
}
