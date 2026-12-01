import { cn } from "../lib/cn";
import { t } from "../lib/i18n";

const signInCommand = String.raw`$env:PI_CODING_AGENT_DIR="$env:USERPROFILE\.brandy-agent\agent"
pi auth login <provider>`;

export function LoginUnsupportedNote({ className }: { className?: string }) {
  return (
    <div className={cn("text-micro leading-4 text-faint", className)}>
      <p>
        {t(
          "In-app sign-in is not available on this version of Windows. Sign in from a terminal with brandy's profile.",
        )}
      </p>
      <pre className="my-1 whitespace-pre-wrap break-all font-mono text-subtle">
        <code>{signInCommand}</code>
      </pre>
      <p>
        {t(
          "Run these commands in PowerShell. Replace <provider> with the provider ID, then refresh the model list.",
        )}
      </p>
    </div>
  );
}
