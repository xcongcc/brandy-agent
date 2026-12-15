import { Check } from "lucide-react";

import { cn } from "../../lib/cn";
import { localeOf, t, type Locale, type MessageKey } from "../../lib/i18n";
import type { Bootstrap, Palette, Theme } from "../../lib/types";
import { Button } from "../ui/button";
import { CheckboxField } from "../ui/checkbox";
import { InlineField } from "../ui/field";
import { FormSection } from "../ui/form-section";
import { Select } from "../ui/select";
import { SectionLabel } from "../ui/section-label";
import type { SavePreferences } from "./types";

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

export function AppearanceSection({
  boot,
  theme,
  onTheme,
  palette,
  onPalette,
  savePref,
}: {
  boot: Bootstrap;
  theme: Theme;
  onTheme: (theme: Theme) => void;
  palette: Palette;
  onPalette: (palette: Palette) => void;
  savePref: SavePreferences;
}) {
  return (
    <FormSection title={t("Appearance")}>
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
            {t(themeLabel[option])}
          </Button>
        ))}
      </div>
      <div className="mt-3 border-t border-border pt-3">
        <SectionLabel>{t("Palette")}</SectionLabel>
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
                    {t(entry.name)}
                  </span>
                  <span className="block truncate text-micro text-faint">{t(entry.note)}</span>
                </span>
                {palette === entry.id ? <Check className="size-3 shrink-0 text-brand-ink" /> : null}
              </span>
            </Button>
          ))}
        </div>
        <p className="mt-1.5 text-micro leading-4 text-faint">
          {t("The palette applies in both light and dark mode.")}
        </p>
      </div>
      <InlineField className="mt-2.5 text-label text-subtle" label={t("Language")}>
        <Select
          value={languageChoice(boot.settings.language)}
          options={[
            {
              value: "system",
              label: t("System ({language})", {
                language: LANGUAGE_NAMES[localeOf([boot.systemLanguage])],
              }),
            },
            { value: "en", label: "English" },
            { value: "zh", label: "中文" },
          ]}
          onValueChange={(value) => void savePref({ language: value })}
          ariaLabel={t("Language")}
          className="w-40"
        />
      </InlineField>
      <CheckboxField
        checked={boot.settings.showWidgets}
        onCheckedChange={(checked) => void savePref({ showWidgets: checked })}
        className="mt-2.5 flex items-start gap-2 text-label leading-4 text-subtle"
        checkboxClassName="mt-0.5"
        ariaLabel={t("Show raw extension widgets")}
      >
        <span>
          {t("Show raw extension widgets")}
          <span className="block text-micro text-faint">
            {t(
              "TUI widgets are off by default because they are designed for a terminal, not this layout.",
            )}
          </span>
        </span>
      </CheckboxField>
    </FormSection>
  );
}
