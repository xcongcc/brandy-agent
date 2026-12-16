import type { RefObject } from "react";

import { api } from "../../lib/api";
import { t } from "../../lib/i18n";
import { toast } from "../../lib/toast";
import type { Resource } from "../../mygo";
import { ConfirmDialog } from "../ConfirmDialog";
import { PathForm } from "./PathForm";
import { ResourceList } from "./ResourceList";
import { useRemoval } from "./use-removal";
import type { PiConfigActions } from "./use-pi-config";

type PathRemoval = {
  path: string;
  label: string;
  /** pi still finds the resources elsewhere after the path is removed. */
  discovered: boolean;
};

/**
 * The skill or extension paths in pi's settings.json: the Add field, the
 * resources pi found, and the confirmation that removes a configured path.
 */
export function ConfiguredPaths({
  kind,
  items,
  value,
  onChange,
  label,
  placeholder,
  button,
  empty,
  section,
  actions: { busy, run, reloadAndConfirm },
}: {
  kind: "skills" | "extensions";
  items: Resource[];
  value: string;
  onChange: (value: string) => void;
  label: string;
  placeholder: string;
  button: string;
  empty: string;
  /** The section heading, which takes focus when the Remove button is gone. */
  section: RefObject<HTMLElement | null>;
  actions: PiConfigActions;
}) {
  const removal = useRemoval<PathRemoval>(section);

  const add = async (path: string) => {
    if (!path.trim()) return;
    await run(async () => {
      await api.piConfigAddPath(kind, path.trim());
      onChange("");
      await reloadAndConfirm();
      toast.success(t("Path added"));
    });
  };

  const remove = (path: string) =>
    run(async () => {
      await api.piConfigRemovePath(kind, path);
      try {
        await reloadAndConfirm();
      } finally {
        removal.clear();
      }
      toast.success(t("Path removed"));
    });

  return (
    <>
      <PathForm
        value={value}
        onChange={onChange}
        label={label}
        placeholder={placeholder}
        button={button}
        busy={busy}
        onAdd={() => void add(value)}
      />
      <div className="mt-2">
        <ResourceList
          items={items}
          busy={busy}
          onRemove={(path, label, discovered, trigger) =>
            removal.ask({ path, label, discovered }, trigger)
          }
          empty={empty}
        />
      </div>
      <ConfirmDialog
        open={removal.target !== null}
        onOpenChange={(next) => !next && removal.clear()}
        title={t("Remove configured path?")}
        message={
          removal.target?.discovered
            ? t(
                "This removes {path} from pi's settings. pi still loads it from another location.",
                { path: removal.target.label },
              )
            : t(
                "This removes {path} from pi's settings. Skills or extensions inside it stop loading.",
                { path: removal.target?.label ?? "" },
              )
        }
        confirmLabel={t("Remove")}
        danger
        busy={busy}
        finalFocus={removal.finalFocus}
        onConfirm={() => (removal.target ? void remove(removal.target.path) : undefined)}
      />
    </>
  );
}
