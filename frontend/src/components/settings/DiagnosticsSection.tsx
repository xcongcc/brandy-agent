import { Clipboard, FolderOpen } from "lucide-react";

import { api } from "../../lib/api";
import { t } from "../../lib/i18n";
import { supportReport } from "../../lib/support-report";
import { toast } from "../../lib/toast";
import type { Diagnostics } from "../../lib/types";
import { uiErrors } from "../../lib/ui-errors";
import { FormSection } from "../ui/form-section";
import { Button } from "../ui/button";
import { RuntimeDiagnosticsPreview } from "./RuntimeDiagnosticsPreview";

export function DiagnosticsSection({
  open,
  dataDir,
  diag,
}: {
  /** Whether the dialog is open; the runtime preview is dropped when it closes. */
  open: boolean;
  dataDir: string;
  diag: Diagnostics | null;
}) {
  const copyReport = async () => {
    if (!diag) return;
    const report = supportReport(diag, uiErrors());
    try {
      await navigator.clipboard.writeText(report);
      toast.success(t("Support report copied"));
    } catch {
      toast.error(t("Could not access the clipboard"));
    }
  };

  return (
    <>
      <FormSection
        title={t("Diagnostics")}
        description={t("The legacy report includes local paths and versions.")}
      >
        <div className="rounded-lg border border-border bg-canvas p-3 font-mono text-micro leading-5 text-subtle">
          <div className="truncate">data {diag?.dataDir ?? dataDir}</div>
          <div className="truncate">settings {diag?.settings ?? "settings.json"}</div>
          {diag?.settingsError ? <div className="text-danger">{diag.settingsError}</div> : null}
          {diag?.settingsBackup ? (
            <div className="truncate">backup {diag.settingsBackup}</div>
          ) : null}
          {diag?.notes.map((note) => (
            <div key={note} className="text-faint">
              {note}
            </div>
          ))}
        </div>
        <div className="mt-2 flex gap-2">
          <Button variant="outline" onClick={copyReport}>
            <Clipboard className="size-3" />
            {t("Copy report")}
          </Button>
          <Button variant="outline" onClick={() => void api.reveal(dataDir)}>
            <FolderOpen className="size-3" />
            {t("Reveal data folder")}
          </Button>
        </div>
      </FormSection>
      {open ? <RuntimeDiagnosticsPreview /> : null}
    </>
  );
}
