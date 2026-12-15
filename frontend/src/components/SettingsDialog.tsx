import * as Dialog from "@/components/ui/dialog-compat";
import { Check, Clipboard, FolderOpen, RefreshCw, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "../lib/toast";

import { api } from "../lib/api";
import { cn } from "../lib/cn";
import { platformName } from "../lib/format";
import { crashCheck } from "../lib/crash-switch";
import { supportReport } from "../lib/support-report";
import { uiErrors } from "../lib/ui-errors";
import { localeOf, t as tr, type Locale, type MessageKey } from "../lib/i18n";
import { formatShortcut } from "../lib/platform";
import {
  CODE_FONT_MAX,
  CODE_FONT_MIN,
  UI_SIZE_MAX,
  UI_SIZE_MIN,
  PERMISSION_MODES,
  permissionModeOf,
  type Bootstrap,
  type Diagnostics,
  type Palette,
  type Theme,
} from "../lib/types";
import { Button } from "./ui/button";
import { DialogHeader, DialogOverlay, DialogSurface } from "./ui/dialog-shell";
import { TextInput } from "./ui/field";
import { CheckboxField } from "./ui/checkbox";
import { FormSection } from "./ui/form-section";
import { PiConfigPanel, type PiConfigSection } from "./PiConfigDialog";
import { ConfirmDialog } from "./ConfirmDialog";
import {
  fullAccessWarning,
  permissionModeDescription,
  permissionModeLabel,
} from "./PermissionChip";
import { SectionLabel } from "./ui/section-label";
import { RuntimeDiagnosticsPreview } from "./RuntimeDiagnosticsPreview";
import { Select } from "./ui/select";
import { VoiceSettings } from "./VoiceSettings";

const sizesFrom = (min: number, max: number) =>
  Array.from({ length: max - min + 1 }, (_, i) => min + i);
const CODE_FONT_SIZES = sizesFrom(CODE_FONT_MIN, CODE_FONT_MAX);
/** Compaction thresholds offered; Go accepts 0 or 50 to 95 (settings.ValidCompactAt). */
const COMPACT_AT_CHOICES = [50, 60, 70, 80, 90];

function compactAtOptions(current: number) {
  const percents =
    COMPACT_AT_CHOICES.includes(current) || current === 0
      ? COMPACT_AT_CHOICES
      : [...COMPACT_AT_CHOICES, current].sort((a, b) => a - b);
  return [
    { value: "0", label: tr("Only when nearly full") },
    ...percents.map((percent) => ({ value: String(percent), label: `${percent}%` })),
  ];
}
const UI_SIZES = sizesFrom(UI_SIZE_MIN, UI_SIZE_MAX);

type SettingsSection = {
  id: string;
  group: "general" | "pi";
  label: MessageKey;
  /** Copy on the page; search matches it in English and in the app language. */
  keywords: MessageKey[];
  /** Search terms that are not copy, such as file names; matched as written. */
  aliases?: string[];
};

const SECTIONS: SettingsSection[] = [
  {
    id: "appearance",
    group: "general",
    label: "Appearance",
    keywords: [
      "System",
      "Light",
      "Dark",
      "Palette",
      "Amber",
      "Graphite",
      "Teal",
      "Ink",
      "Language",
      "Show raw extension widgets",
    ],
    aliases: ["Theme"],
  },
  {
    id: "notifications",
    group: "general",
    label: "Notifications",
    keywords: ["Desktop notifications", "Test notification"],
    aliases: ["background run"],
  },
  {
    id: "sessions",
    group: "general",
    label: "Sessions",
    keywords: ["Generate session titles", "Compact the context at", "Auto-compact"],
    aliases: ["title", "name", "provider", "compaction", "context", "threshold"],
  },
  {
    id: "voice",
    group: "general",
    label: "Voice",
    keywords: [
      "Speech service",
      "Speech model",
      "Voice ID",
      "Speed",
      "Preview voice",
      "Key variable",
      "Base URL",
    ],
    aliases: ["TTS", "read aloud", "text to speech", "audio"],
  },
  {
    id: "text",
    group: "general",
    label: "Text and input",
    keywords: ["Code font size", "Interface size", "Send on Enter"],
  },
  {
    id: "executable",
    group: "general",
    label: "pi executable",
    keywords: ["Use path", "Check", "Auto-detect pi"],
    aliases: ["pi path", "version"],
  },
  {
    id: "approvals",
    group: "general",
    label: "Approvals",
    keywords: ["Default for new sessions", "Default", "Full access", "Use brandy approvals"],
    aliases: ["permissions"],
  },
  {
    id: "updates",
    group: "general",
    label: "Updates",
    keywords: ["Check for updates…"],
    aliases: ["GitHub Releases"],
  },
  {
    id: "diagnostics",
    group: "general",
    label: "Diagnostics",
    keywords: [
      "Copy report",
      "Reveal data folder",
      "Runtime diagnostics",
      "Generate preview",
      "Copy runtime diagnostics",
    ],
    aliases: ["paths"],
  },
  {
    id: "defaults",
    group: "pi",
    label: "Defaults",
    keywords: ["Default provider", "Default model", "Thinking level", "Automatic", "Save defaults"],
  },
  {
    id: "models",
    group: "pi",
    label: "Models and providers",
    keywords: ["API key", "Base URL", "Add provider", "Sign in"],
    aliases: ["login", "credentials", "models.json"],
  },
  {
    id: "skills",
    group: "pi",
    label: "Skills",
    keywords: ["Add skill path"],
    aliases: ["settings.json"],
  },
  {
    id: "extensions",
    group: "pi",
    label: "Extensions",
    keywords: ["Add package", "Add extension path", "Pi packages"],
  },
  { id: "mcp", group: "pi", label: "MCP servers", keywords: [], aliases: ["mcp.json"] },
];

/** Language names stay in their own language, so either reader finds theirs. */
const LANGUAGE_NAMES: Record<Locale, string> = { en: "English", zh: "中文" };

/** The stored language preference as a select value; unknown values show System. */
function languageChoice(language: string): "system" | "en" | "zh" {
  return language === "en" || language === "zh" ? language : "system";
}

const THEMES = ["system", "light", "dark"] as const;
const themeLabel: Record<(typeof THEMES)[number], MessageKey> = {
  system: "System",
  light: "Light",
  dark: "Dark",
};

const PALETTES: { id: Palette; name: MessageKey; note: MessageKey }[] = [
  { id: "amber", name: "Amber", note: "Warm neutrals with an amber accent." },
  { id: "graphite", name: "Graphite", note: "Cool neutrals with a steel blue accent." },
  { id: "teal", name: "Teal", note: "Cool neutrals with a deep teal accent." },
  { id: "ink", name: "Ink", note: "Neutral grays with a quiet ink accent." },
];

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
  const [path, setPath] = useState(knownPath);
  // The value last copied into the field. While the field still holds it, the
  // user has not edited it, so a later discovery result may replace it.
  const syncedPath = useRef(knownPath);
  const [diag, setDiag] = useState<Diagnostics | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmFull, setConfirmFull] = useState(false);
  const [checking, setChecking] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [section, setSection] = useState("appearance");
  const [query, setQuery] = useState("");
  const [piMounted, setPiMounted] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  const active = SECTIONS.find((entry) => entry.id === section) ?? SECTIONS[0]!;
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term) return SECTIONS;
    return SECTIONS.filter(
      (entry) =>
        [entry.label, ...entry.keywords].some((text) =>
          `${text} ${tr(text)}`.toLowerCase().includes(term),
        ) || entry.aliases?.some((text) => text.toLowerCase().includes(term)),
    );
  }, [query, boot.language]);

  useEffect(() => {
    if (open) {
      setSection("appearance");
      setQuery("");
      setPiMounted(false);
      syncedPath.current = knownPath;
      setPath(knownPath);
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
    const previous = syncedPath.current;
    syncedPath.current = knownPath;
    setPath((current) => (current === previous ? knownPath : current));
  }, [open, knownPath]);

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

  const savePath = async () => {
    setBusy(true);
    try {
      const status = await api.setPiPath(path);
      // The field now matches the saved setting, so the reloaded path may
      // replace it (clearing the path shows the detected pi again).
      syncedPath.current = path;
      onReload();
      toast(
        status.compatible
          ? tr("Using pi {version}", { version: status.version ?? "" })
          : status.error || tr("pi was not found"),
        {
          description: status.path,
        },
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const check = async () => {
    setBusy(true);
    setChecking(true);
    try {
      const status = await api.checkPi();
      onReload();
      toast(
        status.compatible
          ? tr("pi {version} is ready", { version: status.version ?? "" })
          : status.error || tr("pi was not found"),
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setChecking(false);
      setBusy(false);
    }
  };

  const savePref = async (p: Parameters<typeof api.setPreferences>[0]) => {
    setBusy(true);
    try {
      await api.setPreferences(p);
      onReload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const copyReport = async () => {
    if (!diag) return;
    const report = supportReport(diag, uiErrors());
    try {
      await navigator.clipboard.writeText(report);
      toast.success(tr("Support report copied"));
    } catch {
      toast.error(tr("Could not access the clipboard"));
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <DialogOverlay />
        <DialogSurface width="xl">
          <DialogHeader
            title={tr("Settings")}
            description={`brandy ${boot.appVersion} · ${platformName(boot.platform)}`}
            closeLabel={tr("Close settings")}
          />

          <div className="flex min-h-0 flex-1">
            <nav className="flex w-52 shrink-0 flex-col border-r border-border">
              <div className="p-3">
                <div className="relative">
                  <Search
                    size={13}
                    className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-faint"
                  />
                  <TextInput
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={tr("Search settings…")}
                    aria-label={tr("Search settings…")}
                    className="pl-7 pr-7 text-label"
                  />
                  {query ? (
                    <Button
                      variant="quiet"
                      size="icon-xs"
                      onClick={() => setQuery("")}
                      aria-label={tr("Clear search")}
                      className="absolute inset-y-0 right-1.5 my-auto text-faint"
                    >
                      <X className="size-3" />
                    </Button>
                  ) : null}
                </div>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto scroll-thin px-2 pb-3">
                {(["general", "pi"] as const).map((group) => {
                  const entries = filtered.filter((entry) => entry.group === group);
                  if (entries.length === 0) return null;
                  return (
                    <div key={group} className="mb-3">
                      <SectionLabel className="px-2 pb-1">
                        {tr(group === "general" ? "General" : "Pi configuration")}
                      </SectionLabel>
                      <ul className="space-y-0.5">
                        {entries.map((entry) => (
                          <li key={entry.id}>
                            <Button
                              variant="ghost"
                              onClick={() => setSection(entry.id)}
                              aria-current={entry.id === section ? "true" : undefined}
                              className={cn(
                                "h-auto w-full justify-start px-2 py-1.5 text-left font-normal",
                                entry.id === section && "bg-surface-2 font-medium text-fg",
                              )}
                            >
                              <span className="min-w-0 truncate">{tr(entry.label)}</span>
                            </Button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  );
                })}
                {filtered.length === 0 ? (
                  <p className="px-2 py-3 text-label leading-4 text-faint">
                    {tr("No settings match")}
                  </p>
                ) : null}
              </div>
            </nav>

            <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto scroll-thin px-5 py-4">
              {filtered.length === 0 ? (
                <div className="py-12 text-center text-label text-faint">
                  {tr("No settings match")}
                </div>
              ) : (
                <>
                  {section === "appearance" ? (
                    <FormSection title={tr("Appearance")}>
                      <div className="flex gap-1.5">
                        {THEMES.map((option) => (
                          <Button
                            key={option}
                            variant="outline"
                            onClick={() => onTheme(option)}
                            aria-pressed={theme === option}
                            className={cn(
                              "font-normal",
                              theme === option
                                ? "border-brand bg-brand-soft text-brand-ink hover:bg-brand-soft"
                                : "border-border text-subtle hover:text-fg",
                            )}
                          >
                            {theme === option ? <Check className="size-3" /> : null}
                            {tr(themeLabel[option])}
                          </Button>
                        ))}
                      </div>
                      <div className="mt-3 border-t border-border pt-3">
                        <SectionLabel>{tr("Palette")}</SectionLabel>
                        <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                          {PALETTES.map((entry) => (
                            <Button
                              key={entry.id}
                              variant="outline"
                              data-palette={entry.id}
                              onClick={() => onPalette(entry.id)}
                              aria-pressed={palette === entry.id}
                              className={cn(
                                "h-auto flex-col items-stretch justify-start gap-0 overflow-hidden whitespace-normal rounded-lg p-0 text-left font-normal",
                                palette === entry.id
                                  ? "border-brand ring-1 ring-brand/30"
                                  : "border-border hover:border-border-strong",
                              )}
                            >
                              <span className="flex h-8 items-stretch" aria-hidden="true">
                                <span className="flex-1 bg-canvas" />
                                <span className="flex-1 bg-surface-2" />
                                <span className="w-5 bg-brand" />
                              </span>
                              <span className="flex items-center justify-between gap-2 bg-surface px-2 py-1.5">
                                <span className="min-w-0">
                                  <span className="block truncate text-micro font-medium text-fg">
                                    {tr(entry.name)}
                                  </span>
                                  <span className="block truncate text-micro text-faint">
                                    {tr(entry.note)}
                                  </span>
                                </span>
                                {palette === entry.id ? (
                                  <Check className="size-3 shrink-0 text-brand-ink" />
                                ) : null}
                              </span>
                            </Button>
                          ))}
                        </div>
                        <p className="mt-1.5 text-micro leading-4 text-faint">
                          {tr("The palette applies in both light and dark mode.")}
                        </p>
                      </div>
                      <label className="mt-2.5 flex items-center gap-2 text-label text-subtle">
                        <span>{tr("Language")}</span>
                        <Select
                          value={languageChoice(boot.settings.language)}
                          options={[
                            {
                              value: "system",
                              label: tr("System ({language})", {
                                language: LANGUAGE_NAMES[localeOf([boot.systemLanguage])],
                              }),
                            },
                            { value: "en", label: "English" },
                            { value: "zh", label: "中文" },
                          ]}
                          onValueChange={(value) => void savePref({ language: value })}
                          ariaLabel={tr("Language")}
                          className="w-40"
                        />
                      </label>
                      <CheckboxField
                        checked={boot.settings.showWidgets}
                        onCheckedChange={(checked) => void savePref({ showWidgets: checked })}
                        className="mt-2.5 flex items-start gap-2 text-label leading-4 text-subtle"
                        checkboxClassName="mt-0.5"
                        ariaLabel={tr("Show raw extension widgets")}
                      >
                        <span>
                          {tr("Show raw extension widgets")}
                          <span className="block text-micro text-faint">
                            {tr(
                              "TUI widgets are off by default because they are designed for a terminal, not this layout.",
                            )}
                          </span>
                        </span>
                      </CheckboxField>
                    </FormSection>
                  ) : null}

                  {section === "notifications" ? (
                    <FormSection
                      title={tr("Notifications")}
                      description={tr(
                        "Notifications appear when background work finishes. brandy never sends prompts or credentials.",
                      )}
                    >
                      <CheckboxField
                        checked={boot.settings.notifications}
                        onCheckedChange={(checked) => void savePref({ notifications: checked })}
                        className="flex items-start gap-2 text-label leading-4 text-subtle"
                        checkboxClassName="mt-0.5"
                        ariaLabel={tr("Desktop notifications")}
                      >
                        <span>
                          {tr("Desktop notifications")}
                          <span className="block text-micro text-faint">
                            {tr(
                              "Notify when a background run finishes. The setting is off if the system does not allow notifications.",
                            )}
                          </span>
                        </span>
                      </CheckboxField>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busy || !boot.settings.notifications}
                        onClick={async () => {
                          try {
                            await api.notify("test", "brandy", "Notifications are working.");
                          } catch (err) {
                            toast.error(err instanceof Error ? err.message : String(err));
                          }
                        }}
                        className="mt-2"
                      >
                        {tr("Test notification")}
                      </Button>
                    </FormSection>
                  ) : null}

                  {section === "sessions" ? (
                    <FormSection
                      title={tr("Sessions")}
                      description={tr("Changes apply to sessions started afterwards.")}
                    >
                      <CheckboxField
                        checked={boot.settings.autoTitle}
                        onCheckedChange={(checked) => void savePref({ autoTitle: checked })}
                        className="flex items-start gap-2 text-label leading-4 text-subtle"
                        checkboxClassName="mt-0.5"
                        ariaLabel={tr("Generate session titles")}
                      >
                        <span>
                          {tr("Generate session titles")}
                          <span className="block text-micro text-faint">
                            {tr(
                              "After the first reply, the session's model writes a short title. This sends the first message and reply to your provider again, and that usage is not shown in the session's usage.",
                            )}
                          </span>
                        </span>
                      </CheckboxField>
                      <label className="mt-3 flex items-center gap-[8px] text-label text-subtle">
                        <span>{tr("Compact the context at")}</span>
                        <Select
                          value={String(boot.settings.compactAt)}
                          options={compactAtOptions(boot.settings.compactAt)}
                          onValueChange={(value) => void savePref({ compactAt: Number(value) })}
                          ariaLabel={tr("Compact the context at")}
                          disabled={busy}
                          className="w-44"
                        />
                      </label>
                      <p className="mt-1.5 text-micro leading-4 text-faint">
                        {tr(
                          "After a reply, when the context uses this share of the model's context window, pi summarizes older messages. Each compaction is a model request. pi still compacts on its own when the context is nearly full, and turning off Auto-compact in the model picker turns off both.",
                        )}
                      </p>
                    </FormSection>
                  ) : null}

                  {section === "voice" ? (
                    <VoiceSettings saved={boot.settings.speech} onSaved={onReload} />
                  ) : null}

                  {section === "text" ? (
                    <FormSection
                      title={tr("Text and input")}
                      description={tr(
                        "Code size covers Markdown code blocks, diffs, tool output, and previews. Interface size scales the whole window.",
                      )}
                    >
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-label text-subtle">
                        <label className="flex items-center gap-[8px]">
                          <span>{tr("Code font size")}</span>
                          <Select
                            value={String(boot.settings.codeFontSize)}
                            options={CODE_FONT_SIZES.map((size) => ({
                              value: String(size),
                              label: `${size}px`,
                            }))}
                            onValueChange={(value) =>
                              void savePref({ codeFontSize: Number(value) })
                            }
                            ariaLabel={tr("Code font size")}
                            disabled={busy}
                            className="w-24"
                          />
                        </label>
                        <label className="flex items-center gap-[8px]">
                          <span>{tr("Interface size")}</span>
                          <Select
                            value={String(boot.settings.uiFontSize)}
                            options={UI_SIZES.map((size) => ({
                              value: String(size),
                              label: `${Math.round((size / 14) * 100)}%`,
                            }))}
                            onValueChange={(value) => void savePref({ uiFontSize: Number(value) })}
                            ariaLabel={tr("Interface size")}
                            disabled={busy}
                            className="w-24"
                          />
                        </label>
                        <CheckboxField
                          checked={boot.settings.sendOnEnter}
                          disabled={busy}
                          onCheckedChange={(checked) => void savePref({ sendOnEnter: checked })}
                          className="flex items-start gap-2 leading-4"
                          checkboxClassName="mt-0.5"
                          ariaLabel={tr("Send on Enter")}
                        >
                          <span>
                            {tr("Send on Enter")}
                            <span className="block text-micro text-faint">
                              {tr("Off: {shortcut} sends and Enter adds a line.", {
                                shortcut: formatShortcut("Mod+Enter"),
                              })}
                            </span>
                          </span>
                        </CheckboxField>
                      </div>
                    </FormSection>
                  ) : null}

                  {section === "executable" ? (
                    <FormSection
                      title={tr("pi executable")}
                      description={tr(
                        "brandy uses the pi you already have. It never installs or updates it.",
                      )}
                    >
                      <div className="flex gap-2">
                        <TextInput
                          value={path}
                          onChange={(e) => setPath(e.target.value)}
                          placeholder={tr("Auto-detect pi")}
                          aria-label={tr("pi executable")}
                          className="min-w-0 flex-1 text-label"
                          spellCheck={false}
                        />
                        <Button variant="outline" disabled={busy} onClick={savePath}>
                          {tr("Use path")}
                        </Button>
                        <Button variant="outline" disabled={busy || checking} onClick={check}>
                          <RefreshCw className={cn("size-3", checking && "animate-spin")} />
                          {tr("Check")}
                        </Button>
                      </div>
                      <div className="mt-2 flex items-center gap-2 text-label text-faint">
                        <span
                          className={cn(
                            "size-1.5 rounded-full",
                            boot.pi.compatible
                              ? "bg-success"
                              : boot.pi.found
                                ? "bg-danger"
                                : "bg-faint",
                          )}
                        />
                        {boot.pi.checking
                          ? tr("Looking for pi…")
                          : boot.pi.found
                            ? `pi ${boot.pi.version} · ${boot.pi.path}`
                            : tr("pi was not found")}
                      </div>
                      {boot.pi.error ? (
                        <p className="mt-1.5 text-label leading-4 text-danger">{boot.pi.error}</p>
                      ) : null}
                    </FormSection>
                  ) : null}

                  {section === "approvals" ? (
                    <FormSection
                      title={tr("Approvals")}
                      description={tr(
                        "brandy can ask before destructive or out-of-workspace actions. It never replaces an existing guard unless you enable it here.",
                      )}
                    >
                      <SectionLabel>{tr("Default for new sessions")}</SectionLabel>
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {PERMISSION_MODES.map((value) => (
                          <Button
                            key={value}
                            variant="outline"
                            aria-pressed={boot.settings.permissions.policy === value}
                            onClick={() => {
                              if (value !== "allow") void savePref({ policy: value });
                              else if (boot.settings.permissions.policy !== value)
                                setConfirmFull(true);
                            }}
                            className={cn(
                              "font-normal",
                              boot.settings.permissions.policy === value
                                ? "border-brand/40 bg-brand-soft text-brand-ink hover:bg-brand-soft"
                                : "border-border text-subtle hover:text-fg",
                            )}
                          >
                            {permissionModeLabel(value)}
                          </Button>
                        ))}
                      </div>
                      <p className="mt-1.5 text-micro leading-4 text-faint">
                        {permissionModeDescription(
                          permissionModeOf(boot.settings.permissions.policy) ?? "smart",
                        )}{" "}
                        {tr(
                          "Each session keeps its own mode; change it with the shield button next to Plan in the composer.",
                        )}
                      </p>
                      <ConfirmDialog
                        open={confirmFull}
                        onOpenChange={setConfirmFull}
                        title={tr("Start new sessions with Full access?")}
                        message={fullAccessWarning(tr("New sessions will start with Full access."))}
                        confirmLabel={tr("Use Full access")}
                        danger
                        onConfirm={() => {
                          setConfirmFull(false);
                          void savePref({ policy: "allow" });
                        }}
                      />
                      <CheckboxField
                        checked={boot.guard.active}
                        onCheckedChange={(checked) =>
                          void savePref({ guardDisabled: !checked, guardForce: checked })
                        }
                        className="mt-2.5 flex items-start gap-2 text-label leading-4 text-subtle"
                        checkboxClassName="mt-0.5"
                        ariaLabel={tr("Use brandy approvals")}
                      >
                        <span>
                          {tr("Use brandy approvals")}
                          <span className="block text-micro text-faint">
                            {boot.guard.detected.length
                              ? tr(
                                  "Another guard is present ({names}); built-in approvals stay off unless enabled.",
                                  { names: boot.guard.detected.join(", ") },
                                )
                              : tr(
                                  "Destructive shell commands, sensitive files, and edits outside the project ask first.",
                                )}{" "}
                            {tr("Changes apply to sessions started afterwards.")}
                          </span>
                        </span>
                      </CheckboxField>
                      {boot.guard.detected.length > 0 ? (
                        <p className="mt-1.5 rounded-md border border-warning/25 bg-warning/5 px-2 py-1.5 text-micro leading-4 text-warning">
                          {tr("Detected: {names}. Both guards are never enabled by default.", {
                            names: boot.guard.detected.join(", "),
                          })}
                        </p>
                      ) : null}
                    </FormSection>
                  ) : null}

                  {section === "updates" ? (
                    <FormSection
                      title={tr("Updates")}
                      description={tr(
                        "Updates come from GitHub Releases. brandy checks once a day in the background.",
                      )}
                    >
                      <div className="flex items-center gap-2">
                        <Button
                          variant="outline"
                          disabled={busy || updating}
                          onClick={async () => {
                            setBusy(true);
                            setUpdating(true);
                            try {
                              await api.checkUpdates();
                            } catch (err) {
                              toast.error(err instanceof Error ? err.message : String(err));
                            } finally {
                              setUpdating(false);
                              setBusy(false);
                            }
                          }}
                        >
                          <RefreshCw className={cn("size-3", updating && "animate-spin")} />
                          {tr("Check for updates…")}
                        </Button>
                        <span className="text-micro text-faint">brandy {boot.appVersion}</span>
                      </div>
                    </FormSection>
                  ) : null}

                  {section === "diagnostics" ? (
                    <>
                      <FormSection
                        title={tr("Diagnostics")}
                        description={tr("The legacy report includes local paths and versions.")}
                      >
                        <div className="rounded-lg border border-border bg-canvas p-3 font-mono text-micro leading-5 text-subtle">
                          <div className="truncate">data {diag?.dataDir ?? boot.dataDir}</div>
                          <div className="truncate">
                            settings {diag?.settings ?? "settings.json"}
                          </div>
                          {diag?.settingsError ? (
                            <div className="text-danger">{diag.settingsError}</div>
                          ) : null}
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
                            {tr("Copy report")}
                          </Button>
                          <Button variant="outline" onClick={() => void api.reveal(boot.dataDir)}>
                            <FolderOpen className="size-3" />
                            {tr("Reveal data folder")}
                          </Button>
                        </div>
                      </FormSection>
                      {open ? <RuntimeDiagnosticsPreview /> : null}
                    </>
                  ) : null}
                </>
              )}

              {piMounted ? (
                <div className={active.group === "pi" && filtered.length > 0 ? "" : "hidden"}>
                  <p className="mb-3 text-label leading-4 text-faint">
                    {tr(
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
