import { t } from "../../lib/i18n";
import { formatShortcut } from "../../lib/platform";
import {
  CODE_FONT_MAX,
  CODE_FONT_MIN,
  UI_SIZE_MAX,
  UI_SIZE_MIN,
  type Bootstrap,
} from "../../lib/types";
import { CheckboxField } from "../ui/checkbox";
import { InlineField } from "../ui/field";
import { FormSection } from "../ui/form-section";
import { Select } from "../ui/select";
import type { SavePreferences } from "./types";

const sizesFrom = (min: number, max: number) =>
  Array.from({ length: max - min + 1 }, (_, i) => min + i);
const CODE_FONT_SIZES = sizesFrom(CODE_FONT_MIN, CODE_FONT_MAX);
const UI_SIZES = sizesFrom(UI_SIZE_MIN, UI_SIZE_MAX);

export function TextSection({
  boot,
  busy,
  savePref,
}: {
  boot: Bootstrap;
  busy: boolean;
  savePref: SavePreferences;
}) {
  return (
    <FormSection
      title={t("Text and input")}
      description={t(
        "Code size covers Markdown code blocks, diffs, tool output, and previews. Interface size scales the whole window.",
      )}
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-label text-subtle">
        <InlineField className="gap-[8px]" label={t("Code font size")}>
          <Select
            value={String(boot.settings.codeFontSize)}
            options={CODE_FONT_SIZES.map((size) => ({
              value: String(size),
              label: `${size}px`,
            }))}
            onValueChange={(value) => void savePref({ codeFontSize: Number(value) })}
            ariaLabel={t("Code font size")}
            disabled={busy}
            className="w-24"
          />
        </InlineField>
        <InlineField className="gap-[8px]" label={t("Interface size")}>
          <Select
            value={String(boot.settings.uiFontSize)}
            options={UI_SIZES.map((size) => ({
              value: String(size),
              label: `${Math.round((size / 14) * 100)}%`,
            }))}
            onValueChange={(value) => void savePref({ uiFontSize: Number(value) })}
            ariaLabel={t("Interface size")}
            disabled={busy}
            className="w-24"
          />
        </InlineField>
        <CheckboxField
          checked={boot.settings.sendOnEnter}
          disabled={busy}
          onCheckedChange={(checked) => void savePref({ sendOnEnter: checked })}
          className="flex items-start gap-2 leading-4"
          checkboxClassName="mt-0.5"
          ariaLabel={t("Send on Enter")}
        >
          <span>
            {t("Send on Enter")}
            <span className="block text-micro text-faint">
              {t("Off: {shortcut} sends and Enter adds a line.", {
                shortcut: formatShortcut("Mod+Enter"),
              })}
            </span>
          </span>
        </CheckboxField>
      </div>
    </FormSection>
  );
}
