import { api } from "./api";
import { t } from "./i18n";
import { toast } from "./toast";

/** Shows a file in the system file manager; `path` is the name shown on failure. */
export function revealFile(fullPath: string, path: string) {
  api.reveal(fullPath).catch((err: unknown) => {
    toast.error(t("Could not reveal {path}", { path }), {
      description: err instanceof Error ? err.message : String(err),
    });
  });
}
