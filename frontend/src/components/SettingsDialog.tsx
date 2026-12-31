import * as Dialog from "@/components/ui/dialog-compat";
import { useEffect, useMemo, useRef, useState } from "react";

import { api } from "../lib/api";
import { crashCheck } from "../lib/crash-switch";
import { platformName } from "../lib/format";
import { t } from "../lib/i18n";
import { toast } from "../lib/toast";
import type { Bootstrap, Diagnostics, Palette, Theme } from "../lib/types";
import type { CompactAtResult } from "../mygo";
import { useSaveAction } from "../lib/use-save-action";
import { PiConfigPanel, type PiConfigSection } from "./PiConfigDialog";
import { ApprovalsSection } from "./settings/ApprovalsSection";
import { AppearanceSection } from "./settings/AppearanceSection";
import { DiagnosticsSection } from "./settings/DiagnosticsSection";
import { ExecutableSection } from "./settings/ExecutableSection";
import { NotificationsSection } from "./settings/NotificationsSection";
import { filterSections, SECTIONS } from "./settings/sections";
import { SessionsSection } from "./settings/SessionsSection";
import { SettingsNav } from "./settings/SettingsNav";
import { TextSection } from "./settings/TextSection";
import type { SavePreferences } from "./settings/types";
import { UpdatesSection } from "./settings/UpdatesSection";
import { usePiPathDraft } from "./settings/use-pi-path-draft";
import { VoiceSettings } from "./settings/VoiceSettings";
import { DialogHeader, DialogOverlay, DialogSurface } from "./ui/dialog-shell";

export function SettingsDialog({
  open,
  onOpenChange,
  boot,
  theme,
  onTheme,
  palette,
  onPalette,
  onReload,
  onLogin,
  onMCP,
  workspace,
  confirmedHash,
  onConfirmed,
  onProvidersChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  boot: Bootstrap;
  theme: Theme;
  onTheme: (theme: Theme) => void;
  palette: Palette;
  onPalette: (palette: Palette) => void;
  onReload: () => void;
  onLogin?: () => void;
  onMCP?: () => void;
  workspace?: string;
  confirmedHash: string;
  onConfirmed: (hash: string) => void;
  onProvidersChanged?: () => void;
}) {
  if (open) crashCheck("settings");
  // An explicit path wins; otherwise show the pi that discovery found (P-052).
  const knownPath = boot.settings.piPath ?? boot.pi.path ?? "";
  const { path, setPath, saved } = usePiPathDraft(open, knownPath);
  const [diag, setDiag] = useState<Diagnostics | null>(null);
  const { busy, run } = useSaveAction();
  const [checking, setChecking] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [section, setSection] = useState("appearance");
  const [query, setQuery] = useState("");
  const [piMounted, setPiMounted] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  const active = SECTIONS.find((entry) => entry.id === section) ?? SECTIONS[0]!;
  const filtered = useMemo(() => filterSections(query), [query, boot.language]);

  useEffect(() => {
    if (open) {
      setSection("appearance");
      setQuery("");
      setPiMounted(false);
    }
  }, [open]);

  useEffect(() => {
    if (active.group === "pi") setPiMounted(true);
  }, [active.group]);

  useEffect(() => {
    const [first] = filtered;
    if (query.trim() && first && !filtered.some((entry) => entry.id === section)) {
      setSection(first.id);
    }
  }, [query, filtered, section]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [section]);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    api
      .diagnostics()
      .then((d) => {
        if (alive) setDiag(d);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [open]);

  const savePath = () =>
    run(async () => {
      const status = await api.setPiPath(path);
      // The field now matches the saved setting, so the reloaded path may
      // replace it (clearing the path shows the detected pi again).
      saved(path);
      onReload();
      toast(
        status.compatible
          ? t("Using pi {version}", { version: status.version ?? "" })
          : status.error || t("pi was not found"),
        {
          description: status.path,
        },
      );
    });

  const check = () =>
    run(async () => {
      setChecking(true);
      try {
        const status = await api.checkPi();
        onReload();
        toast(
          status.compatible
            ? t("pi {version} is ready", { version: status.version ?? "" })
            : status.error || t("pi was not found"),
        );
      } finally {
        setChecking(false);
      }
    });

  const checkUpdates = () =>
    run(async () => {
      setUpdating(true);
      try {
        await api.checkUpdates();
      } finally {
        setUpdating(false);
      }
    });

  const savePref: SavePreferences = (preferences) =>
    run(async () => {
      await api.setPreferences(preferences);
      onReload();
    });

  // The models whose own setting the last threshold change kept. The count
  // of applied models comes from the saved settings instead.
  const [compactResult, setCompactResult] = useState<CompactAtResult>();
  const saveCompactAt = (percent: number) =>
    run(async () => {
      setCompactResult(undefined);
      setCompactResult(await api.piConfigSetCompactAt(percent));
      onReload();
    });

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <DialogOverlay />
        <DialogSurface width="xl">
          <DialogHeader
            title={t("Settings")}
            description={`brandy ${boot.appVersion} · ${platformName(boot.platform)}`}
            closeLabel={t("Close settings")}
          />

          <div className="flex min-h-0 flex-1">
            <SettingsNav
              query={query}
              onQuery={setQuery}
              sections={filtered}
              current={section}
              onSelect={setSection}
            />

            <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto scroll-thin px-5 py-4">
              {filtered.length === 0 ? (
                <div className="py-12 text-center text-label text-faint">
                  {t("No settings match")}
                </div>
              ) : (
                <>
                  {section === "appearance" ? (
                    <AppearanceSection
                      boot={boot}
                      theme={theme}
                      onTheme={onTheme}
                      palette={palette}
                      onPalette={onPalette}
                      savePref={savePref}
                    />
                  ) : null}
                  {section === "notifications" ? (
                    <NotificationsSection boot={boot} busy={busy} savePref={savePref} />
                  ) : null}
                  {section === "sessions" ? (
                    <SessionsSection
                      boot={boot}
                      busy={busy}
                      savePref={savePref}
                      saveCompactAt={saveCompactAt}
                      compactResult={compactResult}
                    />
                  ) : null}
                  {section === "voice" ? (
                    <VoiceSettings saved={boot.settings.speech} onSaved={onReload} />
                  ) : null}
                  {section === "text" ? (
                    <TextSection boot={boot} busy={busy} savePref={savePref} />
                  ) : null}
                  {section === "executable" ? (
                    <ExecutableSection
                      pi={boot.pi}
                      path={path}
                      onPath={setPath}
                      busy={busy}
                      checking={checking}
                      onSave={() => void savePath()}
                      onCheck={() => void check()}
                    />
                  ) : null}
                  {section === "approvals" ? (
                    <ApprovalsSection boot={boot} savePref={savePref} />
                  ) : null}
                  {section === "updates" ? (
                    <UpdatesSection
                      appVersion={boot.appVersion}
                      busy={busy}
                      updating={updating}
                      onCheck={() => void checkUpdates()}
                    />
                  ) : null}
                  {section === "diagnostics" ? (
                    <DiagnosticsSection open={open} dataDir={boot.dataDir} diag={diag} />
                  ) : null}
                </>
              )}

              {piMounted ? (
                <div className={active.group === "pi" && filtered.length > 0 ? "" : "hidden"}>
                  <p className="mb-3 text-label leading-4 text-faint">
                    {t(
                      "These controls read and write pi's own settings. The file paths are shown below.",
                    )}
                  </p>
                  <PiConfigPanel
                    workspace={workspace}
                    confirmedHash={confirmedHash}
                    onConfirmed={onConfirmed}
                    onProvidersChanged={onProvidersChanged}
                    onOpenMCP={onMCP}
                    onLogin={onLogin}
                    loginSupported={boot.loginSupported}
                    embedded
                    section={active.group === "pi" ? (active.id as PiConfigSection) : "defaults"}
                  />
                </div>
              ) : null}
            </div>
          </div>
        </DialogSurface>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
