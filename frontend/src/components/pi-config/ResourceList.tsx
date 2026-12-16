import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { FolderOpen, Trash2 } from "lucide-react";

import { api } from "../../lib/api";
import { t, type MessageKey } from "../../lib/i18n";
import type { Resource } from "../../mygo";

/** Skills or extensions pi found, each with Reveal and, for a configured path, Remove. */
export function ResourceList({
  items,
  busy,
  onRemove,
  empty,
}: {
  items: Resource[];
  busy: boolean;
  // discovered: removing the declaration keeps the resources loaded.
  onRemove: (path: string, label: string, discovered: boolean, trigger: HTMLElement) => void;
  empty: string;
}) {
  if (items.length === 0) {
    return <p className="text-label text-faint">{empty}</p>;
  }
  return (
    <ul className="space-y-1">
      {items.map((item) => (
        <li
          key={`${item.source}:${item.path}`}
          className="flex items-start gap-2 rounded-md bg-surface-2/40 px-2.5 py-1.5"
        >
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-label font-medium">{item.name}</span>
              <SourceBadge source={item.source} />
              {item.project && item.source !== "project" ? <SourceBadge source="project" /> : null}
              {!item.active ? <InactiveBadge /> : null}
            </div>
            {item.description ? (
              <p className="mt-0.5 line-clamp-2 text-micro leading-4 text-subtle">
                {item.description}
              </p>
            ) : null}
            <p className="mt-0.5 break-all font-mono text-micro text-faint">{item.path}</p>
          </div>
          <div className="flex shrink-0 gap-0.5">
            <Tooltip>
              <TooltipTrigger
                onClick={() => void api.reveal(item.path).catch(() => {})}
                className="flex size-6 items-center justify-center rounded-md text-faint hover:bg-surface-2 hover:text-fg"
                aria-label={t("Reveal {path}", { path: item.path })}
              >
                <FolderOpen size={11} />
              </TooltipTrigger>
              <TooltipContent>{t("Reveal")}</TooltipContent>
            </Tooltip>
            {item.userRef ? (
              <button
                type="button"
                disabled={busy}
                onClick={(event) => {
                  if (item.userRef)
                    onRemove(
                      item.userRef,
                      item.userRef,
                      item.stillDiscovered === true,
                      event.currentTarget,
                    );
                }}
                className="flex size-6 items-center justify-center rounded-md text-faint hover:bg-danger/10 hover:text-danger disabled:opacity-40"
                aria-label={t("Remove path")}
              >
                <Trash2 size={11} />
              </button>
            ) : null}
          </div>
        </li>
      ))}
    </ul>
  );
}

const sourceLabels: Record<string, MessageKey> = {
  user: "user",
  project: "project",
  agents: "agents",
  configured: "configured",
};

/** Where pi found a resource; a source brandy does not know is shown as is. */
export function SourceBadge({ source }: { source: string }) {
  const label = sourceLabels[source];
  return (
    <span className="rounded bg-surface-3 px-1 py-0.5 text-micro text-subtle">
      {label ? t(label) : source}
    </span>
  );
}

export function InactiveBadge() {
  return (
    <Tooltip>
      <TooltipTrigger className="rounded bg-warning/10 px-1 py-0.5 text-micro text-warning">
        {t("not loaded")}
      </TooltipTrigger>
      <TooltipContent>
        {t("This resource does not load. Check its path, or trust the project.")}
      </TooltipContent>
    </Tooltip>
  );
}
