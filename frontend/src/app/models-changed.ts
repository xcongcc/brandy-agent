import { api } from "../lib/api";
import { t } from "../lib/i18n";
import { toast } from "../lib/toast";
import { errorText } from "../lib/use-save-action";
import { useChat } from "../store/chat";

/**
 * Runs after an action in the app changed the models pi lists: a provider was
 * saved or removed, or a sign-in finished. Open sessions read the list again,
 * and a compaction threshold (`compactAt`, 0 for off) is written again for the
 * models pi lists now (ADR-046); `reload` then reads the settings that record
 * it. The action has already succeeded, so a threshold that could not be
 * written is reported on its own.
 */
export async function modelsChanged(
  compactAt: number,
  reload: () => Promise<unknown>,
): Promise<void> {
  void useChat
    .getState()
    .refreshAllModels()
    .catch(() => {});
  if (compactAt === 0) return;
  try {
    await api.piConfigSetCompactAt(compactAt);
  } catch (err) {
    toast.error(
      t("The compaction threshold was not updated for the current models: {error}", {
        error: errorText(err),
      }),
    );
    return;
  }
  await reload();
}
