import { describe, expect, it } from "vitest";
import { composerPermission } from "./permission-mode";

const on = { active: true, detected: [], force: false };
const loading = (requestedMode?: "smart" | "auto" | "allow") => ({
  status: "loading",
  statuses: {},
  requestedMode,
});

describe("composerPermission", () => {
  it("shows the requested mode while a session starts, else the default", () => {
    expect(
      composerPermission({ session: loading("allow"), guard: on, defaultPolicy: "smart" }),
    ).toEqual({ mode: "allow", off: "disabled", editable: false });
    expect(
      composerPermission({ session: loading("smart"), guard: on, defaultPolicy: "allow" }).mode,
    ).toBe("smart");
    expect(composerPermission({ session: loading(), guard: on, defaultPolicy: "allow" }).mode).toBe(
      "allow",
    );
    expect(composerPermission({ session: loading(), guard: on, defaultPolicy: "ask" }).mode).toBe(
      "smart",
    );
  });

  it("prefers the mode the bridge reports", () => {
    const session = { ...loading("allow"), statuses: { "brandy-agent:guard": "smart" } };
    expect(composerPermission({ session, guard: on, defaultPolicy: "allow" }).mode).toBe("smart");
    expect(
      composerPermission({
        session: { ...session, status: "ready", appId: "a" },
        guard: on,
        defaultPolicy: "allow",
      }),
    ).toEqual({ mode: "smart", off: "disabled", editable: true });
  });

  it("reads Auto from the bridge, the request, and the default", () => {
    const ready = { status: "ready", appId: "a", statuses: { "brandy-agent:guard": "auto" } };
    expect(composerPermission({ session: ready, guard: on, defaultPolicy: "smart" })).toEqual({
      mode: "auto",
      off: "disabled",
      editable: true,
    });
    expect(
      composerPermission({ session: loading("auto"), guard: on, defaultPolicy: "smart" }).mode,
    ).toBe("auto");
    expect(composerPermission({ guard: on, defaultPolicy: "auto" }).mode).toBe("auto");
  });

  it("has no mode while built-in approvals are off", () => {
    const other = { active: false, detected: ["pi-guard"], force: false };
    expect(
      composerPermission({ session: loading("allow"), guard: other, defaultPolicy: "smart" }),
    ).toEqual({ mode: undefined, off: "other-guard", editable: false });
    expect(
      composerPermission({
        guard: { ...on, active: false },
        defaultPolicy: "smart",
        blankMode: "allow",
      }),
    ).toEqual({ mode: undefined, off: "disabled", editable: true });
  });

  it("shows the next chat's mode on the blank composer", () => {
    expect(composerPermission({ guard: on, defaultPolicy: "smart", blankMode: "allow" }).mode).toBe(
      "allow",
    );
    expect(composerPermission({ guard: on, defaultPolicy: "allow" }).mode).toBe("allow");
  });
});
