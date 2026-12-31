import { useCompactAtWrites } from "../../lib/compact-at";
import { t } from "../../lib/i18n";
import type { Bootstrap } from "../../lib/types";
import { Button } from "../ui/button";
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

/** How many models "Your own setting is kept for" names before it counts the rest. */
const KEPT_SHOWN = 3;

function keptText(kept: string[]) {
  if (kept.length === 0) return "";
  const name = kept.slice(0, KEPT_SHOWN).join(", ");
  return kept.length > KEPT_SHOWN
    ? t("Your own setting is kept for {name} and {count} more.", {
        name,
        count: String(kept.length - KEPT_SHOWN),
      })
    : t("Your own setting is kept for {name}.", { name });
}

export function SessionsSection({
  boot,
  busy,
  savePref,
  saveCompactAt,
  applyCompactAgain,
}: {
  boot: Bootstrap;
  busy: boolean;
  savePref: SavePreferences;
  saveCompactAt: (percent: number) => Promise<void>;
  applyCompactAgain: () => Promise<void>;
}) {
  // A write after a saved provider or a sign-in may still be listing models.
  const writes = useCompactAtWrites();
  const waiting = busy || writes.writing > 0;
  // brandy's record of the overrides it wrote to pi's settings (ADR-046).
  const applied = Object.keys(boot.settings.compactOverrides ?? {}).length;
  const status =
    applied === 1
      ? t("Applied to 1 model.")
      : t("Applied to {count} models.", { count: String(applied) });
  const kept = keptText(writes.kept);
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
          disabled={waiting}
          className="w-44"
        />
      </InlineField>
      <p className="mt-1.5 text-micro leading-4 text-faint">
        {t(
          "pi summarizes older messages when the context uses this share of the model's context window, also in the middle of a long run. brandy writes it to pi's settings for each model pi lists, and again after you sign in or save or remove a provider here; for a model that appears another way, choose Apply again. A model whose window is too small for this share keeps pi's own limit. Each compaction is a model request, and turning off Auto-compact in the model picker turns it off.",
        )}
      </p>
      {boot.settings.compactAt !== 0 ? (
        <div className="mt-1.5 flex items-center gap-2">
          <p role="status" className="min-w-0 break-words text-micro leading-4 text-subtle">
            {kept ? `${status} ${kept}` : status}
          </p>
          <Button
            variant="ghost"
            size="xs"
            className="shrink-0"
            disabled={waiting}
            onClick={() => void applyCompactAgain()}
          >
            {t("Apply again")}
          </Button>
        </div>
      ) : null}
    </FormSection>
  );
}
