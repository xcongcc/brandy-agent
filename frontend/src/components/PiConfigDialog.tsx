import * as Dialog from "@/components/ui/dialog-compat";
import { DialogHeader, DialogOverlay, DialogSurface } from "@/components/ui/dialog-shell";
import { Boxes, Loader2 } from "lucide-react";
import { useCallback, useState } from "react";

import { api } from "../lib/api";
import { t } from "../lib/i18n";
import { toast } from "../lib/toast";
import { useSaveAction } from "../lib/use-save-action";
import type { Snapshot } from "../mygo";
import { DefaultsSection, type DefaultsDraft } from "./pi-config/DefaultsSection";
import { ExtensionsSection } from "./pi-config/ExtensionsSection";
import { MCPSection } from "./pi-config/MCPSection";
import { PiConfigFiles, PiConfigReview } from "./pi-config/PiConfigSummary";
import { ProvidersSection, type ProviderEditor } from "./pi-config/ProvidersSection";
import { SkillsSection } from "./pi-config/SkillsSection";
import { usePiConfig, type PiConfigActions } from "./pi-config/use-pi-config";

export type PiConfigSection = "defaults" | "models" | "skills" | "extensions" | "mcp";

/**
 * pi's configuration: all sections in the launch review, or one `section` in
 * Settings. The drafts live here, so switching sections in Settings keeps them,
 * and one busy state disables every form while a write runs.
 */
export function PiConfigPanel({
  workspace,
  confirmedHash,
  onConfirmed,
  onProvidersChanged,
  onOpenMCP,
  onLogin,
  loginSupported = true,
  embedded = false,
  onClose,
  section,
}: {
  workspace?: string;
  confirmedHash: string;
  onConfirmed: (hash: string) => void;
  onProvidersChanged?: () => void;
  onOpenMCP?: () => void;
  onLogin?: () => void;
  /** False on platforms where the in-app login terminal cannot run. */
  loginSupported?: boolean;
  embedded?: boolean;
  onClose?: () => void;
  section?: PiConfigSection;
}) {
  const [defaults, setDefaults] = useState<DefaultsDraft>({
    provider: "",
    model: "",
    modelProvider: "",
    thinking: "",
  });
  const patchDefaults = useCallback(
    (patch: Partial<DefaultsDraft>) => setDefaults((draft) => ({ ...draft, ...patch })),
    [],
  );
  const onLoaded = useCallback(
    (next: Snapshot) =>
      patchDefaults({
        provider: next.defaults.provider ?? "",
        model: next.defaults.model ?? "",
        thinking: next.defaults.thinking ?? "",
      }),
    [patchDefaults],
  );
  const { snapshot, models, modelsLoading, loading, error, refresh, reloadAndConfirm } =
    usePiConfig({ workspace, onConfirmed, onLoaded });
  const { busy, run } = useSaveAction();
  const actions: PiConfigActions = { busy, run, reloadAndConfirm };

  const [editor, setEditor] = useState<ProviderEditor | null>(null);
  const [skillPath, setSkillPath] = useState("");
  const [skillQuery, setSkillQuery] = useState("");
  const [extensionPath, setExtensionPath] = useState("");
  const [packageSource, setPackageSource] = useState("");

  const confirm = (fingerprint: string) =>
    run(async () => {
      await api.setPreferences({ piConfigHash: fingerprint });
      onConfirmed(fingerprint);
      toast.success(t("Pi configuration confirmed"));
      onClose?.();
    });

  const needsConfirm = Boolean(snapshot && snapshot.fingerprint !== confirmedHash);
  const show = (id: PiConfigSection) => !section || section === id;

  return (
    <fieldset
      disabled={busy}
      className={
        embedded
          ? "m-0 min-w-0 border-0 p-0"
          : "m-0 min-h-0 min-w-0 flex-1 overflow-y-auto scroll-thin border-0 px-5 py-4"
      }
    >
      {needsConfirm && snapshot ? (
        <PiConfigReview
          snapshot={snapshot}
          busy={busy}
          onConfirm={() => void confirm(snapshot.fingerprint)}
        />
      ) : null}

      {error ? (
        <p className="py-6 text-label leading-5 text-danger">{error}</p>
      ) : !snapshot ? (
        <div className="flex items-center gap-2 py-10 text-label text-faint">
          <Loader2 size={13} className="animate-spin" />
          {t("Reading pi configuration…")}
        </div>
      ) : (
        <>
          {show("defaults") ? (
            <>
              <PiConfigFiles
                snapshot={snapshot}
                workspace={workspace}
                refreshing={loading || modelsLoading}
                onRefresh={refresh}
              />
              <DefaultsSection
                providers={snapshot.providers}
                models={models}
                modelsLoading={modelsLoading}
                projectDefaults={snapshot.projectDefaults}
                draft={defaults}
                onDraft={patchDefaults}
                actions={actions}
              />
            </>
          ) : null}

          {show("models") ? (
            <ProvidersSection
              providers={snapshot.providers}
              editor={editor}
              onEditor={setEditor}
              divided={!section}
              onProvidersChanged={onProvidersChanged}
              onLogin={onLogin}
              loginSupported={loginSupported}
              actions={actions}
            />
          ) : null}

          {show("skills") ? (
            <SkillsSection
              skills={snapshot.skills}
              query={skillQuery}
              onQuery={setSkillQuery}
              path={skillPath}
              onPath={setSkillPath}
              divided={!section}
              actions={actions}
            />
          ) : null}

          {show("extensions") ? (
            <ExtensionsSection
              extensions={snapshot.extensions}
              packages={snapshot.packages}
              path={extensionPath}
              onPath={setExtensionPath}
              packageSource={packageSource}
              onPackageSource={setPackageSource}
              divided={!section}
              actions={actions}
            />
          ) : null}

          {show("mcp") ? (
            <MCPSection
              servers={snapshot.mcp}
              trusted={snapshot.trusted}
              divided={!section}
              onOpenMCP={onOpenMCP}
            />
          ) : null}

          <p className="mt-1 text-micro leading-4 text-faint">
            {t("Settings are written to pi's own files. brandy does not copy or cache them.")}
          </p>
        </>
      )}
    </fieldset>
  );
}

export function PiConfigDialog({
  open,
  onOpenChange,
  workspace,
  confirmedHash,
  onConfirmed,
  onProvidersChanged,
  onOpenMCP,
  onLogin,
  loginSupported,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspace?: string;
  confirmedHash: string;
  onConfirmed: (hash: string) => void;
  onProvidersChanged?: () => void;
  onOpenMCP?: () => void;
  onLogin?: () => void;
  loginSupported?: boolean;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <DialogOverlay />
        <DialogSurface width="xl">
          <DialogHeader
            icon={<Boxes size={15} />}
            title={t("Pi configuration")}
            description={t(
              "brandy reads this from pi's own files. Changes are written only when you save.",
            )}
            closeLabel={t("Close pi configuration")}
          />
          <PiConfigPanel
            workspace={workspace}
            confirmedHash={confirmedHash}
            onConfirmed={onConfirmed}
            onProvidersChanged={onProvidersChanged}
            onOpenMCP={onOpenMCP}
            onLogin={onLogin}
            loginSupported={loginSupported}
            onClose={() => onOpenChange(false)}
          />
        </DialogSurface>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
