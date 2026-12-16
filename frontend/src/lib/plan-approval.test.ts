import { describe, expect, it } from "vitest";

import type { ExtensionDialog } from "./pi-types";
import { approveCommand, planCandidate, planReview, planText } from "./plan-approval";

const offered = {
  appId: "s1",
  status: "ready" as const,
  statuses: { "brandy-agent:plan": "plan", "brandy-agent:plan-candidate": "a1" },
  streaming: false,
  compacting: false,
  dialogs: [] as ExtensionDialog[],
  queues: { steering: [] as string[], followUp: [] as string[] },
};

describe("planCandidate", () => {
  it("offers the reply the bridge published while the session is idle", () => {
    expect(planCandidate(offered)).toBe("a1");
  });

  it("offers nothing without plan mode or a published reply", () => {
    expect(planCandidate(null)).toBeNull();
    expect(
      planCandidate({ ...offered, statuses: { "brandy-agent:plan-candidate": "a1" } }),
    ).toBeNull();
    expect(planCandidate({ ...offered, statuses: { "brandy-agent:plan": "plan" } })).toBeNull();
    // An installed /plan command never sets the bridge's status.
    expect(planCandidate({ ...offered, statuses: { plan: "on" } })).toBeNull();
  });

  it("offers nothing while something else runs or waits for the user", () => {
    const dialog: ExtensionDialog = {
      type: "extension_ui_request",
      id: "d1",
      method: "confirm",
      title: "Allow?",
    };
    for (const session of [
      { ...offered, streaming: true },
      { ...offered, submitting: true },
      { ...offered, compacting: true },
      { ...offered, retry: { attempt: 1, maxAttempts: 3, retryAt: 1 } },
      { ...offered, dialogs: [dialog] },
      { ...offered, queues: { steering: ["also do b"], followUp: [] } },
      { ...offered, queues: { steering: [], followUp: ["then c"] } },
      { ...offered, status: "loading" as const },
      { ...offered, appId: undefined },
      { ...offered, replacement: {} },
    ]) {
      expect(planCandidate(session)).toBeNull();
    }
  });
});

describe("plan review", () => {
  const msg = (id: string, role: string, content: unknown) => ({
    id,
    type: "message",
    message: { role, content },
  });

  it("starts from the text of the offered reply", () => {
    const reply = msg("a1", "assistant", [
      { type: "thinking", thinking: "hmm" },
      { type: "text", text: "1. Change a.ts" },
      { type: "text", text: "2. Test it\n" },
    ]);
    expect(planText([msg("u1", "user", "plan"), reply], "a1")).toBe("1. Change a.ts\n\n2. Test it");
    // The reply the page added before reading the file again is the last message.
    expect(planText([{ ...reply, id: "live-1-0" }], "a1")).toBe("1. Change a.ts\n\n2. Test it");
    // Entries after the reply that are not messages do not matter.
    expect(planText([reply, { id: "c1", type: "custom" }], "a1")).toBe(
      "1. Change a.ts\n\n2. Test it",
    );
  });

  it("has no text when the last message is not the offered reply", () => {
    const reply = msg("a1", "assistant", [{ type: "text", text: "plan" }]);
    expect(planText([reply, msg("u2", "user", "more")], "a1")).toBeNull();
    expect(planText([msg("a2", "assistant", [{ type: "text", text: "x" }])], "a1")).toBeNull();
    expect(planText([msg("a1", "assistant", [{ type: "text", text: "  " }])], "a1")).toBeNull();
    expect(planText([], "a1")).toBeNull();
  });

  it("sends only what changed", () => {
    expect(planReview("1. a\n2. b", "1. a\r\n2. b\n", "  ")).toEqual({});
    expect(planReview("1. a", " 1. b ", "")).toEqual({ plan: "1. b" });
    expect(planReview("1. a", "1. a", " keep it \n")).toEqual({ notes: "keep it" });
  });

  it("builds the approve command, plain without changes", () => {
    expect(approveCommand("a1")).toBe("/brandy-agent-plan approve a1");
    expect(approveCommand("a1", {})).toBe("/brandy-agent-plan approve a1");
    const review = { plan: '1.\n"x" 中文', notes: "n" };
    const command = approveCommand("a1", review);
    expect(command).toBe(`/brandy-agent-plan approve a1 ${JSON.stringify(review)}`);
    // One line: pi passes the rest of the line to the bridge as is.
    expect(command).not.toContain("\n");
  });
});
