import { SectionLabel } from "@/components/ui/section-label";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Trash2 } from "lucide-react";
import { useRef } from "react";

import { api } from "../../lib/api";
import { t } from "../../lib/i18n";
import { toast } from "../../lib/toast";
import type { Package } from "../../mygo";
import { ConfirmDialog } from "../ConfirmDialog";
import { PathForm } from "./PathForm";
import { InactiveBadge, SourceBadge } from "./ResourceList";
import { useRemoval } from "./use-removal";
import type { PiConfigActions } from "./use-pi-config";

/** pi's package list in settings.json, under Extensions. */
export function PiPackages({
  packages,
  source,
  onSource,
  actions: { busy, run, reloadAndConfirm },
}: {
  packages: Package[];
  source: string;
  onSource: (source: string) => void;
  actions: PiConfigActions;
}) {
  const heading = useRef<HTMLDivElement>(null);
  const removal = useRemoval<string>(heading);

  const add = async () => {
    const trimmed = source.trim();
    if (!trimmed) return;
    await run(async () => {
      await api.piConfigAddPackage(trimmed);
      onSource("");
      await reloadAndConfirm();
      toast.success(t("Package added"));
    });
  };

  const remove = async () => {
    const target = removal.target;
    if (!target) return;
    await run(async () => {
      await api.piConfigRemovePackage(target);
      try {
        await reloadAndConfirm();
      } finally {
        removal.clear();
      }
      toast.success(t("Package removed"));
    });
  };

  return (
    <div className="mt-4 border-t border-border pt-3">
      <div ref={heading} tabIndex={-1} aria-label={t("Pi packages")}>
        <SectionLabel>{t("Pi packages")}</SectionLabel>
      </div>
      <PathForm
        value={source}
        onChange={onSource}
        label={t("Package source")}
        placeholder="npm:pi-web-access"
        button={t("Add package")}
        busy={busy}
        onAdd={() => void add()}
      />
      <p className="mt-1.5 text-micro leading-4 text-faint">
        {t("Examples: npm:pi-web-access, git:github.com/user/repo, or a local path.")}
      </p>
      {packages.length ? (
        <ul className="mt-2 space-y-1">
          {packages.map((pkg) => (
            <li
              key={`${pkg.project}:${pkg.source}`}
              className="flex items-center gap-2 rounded-md bg-surface-2/40 px-2.5 py-1.5"
            >
              <span className="min-w-0 flex-1 truncate font-mono text-micro text-subtle">
                {pkg.source}
              </span>
              <SourceBadge source={pkg.project ? "project" : "user"} />
              {!pkg.active ? <InactiveBadge /> : null}
              {!pkg.project ? (
                <Tooltip>
                  <TooltipTrigger
                    onClick={(event) => removal.ask(pkg.source, event.currentTarget)}
                    className="flex size-6 shrink-0 items-center justify-center rounded-md text-faint hover:bg-danger/10 hover:text-danger"
                    aria-label={t("Remove {name}", { name: pkg.source })}
                  >
                    <Trash2 size={11} />
                  </TooltipTrigger>
                  <TooltipContent>{t("Remove package")}</TooltipContent>
                </Tooltip>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-label text-faint">{t("No packages configured.")}</p>
      )}
      <ConfirmDialog
        open={removal.target !== null}
        onOpenChange={(next) => !next && removal.clear()}
        title={t("Remove package")}
        message={t("Remove {source} from pi's package list? Installed files stay on disk.", {
          source: removal.target ?? "",
        })}
        confirmLabel={t("Remove")}
        danger
        busy={busy}
        finalFocus={removal.finalFocus}
        onConfirm={() => void remove()}
      />
    </div>
  );
}
