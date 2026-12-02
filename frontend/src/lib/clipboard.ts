import { t, type MessageKey } from "./i18n";
import { toast } from "./toast";

/** Writes text to the clipboard and reports the result in a toast. */
export async function copyText(text: string, copied: MessageKey): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(t(copied));
  } catch {
    toast.error(t("Could not copy"));
  }
}
