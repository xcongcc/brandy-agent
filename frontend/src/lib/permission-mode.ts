import { permissionModeOf, type PermissionPolicy } from "./types";

/** Why a session has no permission mode: built-in approvals are off. */
export type PermissionOff = "disabled" | "other-guard";

/**
 * What the composer's permission chip shows. A live session shows the mode
 * its bridge reports. While a session starts, it shows the mode the chat was
 * started with, or the default. The blank composer shows the mode the next
 * new chat starts with. No mode means built-in approvals are off.
 */
export function composerPermission(input: {
  session?: {
    status: string;
    appId?: string;
    statuses: Record<string, string>;
    requestedMode?: PermissionPolicy;
  };
  guard: { active: boolean; detected: string[]; force: boolean };
  defaultPolicy: string;
  blankMode?: PermissionPolicy;
}): { mode?: PermissionPolicy; off: PermissionOff; editable: boolean } {
  const { session, guard, blankMode } = input;
  const defaultMode = permissionModeOf(input.defaultPolicy) ?? "smart";
  const off: PermissionOff = guard.detected.length > 0 && !guard.force ? "other-guard" : "disabled";
  if (!session) {
    return { mode: guard.active ? (blankMode ?? defaultMode) : undefined, off, editable: true };
  }
  const reported = permissionModeOf(session.statuses["brandy-agent:guard"]);
  if (session.status === "loading" && !reported) {
    return {
      mode: guard.active ? (session.requestedMode ?? defaultMode) : undefined,
      off,
      editable: false,
    };
  }
  return {
    mode: reported,
    off,
    editable: Boolean(session.appId && reported && session.status === "ready"),
  };
}
