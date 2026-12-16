import { api } from "../../lib/api";
import { t } from "../../lib/i18n";
import { toast } from "../../lib/toast";
import type { Bootstrap } from "../../lib/types";
import { errorText } from "../../lib/use-save-action";
import { Button } from "../ui/button";
import { CheckboxField } from "../ui/checkbox";
import { FormSection } from "../ui/form-section";
import type { SavePreferences } from "./types";

export function NotificationsSection({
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
      title={t("Notifications")}
      description={t(
        "Notifications appear when background work finishes. brandy never sends prompts or credentials.",
      )}
    >
      <CheckboxField
        checked={boot.settings.notifications}
        onCheckedChange={(checked) => void savePref({ notifications: checked })}
        className="flex items-start gap-2 text-label leading-4 text-subtle"
        checkboxClassName="mt-0.5"
        ariaLabel={t("Desktop notifications")}
      >
        <span>
          {t("Desktop notifications")}
          <span className="block text-micro text-faint">
            {t(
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
            toast.error(errorText(err));
          }
        }}
        className="mt-2"
      >
        {t("Test notification")}
      </Button>
    </FormSection>
  );
}
