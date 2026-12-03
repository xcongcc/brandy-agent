import { describe, expect, it } from "vitest";

import type { ExtensionDialog } from "./pi-types";
import { planCandidate } from "./plan-approval";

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
