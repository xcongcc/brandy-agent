import { t, type MessageKey } from "./i18n";
import type { ThinkingOffResult } from "../mygo";

/** `ThinkingOffResult.status` values (`internal/piconf/thinkingoff.go`). */
export const THINKING_OFF = {
  ready: "ready",
  configured: "configured",
  unsupported: "unsupported",
  problem: "problem",
} as const;

const PROBLEMS: Record<string, MessageKey> = {
  invalid_url:
    "Enter a base URL that starts with http:// or https:// and has no user name or password.",
  missing_env: "The environment variable {name} is not set in brandy's environment.",
  command_value:
    "The key or a header runs a command, which brandy doesn't run. Turn thinking off in the provider's models.json entry instead.",
  key_host_changed:
    "This model uses a different host than its provider, so brandy doesn't send the provider's key to it.",
  invalid_key: "The API key contains characters that can't be sent.",
  bad_config: "A header in models.json is not valid. Fix it in models.json.",
  timeout: "The provider didn't answer in time.",
  network: "Couldn't reach the provider. Check the base URL and your network or proxy.",
  tls: "The provider's certificate isn't trusted.",
  redirect: "The provider redirected to another address. Use the final URL as the base URL.",
  unauthorized: "The provider rejected the key (HTTP {status}).",
  not_found: "The provider doesn't know this model or address (HTTP {status}).",
  http_error: "The provider returned HTTP {status}.",
  bad_response: "The provider's answer isn't a chat completion.",
};

/** The message for a `problem` result, with the provider's own words when it gave any. */
export function thinkingOffProblemText(result: ThinkingOffResult): string {
  const key = result.problem ? PROBLEMS[result.problem] : undefined;
  if (!key) return result.detail ?? "";
  const text = t(key, { status: result.httpStatus ?? "", name: result.detail ?? "" });
  return result.detail && result.problem !== "missing_env" ? `${text} ${result.detail}` : text;
}
