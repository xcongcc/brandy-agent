import { t } from "./i18n";

/**
 * Approval requests from the bridge. The select title is the marker line
 * followed by one line of JSON; the options are protocol values that the
 * dock shows translated. A select without the marker is an ordinary question.
 */
export const APPROVAL_MARKER = "brandy-agent:approval";

export type JudgeNote =
  | { status: "ask"; risk: "low" | "medium" | "high"; reason: string }
  | { status: "unavailable"; failure: "error" | "length" | "empty" | "invalid" }
  | { status: "timeout" }
  | { status: "no_model" }
  | { status: "too_long" };

export type ApprovalRequest = {
  tool: string;
  command?: string;
  path?: string;
  glob?: string;
  /** Why the Default rules ask (risk codes). */
  risks: string[];
  /** Why Auto asks without the AI check (floor codes); empty outside Auto. */
  floor: string[];
  /** What the AI check said, in Auto only. */
  judge?: JudgeNote;
};

const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

const optional = (value: unknown) => value === undefined || typeof value === "string";

const JUDGE_RISKS = new Set(["low", "medium", "high"]);
const JUDGE_FAILURES = new Set(["error", "length", "empty", "invalid"]);

/** A well-formed AI check note, or undefined; a malformed one is dropped. */
function judgeNoteOf(value: unknown): JudgeNote | undefined {
  if (!value || typeof value !== "object") return;
  const note = value as Record<string, unknown>;
  switch (note.status) {
    case "ask":
      return JUDGE_RISKS.has(note.risk as string) && typeof note.reason === "string"
        ? { status: "ask", risk: note.risk as "low" | "medium" | "high", reason: note.reason }
        : undefined;
    case "unavailable":
      return JUDGE_FAILURES.has(note.failure as string)
        ? {
            status: "unavailable",
            failure: note.failure as "error" | "length" | "empty" | "invalid",
          }
        : undefined;
    case "timeout":
    case "no_model":
    case "too_long":
      return { status: note.status };
    default:
      return;
  }
}

/** The structured request in a select title, or undefined for any other dialog. */
export function parseApprovalRequest(dialog: {
  method?: string;
  title?: string;
}): ApprovalRequest | undefined {
  if (dialog.method !== "select" || !dialog.title?.startsWith(`${APPROVAL_MARKER}\n`)) return;
  let value: any;
  try {
    value = JSON.parse(dialog.title.slice(APPROVAL_MARKER.length + 1));
  } catch {
    return;
  }
  if (!value || typeof value !== "object" || typeof value.tool !== "string") return;
  if (!strings(value.risks) || !strings(value.floor)) return;
  if (!optional(value.command) || !optional(value.path) || !optional(value.glob)) return;
  const judge = judgeNoteOf(value.judge);
  return {
    tool: value.tool,
    command: value.command,
    path: value.path,
    glob: value.glob,
    risks: value.risks,
    floor: value.floor,
    judge,
  };
}

/** The approval options as the bridge sends them, with their labels. */
export function approvalOptionLabel(option: string): string {
  switch (option) {
    case "Allow once":
      return t("Allow once");
    case "Allow for this session":
      return t("Allow for this session");
    case "Always allow":
      return t("Always allow in this project");
    case "Deny":
      return t("Deny");
    default:
      return option;
  }
}

export function riskLabel(code: string): string {
  switch (code) {
    case "outside_workspace":
      return t("The path is outside the project.");
    case "sensitive_path":
      return t("The path looks sensitive (credentials or secrets).");
    case "sensitive_glob":
      return t("The search pattern targets sensitive files.");
    case "agent_secret_search":
      return t("The search may reach pi's credential files.");
    case "credential_dir_search":
      return t("The search may reach credential folders.");
    case "outside_command":
      return t("The command reaches outside the project.");
    case "sensitive_command":
      return t("The command touches a sensitive file.");
    case "tool_may_modify":
      return t("The tool may change your environment.");
    case "destructive:privilege":
      return t("The command runs with elevated privileges.");
    case "destructive:recursive_removal":
      return t("The command removes files recursively.");
    case "destructive:destructive_git":
      return t("The Git command can discard work or rewrite the remote.");
    case "destructive:system":
      return t("The command shuts down the system or formats a disk.");
    case "destructive:raw_disk_write":
      return t("The command writes to a disk directly.");
    case "destructive:recursive_permission":
      return t("The command changes permissions recursively.");
    case "destructive:remote_script":
      return t("The command runs a downloaded script.");
    case "destructive:package_change":
      return t("The command installs, removes, or publishes packages.");
    case "destructive:package_install":
      return t("The command installs packages.");
    case "destructive:fork_bomb":
      return t("The command is a shell fork bomb.");
    case "destructive:option_runs_program":
      return t("The command runs a program named in one of its options.");
    default:
      return code;
  }
}

export function floorLabel(code: string): string {
  switch (code) {
    case "privilege":
      return t("elevated privileges");
    case "remote_script":
      return t("downloaded scripts");
    case "system":
      return t("system and disk commands");
    case "fork_bomb":
      return t("fork bombs");
    case "force_push":
      return t("force pushes");
    case "credential":
      return t("credentials and secrets");
    case "outside_write":
      return t("changes outside the project");
    default:
      return code;
  }
}

export function judgeRiskLabel(risk: string): string {
  if (risk === "low") return t("low risk");
  if (risk === "medium") return t("medium risk");
  if (risk === "high") return t("high risk");
  return risk;
}

/** The dialog's line about the AI check. The model's reason is shown separately. */
export function judgeNoteText(note: JudgeNote): string {
  switch (note.status) {
    case "ask":
      return t("The AI check left this to you ({risk}).", { risk: judgeRiskLabel(note.risk) });
    case "timeout":
      return t("AI check timed out.");
    case "no_model":
      return t("No model for the AI check.");
    case "too_long":
      return t("Too long for the AI check.");
    case "unavailable": {
      const reason =
        note.failure === "length"
          ? t("the answer was cut off")
          : note.failure === "empty"
            ? t("the answer was empty")
            : note.failure === "invalid"
              ? t("the answer was not in the expected format")
              : t("the provider returned an error");
      return t("AI check unavailable: {reason}.", { reason });
    }
    default:
      return t("AI check unavailable.");
  }
}

/** An Auto approval recorded in the session (custom entry `brandy-agent-approval`). */
export type ApprovalBadge = {
  toolCallId: string;
  reason: string;
  model: string;
  cached: boolean;
};

export const APPROVAL_ENTRY = "brandy-agent-approval";

/** Reads an approval entry's data, or undefined when it is not one. */
export function approvalBadgeOf(data: unknown): ApprovalBadge | undefined {
  if (!data || typeof data !== "object") return;
  const value = data as Record<string, unknown>;
  if (typeof value.toolCallId !== "string" || !value.toolCallId) return;
  return {
    toolCallId: value.toolCallId,
    reason: typeof value.reason === "string" ? value.reason : "",
    model: typeof value.model === "string" ? value.model : "",
    cached: value.cached === true,
  };
}
