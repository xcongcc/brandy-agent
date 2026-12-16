import { describe, expect, it } from "vitest";

import { pruneSelection, workspaceChatKey } from "./session-selection";

describe("pruneSelection", () => {
  it("keeps only visible paths", () => {
    const selected = new Set(["a", "b"]);
    const next = pruneSelection(selected, ["a", undefined]);
    expect([...next]).toEqual(["a"]);
  });

  it("returns the same set when nothing changes", () => {
    const selected = new Set(["a"]);
    expect(pruneSelection(selected, ["a", "b"])).toBe(selected);
  });

  it("drops undeletable paths without a path", () => {
    const selected = new Set(["a"]);
    expect([...pruneSelection(selected, [undefined])]).toEqual([]);
  });
});

describe("workspaceChatKey", () => {
  const sessions = {
    s1: { key: "s1", cwd: "/a" },
    s2: { key: "s2", cwd: "/a" },
    s3: { key: "s3", cwd: "/b" },
  };

  it("keeps the active chat when it belongs to the workspace", () => {
    expect(workspaceChatKey(sessions, "s2", "/a")).toBe("s2");
  });

  it("shows the workspace's first open chat when the active chat is elsewhere", () => {
    expect(workspaceChatKey(sessions, "s3", "/a")).toBe("s1");
    expect(workspaceChatKey(sessions, null, "/b")).toBe("s3");
  });

  it("returns null for a workspace without open chats", () => {
    expect(workspaceChatKey(sessions, "s2", "/c")).toBeNull();
  });

  it("skips a dormant chat, which starts only when opened itself", () => {
    const restored = {
      d1: { key: "d1", cwd: "/a", status: "dormant" },
      s4: { key: "s4", cwd: "/a", status: "ready" },
      d2: { key: "d2", cwd: "/b", status: "dormant" },
    };
    expect(workspaceChatKey(restored, null, "/a")).toBe("s4");
    expect(workspaceChatKey(restored, null, "/b")).toBeNull();
  });
});
