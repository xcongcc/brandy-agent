import { describe, expect, it } from "vitest";

import type { AgentMessage } from "./pi-types";
import { findingPlace, reviewOutcomeOf, reviewRequestOf } from "./review";
import { buildTranscript } from "./transcript";

const ID = "0123456789abcdef0123456789abcdef";

describe("review rows", () => {
  it("reads the request details the bridge sends, without the diff", () => {
    expect(
      reviewRequestOf({
        id: ID,
        target: "branch",
        base: "main",
        branch: "feature",
        files: [
          { path: "a.ts", ranges: [], partial: true },
          { path: "b.ts", ranges: [] },
        ],
        omitted: ["c.ts"],
        omittedCount: 4,
        skipped: ["logo.bin"],
        skippedCount: 2,
        truncated: true,
        bytes: 1234,
      }),
    ).toEqual({
      reviewId: ID,
      target: "branch",
      base: "main",
      branch: "feature",
      files: 2,
      partial: 1,
      omittedCount: 4,
      skippedCount: 2,
      truncated: true,
    });
    for (const bad of [
      null,
      "x",
      [],
      { id: ID },
      { id: 1, target: "staged" },
      { id: ID, target: "all" },
    ]) {
      expect(reviewRequestOf(bad)).toBeNull();
    }
  });

  it("reads an outcome and drops malformed findings", () => {
    const outcome = reviewOutcomeOf({
      id: ID,
      status: "done",
      verdict: "request_changes",
      summary: "Bug.",
      findings: [
        { path: "a.ts", line: 3, endLine: 5, severity: "error", title: "T", body: "B" },
        { path: "a.ts", line: 0, severity: "error", title: "T", body: "B" },
        { path: "a.ts", line: 2, severity: "fatal", title: "T", body: "B" },
        "junk",
      ],
    });
    expect(outcome).toEqual({
      reviewId: ID,
      status: "done",
      verdict: "request_changes",
      summary: "Bug.",
      findings: [{ path: "a.ts", line: 3, endLine: 5, severity: "error", title: "T", body: "B" }],
      errors: [],
    });
    expect(findingPlace(outcome!.findings[0]!)).toBe("a.ts:3-5");
    // A done outcome without a verdict is not shown as approved.
    expect(reviewOutcomeOf({ id: ID, status: "done" })?.status).toBe("invalid");
    expect(reviewOutcomeOf({ id: ID, status: "invalid", errors: ["x", 3] })?.errors).toEqual(["x"]);
    expect(reviewOutcomeOf({ id: ID, status: "approved" })).toBeNull();
  });

  it("shows the request and the result as their own rows, never the model input", () => {
    const details = {
      id: ID,
      target: "staged",
      files: [{ path: "a.ts", ranges: [] }],
      omitted: [],
      omittedCount: 0,
      truncated: false,
    };
    const live = {
      role: "custom",
      customType: "brandy-agent-review",
      content: "Review the staged changes. <diff-x>…",
      display: true,
      details,
      timestamp: 2,
    } as AgentMessage;
    const items = buildTranscript(
      [
        {
          id: "r1",
          type: "custom_message",
          customType: "brandy-agent-review",
          message: "…",
          data: details,
        },
        { id: "r2", type: "message", message: live },
        {
          id: "r3",
          type: "custom",
          customType: "brandy-agent-review-result",
          data: { id: ID, status: "cancelled" },
        },
        {
          id: "r4",
          type: "custom",
          customType: "brandy-agent-review-result",
          data: { status: "done" },
        },
      ],
      null,
    );
    const request = {
      reviewId: ID,
      target: "staged",
      files: 1,
      partial: 0,
      omittedCount: 0,
      skippedCount: 0,
      truncated: false,
    };
    expect(items).toEqual([
      { kind: "review-request", id: "r1", review: request },
      { kind: "review-request", id: "r2", review: request },
      {
        kind: "review-result",
        id: "r3",
        result: { reviewId: ID, status: "cancelled", findings: [], errors: [] },
      },
    ]);
  });
});
