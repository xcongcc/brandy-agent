import { t } from "../../lib/i18n";
import type { Bootstrap } from "../../lib/types";
import type { CompactAtResult } from "../../mygo";
import { CheckboxField } from "../ui/checkbox";
import { InlineField } from "../ui/field";
import { FormSection } from "../ui/form-section";
import { Select } from "../ui/select";
import type { SavePreferences } from "./types";

/** Compaction thresholds offered; Go accepts 0 or 50 to 95 (settings.ValidCompactAt). */
const COMPACT_AT_CHOICES = [50, 60, 70, 80, 90];

function compactAtOptions(current: number) {
  const percents =
    COMPACT_AT_CHOICES.includes(current) || current === 0
      ? COMPACT_AT_CHOICES
      : [...COMPACT_AT_CHOICES, current].sort((a, b) => a - b);
  return [
    { value: "0", label: t("Only when nearly full") },
    ...percents.map((percent) => ({ value: String(percent), label: `${percent}%` })),
  ];
}

export function SessionsSection({
  boot,
  busy,
  savePref,
  saveCompactAt,
  compactResult,
}: {
  boot: Bootstrap;
  busy: boolean;
  savePref: SavePreferences;
  saveCompactAt: (percent: number) => Promise<void>;
  compactResult?: CompactAtResult;
}) {
  return (
    <FormSection
      title={t("Sessions")}
      description={t("Changes apply to sessions started afterwards.")}
    >
      <CheckboxField
        checked={boot.settings.autoTitle}
        onCheckedChange={(checked) => void savePref({ autoTitle: checked })}
        className="flex items-start gap-2 text-label leading-4 text-subtle"
        checkboxClassName="mt-0.5"
        ariaLabel={t("Generate session titles")}
      >
        <span>
          {t("Generate session titles")}
          <span className="block text-micro text-faint">
            {t(
              "After the first reply, the session's model writes a short title. This sends the first message and reply to your provider again, and that usage is not shown in the session's usage.",
            )}
          </span>
        </span>
      </CheckboxField>
      <InlineField className="mt-3 text-label text-subtle" label={t("Compact the context at")}>
        <Select
          value={String(boot.settings.compactAt)}
          options={compactAtOptions(boot.settings.compactAt)}
          onValueChange={(value) => void saveCompactAt(Number(value))}
          ariaLabel={t("Compact the context at")}
          disabled={busy}
          className="w-44"
        />
      </InlineField>
      <p className="mt-1.5 text-micro leading-4 text-faint">
        {t(
          "pi summarizes older messages when the context uses this share of the model's context window, also in the middle of a long run. brandy writes it to pi's settings for each model pi lists now; a model added later gets it when you change this setting or save a provider here. Each compaction is a model request, and turning off Auto-compact in the model picker turns it off.",
        )}
      </p>
      {compactResult && boot.settings.compactAt !== 0 ? (
        <p role="status" className="mt-1.5 text-micro leading-4 text-subtle">
          {t("Applied to {count} models.", { count: String(compactResult.applied) })}
          {compactResult.kept.length > 0
            ? ` ${t("Your own setting is kept for {name}.", { name: compactResult.kept.join(", ") })}`
            : ""}
        </p>
      ) : null}
    </FormSection>
  );
}
