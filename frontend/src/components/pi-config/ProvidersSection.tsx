import { Button } from "@/components/ui/button";
import { FormSection } from "@/components/ui/form-section";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { LogIn, Plus, Trash2 } from "lucide-react";
import { useRef } from "react";

import { api } from "../../lib/api";
import { t, type MessageKey } from "../../lib/i18n";
import { toast } from "../../lib/toast";
import { errorText } from "../../lib/use-save-action";
import type { ConfiguredModel, Provider, ProviderInput } from "../../mygo";
import { ConfirmDialog } from "../ConfirmDialog";
import { LoginUnsupportedNote } from "../LoginUnsupported";
import { editProvider, emptyProvider, ProviderForm } from "./ProviderForm";
import { useRemoval } from "./use-removal";
import type { PiConfigActions } from "./use-pi-config";

/** The provider being edited, with what the form needs from the loaded provider. */
export type ProviderEditor = {
  input: ProviderInput;
  isNew: boolean;
  /** The stored base URL, to warn before a stored key goes to a new host. */
  baseUrl: string;
  keySet: boolean;
  models: ConfiguredModel[];
};

/** `SaveProvider` errors the page explains in its own words. */
const SAVE_ERRORS: Record<string, MessageKey> = {
  "models.json changed since this provider was loaded; reload it and try again":
    "models.json changed after you opened this provider. Cancel, then edit it again.",
};

function saveError(err: unknown): string {
  const message = errorText(err);
  const key = SAVE_ERRORS[message];
  return key ? t(key) : message;
}

export function ProvidersSection({
  providers,
  editor,
  onEditor,
  divided,
  onProvidersChanged,
  onLogin,
  loginSupported,
  actions: { busy, run, reloadAndConfirm },
}: {
  providers: Provider[];
  editor: ProviderEditor | null;
  onEditor: (editor: ProviderEditor | null) => void;
  divided: boolean;
  onProvidersChanged?: () => void;
  onLogin?: () => void;
  loginSupported: boolean;
  actions: PiConfigActions;
}) {
  const section = useRef<HTMLDivElement>(null);
  const removal = useRemoval<string>(section);

  const save = async () => {
    if (!editor) return;
    await run(async () => {
      await api.piConfigSaveProvider(editor.input);
      // models.json is written: the change is announced even when reading
      // the configuration again fails.
      try {
        onEditor(null);
        await reloadAndConfirm();
      } finally {
        onProvidersChanged?.();
      }
      toast.success(t("Provider saved"));
    }, saveError);
  };

  const remove = async () => {
    const id = removal.target;
    if (!id) return;
    await run(async () => {
      await api.piConfigRemoveProvider(id);
      // As for a save: announced even when the reload fails.
      try {
        await reloadAndConfirm();
      } finally {
        removal.clear();
        onProvidersChanged?.();
      }
      toast.success(t("Provider removed"));
    });
  };

  return (
    <FormSection
      divided={divided}
      title={t("Models and providers")}
      focusRef={section}
      description={t("Providers configured in models.json. Built-in providers use pi sign-in.")}
      actions={
        <div className="flex gap-1.5">
          {onLogin && loginSupported && !editor ? (
            <Button size="xs" variant="outline" disabled={busy} onClick={onLogin}>
              <LogIn size={11} />
              {t("Sign in")}
            </Button>
          ) : null}
          <Button
            size="xs"
            variant="outline"
            onClick={() =>
              onEditor({
                input: emptyProvider(),
                isNew: true,
                baseUrl: "",
                keySet: false,
                models: [],
              })
            }
          >
            <Plus size={11} />
            {t("Add provider")}
          </Button>
        </div>
      }
    >
      {!loginSupported ? <LoginUnsupportedNote className="mb-3" /> : null}
      {editor ? (
        <ProviderForm
          input={editor.input}
          isNew={editor.isNew}
          storedKey={editor.keySet}
          originalBaseUrl={editor.baseUrl}
          loaded={editor.models}
          busy={busy}
          onChange={(input) => onEditor({ ...editor, input })}
          onCancel={() => onEditor(null)}
          onSave={() => void save()}
        />
      ) : providers.length === 0 ? (
        <p className="text-label text-faint">{t("No custom providers configured.")}</p>
      ) : (
        <ul className="space-y-1.5">
          {providers.map((p) => (
            <li
              key={p.id}
              className="flex items-start gap-2 rounded-lg border border-border bg-surface-2/40 px-3 py-2"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-label font-medium">{p.name || p.id}</span>
                  <span className="rounded bg-surface-3 px-1 py-0.5 font-mono text-micro text-subtle">
                    {p.id}
                  </span>
                  {p.apiKeySet ? (
                    <span className="rounded bg-success/10 px-1 py-0.5 text-micro text-success">
                      {p.apiKeyEnv ? t("Environment key") : t("API key is stored")}
                    </span>
                  ) : null}
                </div>
                <p className="mt-0.5 truncate font-mono text-micro text-faint">
                  {[p.api, p.baseUrl].filter(Boolean).join(" · ") || "—"}
                </p>
                <p className="mt-0.5 text-micro text-faint">
                  {p.models.length} {p.models.length === 1 ? t("model") : t("models")}
                  {p.models.length
                    ? `: ${p.models
                        .slice(0, 4)
                        .map((m) => m.id)
                        .join(", ")}${p.models.length > 4 ? "…" : ""}`
                    : ""}
                </p>
              </div>
              <div className="flex shrink-0 gap-1">
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() =>
                    onEditor({
                      input: editProvider(p),
                      isNew: false,
                      baseUrl: p.baseUrl ?? "",
                      keySet: p.apiKeySet,
                      models: p.models,
                    })
                  }
                >
                  {t("Edit")}
                </Button>
                <Tooltip>
                  <TooltipTrigger
                    onClick={(event) => removal.ask(p.id, event.currentTarget)}
                    className="flex size-6 items-center justify-center rounded-md text-faint hover:bg-danger/10 hover:text-danger"
                    aria-label={t("Remove {name}", { name: p.id })}
                  >
                    <Trash2 size={11} />
                  </TooltipTrigger>
                  <TooltipContent>{t("Remove provider")}</TooltipContent>
                </Tooltip>
              </div>
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={removal.target !== null}
        onOpenChange={(next) => !next && removal.clear()}
        title={t("Remove provider")}
        message={t(
          "Remove {id} from models.json? Models that use it stop working until you add it back.",
          { id: removal.target ?? "" },
        )}
        confirmLabel={t("Remove")}
        danger
        busy={busy}
        finalFocus={removal.finalFocus}
        onConfirm={() => void remove()}
      />
    </FormSection>
  );
}
