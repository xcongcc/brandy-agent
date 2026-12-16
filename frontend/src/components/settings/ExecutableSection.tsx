import { RefreshCw } from "lucide-react";

import { cn } from "../../lib/cn";
import { t } from "../../lib/i18n";
import type { Bootstrap } from "../../lib/types";
import { Button } from "../ui/button";
import { TextInput } from "../ui/field";
import { FormSection } from "../ui/form-section";

export function ExecutableSection({
  pi,
  path,
  onPath,
  busy,
  checking,
  onSave,
  onCheck,
}: {
  pi: Bootstrap["pi"];
  path: string;
  onPath: (path: string) => void;
  busy: boolean;
  checking: boolean;
  onSave: () => void;
  onCheck: () => void;
}) {
  return (
    <FormSection
      title={t("pi executable")}
      description={t("brandy uses the pi you already have. It never installs or updates it.")}
    >
      <div className="flex gap-2">
        <TextInput
          value={path}
          onChange={(e) => onPath(e.target.value)}
          placeholder={t("Auto-detect pi")}
          aria-label={t("pi executable")}
          className="min-w-0 flex-1 text-label"
          spellCheck={false}
        />
        <Button variant="outline" disabled={busy} onClick={onSave}>
          {t("Use path")}
        </Button>
        <Button variant="outline" disabled={busy || checking} onClick={onCheck}>
          <RefreshCw className={cn("size-3", checking && "animate-spin")} />
          {t("Check")}
        </Button>
      </div>
      <div className="mt-2 flex items-center gap-2 text-label text-faint">
        <span
          className={cn(
            "size-1.5 rounded-full",
            pi.compatible ? "bg-success" : pi.found ? "bg-danger" : "bg-faint",
          )}
        />
        {pi.checking
          ? t("Looking for pi…")
          : pi.found
            ? `pi ${pi.version} · ${pi.path}`
            : t("pi was not found")}
      </div>
      {pi.error ? <p className="mt-1.5 text-label leading-4 text-danger">{pi.error}</p> : null}
    </FormSection>
  );
}
