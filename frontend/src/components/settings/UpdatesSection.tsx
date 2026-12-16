import { RefreshCw } from "lucide-react";

import { cn } from "../../lib/cn";
import { t } from "../../lib/i18n";
import { Button } from "../ui/button";
import { FormSection } from "../ui/form-section";

export function UpdatesSection({
  appVersion,
  busy,
  updating,
  onCheck,
}: {
  appVersion: string;
  busy: boolean;
  updating: boolean;
  onCheck: () => void;
}) {
  return (
    <FormSection
      title={t("Updates")}
      description={t(
        "Updates come from GitHub Releases. brandy checks once a day in the background.",
      )}
    >
      <div className="flex items-center gap-2">
        <Button variant="outline" disabled={busy || updating} onClick={onCheck}>
          <RefreshCw className={cn("size-3", updating && "animate-spin")} />
          {t("Check for updates…")}
        </Button>
        <span className="text-micro text-faint">brandy {appVersion}</span>
      </div>
    </FormSection>
  );
}
