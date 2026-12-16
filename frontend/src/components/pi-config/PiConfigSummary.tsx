import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Check, FolderOpen, RefreshCw } from "lucide-react";

import { api } from "../../lib/api";
import { t } from "../../lib/i18n";
import type { Snapshot } from "../../mygo";

/** What brandy loaded from pi, with the button that accepts it as the confirmed configuration. */
export function PiConfigReview({
  snapshot,
  busy,
  onConfirm,
}: {
  snapshot: Snapshot;
  busy: boolean;
  onConfirm: () => void;
}) {
  return (
    <div className="mb-5 rounded-lg border border-brand/30 bg-brand-soft/40 px-3 py-2.5">
      <p className="text-label leading-5 text-fg">
        {t("brandy loaded these resources from pi. Confirm the list, or change it below.")}
      </p>
      <p className="mt-0.5 text-micro text-subtle">
        {t("Skills")} {snapshot.skills.filter((s) => s.active).length} · {t("Extensions")}{" "}
        {snapshot.extensions.filter((s) => s.active).length} · {t("Providers")}{" "}
        {snapshot.providers.length} · {t("Packages")}{" "}
        {snapshot.packages.filter((p) => p.active).length}
        {snapshot.mcp.length
          ? ` · ${t("MCP servers")} ${
              snapshot.mcp.filter((s) => s.enabled && (s.source !== "project" || snapshot.trusted))
                .length
            }`
          : ""}
      </p>
      <p className="mt-0.5 text-micro leading-4 text-subtle">
        {snapshot.defaults.provider || snapshot.defaults.model
          ? t("Default model: {model}", {
              model: [snapshot.defaults.provider, snapshot.defaults.model]
                .filter(Boolean)
                .join("/"),
            })
          : t("pi chooses the startup model automatically.")}
      </p>
      <Button size="sm" variant="brand" className="mt-2" disabled={busy} onClick={onConfirm}>
        <Check size={12} />
        {t("Use this configuration")}
      </Button>
    </div>
  );
}

/** pi's agent folder and the files brandy writes, with Refresh, Reveal, and pi's warnings. */
export function PiConfigFiles({
  snapshot,
  workspace,
  refreshing,
  onRefresh,
}: {
  snapshot: Snapshot;
  workspace?: string;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  return (
    <>
      <div className="mb-5 rounded-lg border border-border bg-canvas px-3 py-2">
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 break-all font-mono text-micro text-subtle">
            {snapshot.agentDir}
          </span>
          <button
            type="button"
            onClick={onRefresh}
            disabled={refreshing}
            aria-label={t("Refresh pi configuration")}
            className="flex shrink-0 items-center gap-1 text-micro text-subtle hover:text-fg disabled:opacity-40"
          >
            <RefreshCw size={11} className={refreshing ? "animate-spin" : ""} />
            {t("Refresh")}
          </button>
          <Tooltip>
            <TooltipTrigger
              onClick={() => void api.reveal(snapshot.agentDir).catch(() => {})}
              aria-label={t("Reveal pi config folder")}
              className="flex size-6 shrink-0 items-center justify-center rounded-md text-faint hover:bg-surface-2 hover:text-fg"
            >
              <FolderOpen size={11} />
            </TooltipTrigger>
            <TooltipContent>{t("Reveal pi config folder")}</TooltipContent>
          </Tooltip>
        </div>
        <p className="mt-1 text-micro leading-4 text-faint">
          {t("brandy writes these files directly and does not copy them.")}
        </p>
        <div className="mt-1 space-y-0.5 font-mono text-micro text-faint">
          <div className="truncate">{snapshot.agentDir}/settings.json</div>
          <div className="truncate">{snapshot.agentDir}/models.json</div>
          <div className="truncate">{snapshot.agentDir}/mcp.json</div>
          {workspace ? <div className="truncate">{workspace}/.pi/settings.json</div> : null}
          {workspace ? <div className="truncate">{workspace}/.pi/mcp.json</div> : null}
        </div>
      </div>

      {snapshot.warnings?.length ? (
        <ul className="mb-5 space-y-1 rounded-lg border border-warning/25 bg-warning/5 px-3 py-2 text-micro leading-4 text-warning">
          {snapshot.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      ) : null}
    </>
  );
}
