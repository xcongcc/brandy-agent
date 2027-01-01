import { COMPACT_AT_STORED, writeCompactAt } from "../lib/compact-at";
import { t } from "../lib/i18n";
import { toast } from "../lib/toast";
import { errorText } from "../lib/use-save-action";
import { useChat } from "../store/chat";

/**
 * Runs after an action in the app changed the models pi lists: a provider was
 * saved or removed, or a sign-in finished. Open sessions read the list again,
 * and the stored compaction threshold is written again for the models pi
 * lists now (ADR-046); Go reads the stored value itself and does nothing
 * while it is off. `reload` then reads the settings that record the write.
 * The action has already succeeded, so a threshold that could not be written
 * is reported on its own.
 */
export async function modelsChanged(reload: () => Promise<unknown>): Promise<void> {
  void useChat
    .getState()
    .refreshAllModels()
    .catch(() => {});
  try {
    await writeCompactAt(COMPACT_AT_STORED);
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
