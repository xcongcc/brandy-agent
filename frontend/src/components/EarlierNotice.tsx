import { History } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "../lib/cn";
import { t } from "../lib/i18n";

/**
 * Says that a view covers only the loaded history and offers to load the
 * page before it. History is read tail-first in pages (ADR-031), so find in
 * chat and the subagent list see loaded messages only.
 */
export function EarlierNotice({
  loading,
  onLoad,
  className,
}: {
  loading?: boolean;
  onLoad: () => void;
  className?: string;
}) {
  return (
    <div
      data-slot="earlier-notice"
      className={cn("flex items-center gap-2 text-micro text-subtle", className)}
    >
      <History size={12} aria-hidden className="shrink-0 text-faint" />
      <span className="min-w-0 flex-1">{t("Earlier messages are not loaded.")}</span>
      <Button
        variant="ghost"
        size="xs"
        // Not disabled while loading: a disabled button drops keyboard focus.
        aria-disabled={loading || undefined}
        onClick={() => {
          if (!loading) onLoad();
        }}
      >
        {loading ? t("Loading earlier messages…") : t("Load earlier")}
      </Button>
    </div>
  );
}
