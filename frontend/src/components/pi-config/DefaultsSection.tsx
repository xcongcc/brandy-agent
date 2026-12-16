import { Button } from "@/components/ui/button";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { StackedField, TextInput } from "@/components/ui/field";
import { FormSection } from "@/components/ui/form-section";
import { Select } from "@/components/ui/select";
import { Loader2 } from "lucide-react";
import { useMemo } from "react";

import { api } from "../../lib/api";
import { cn } from "../../lib/cn";
import { t } from "../../lib/i18n";
import { thinkingLevelLabel } from "../../lib/thinking-levels";
import { toast } from "../../lib/toast";
import { useWidthStage } from "../../lib/use-width-stage";
import type { AvailableModel, Defaults, Provider } from "../../mygo";
import type { PiConfigActions } from "./use-pi-config";

const THINKING_LEVELS = ["", "off", "minimal", "low", "medium", "high", "xhigh", "max"];

/**
 * The defaults grid width, in CSS px, from which the fields sit side by side:
 * the grid's `clientWidth` at UI 14 in a 640 px window, where the fields went
 * side by side. The width is the grid's own (P-076); below it the fields stack.
 */
export const DEFAULTS_GRID_COLUMNS_AT = 332;

function defaultsColumns(width: number): 1 | 3 {
  return width >= DEFAULTS_GRID_COLUMNS_AT ? 3 : 1;
}

/** The unsaved startup defaults. `modelProvider` scopes the model list while no provider is set. */
export type DefaultsDraft = {
  provider: string;
  model: string;
  modelProvider: string;
  thinking: string;
};

export function DefaultsSection({
  providers,
  models,
  modelsLoading,
  projectDefaults,
  draft,
  onDraft,
  actions: { busy, run, reloadAndConfirm },
}: {
  providers: Provider[];
  models: AvailableModel[];
  modelsLoading: boolean;
  projectDefaults?: Defaults;
  draft: DefaultsDraft;
  onDraft: (patch: Partial<DefaultsDraft>) => void;
  actions: PiConfigActions;
}) {
  const { provider, model, modelProvider, thinking } = draft;
  // The grid's width comes from the dialog, not from its columns.
  const [defaultsGrid, defaultsCols] = useWidthStage<HTMLDivElement, 1 | 3>(defaultsColumns, 3);

  const save = () =>
    run(async () => {
      await api.piConfigSetDefaults(provider, model, thinking);
      await reloadAndConfirm();
      toast.success(t("Default model saved"));
    });

  // Each setter merges into the latest draft, like separate state setters.
  const setProvider = (next: string) => onDraft({ provider: next });
  const setModel = (next: string) => onDraft({ model: next });
  const setModelProvider = (next: string) => onDraft({ modelProvider: next });
  const setThinking = (next: string) => onDraft({ thinking: next });

  const providerIDs = useMemo(() => {
    const ids = new Set<string>();
    for (const p of providers) ids.add(p.id);
    for (const m of models) ids.add(m.provider);
    if (provider) ids.add(provider);
    return [...ids].sort();
  }, [providers, models, provider]);
  const providerOptions = useMemo<ComboboxOption[]>(
    () => [
      { value: "", label: t("Automatic") },
      ...providerIDs.map((id) => ({ value: id, label: id })),
    ],
    [providerIDs],
  );
  const modelProviders = useMemo(
    () => [...new Set(models.map((m) => m.provider))].sort(),
    [models],
  );
  const scopedProvider =
    provider ||
    (modelProviders.includes(modelProvider) ? modelProvider : "") ||
    models.find((m) => m.id === model)?.provider ||
    modelProviders[0] ||
    "";
  const modelOptions = useMemo<ComboboxOption[]>(() => {
    const list = scopedProvider ? models.filter((m) => m.provider === scopedProvider) : [];
    const seen = new Set<string>();
    const options: ComboboxOption[] = [{ value: "", label: t("Automatic") }];
    for (const m of list) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      options.push({
        value: m.id,
        label: m.id,
        detail: [m.context].filter(Boolean).join(" · "),
      });
    }
    return options;
  }, [models, scopedProvider]);
  const selectedModel = useMemo(
    () =>
      modelOptions.find((option) => option.value === model) ??
      (model ? { value: model, label: model } : null),
    [modelOptions, model],
  );

  return (
    <FormSection
      divided
      title={t("Defaults")}
      description={t(
        "The model pi and new sessions start with. Built-in models come from pi; custom models come from models.json.",
      )}
    >
      <div ref={defaultsGrid} className={cn("grid gap-2", defaultsCols === 3 && "grid-cols-3")}>
        <StackedField label={t("Default provider")}>
          <Combobox
            value={providerOptions.find((option) => option.value === provider) ?? null}
            options={providerOptions}
            onValueChange={(option) => {
              const next = option.value;
              setProvider(next);
              if (!next) {
                setModel("");
                setModelProvider("");
              }
              const candidates = models.filter((m) => m.provider === next);
              const first = candidates[0];
              if (!candidates.some((m) => m.id === model)) setModel(first?.id ?? "");
            }}
            ariaLabel={t("Default provider")}
            placeholder={t("Automatic")}
            emptyLabel={t("Nothing found.")}
            disabled={busy}
          />
        </StackedField>
        <StackedField label={t("Default model")}>
          {modelOptions.length > 1 ? (
            <Combobox
              value={selectedModel}
              options={modelOptions}
              onValueChange={(option) => {
                const id = option.value;
                setModel(id);
                if (!id) {
                  setProvider("");
                  return;
                }
                if (!provider) {
                  setProvider(scopedProvider);
                  setModelProvider(scopedProvider);
                }
              }}
              onOpenChange={(open) => {
                if (open && !provider) {
                  setModelProvider(
                    models.find((m) => m.id === model)?.provider ?? modelProviders[0] ?? "",
                  );
                }
              }}
              ariaLabel={t("Default model")}
              placeholder={t("Automatic")}
              emptyLabel={t("Nothing found.")}
              disabled={busy}
              popupClassName={
                !provider && modelProviders.length > 1
                  ? "w-[min(480px,var(--available-width))]"
                  : undefined
              }
              popupStart={
                !provider && modelProviders.length > 1 ? (
                  <div
                    role="group"
                    aria-label={t("Providers")}
                    className="max-h-[min(22rem,var(--available-height))] w-36 shrink-0 overflow-y-auto scroll-thin border-r border-border py-1 pr-1"
                  >
                    <div className="px-2 pb-1 pt-1 text-micro font-medium uppercase tracking-label text-faint">
                      {t("Providers")}
                    </div>
                    {modelProviders.map((id) => (
                      <button
                        key={id}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => setModelProvider(id)}
                        aria-pressed={scopedProvider === id}
                        className={cn(
                          "flex w-full items-center rounded-md px-2 py-1.5 text-left text-micro transition-colors",
                          scopedProvider === id
                            ? "bg-surface-2 font-medium text-fg"
                            : "text-subtle hover:bg-surface-2 hover:text-fg",
                        )}
                      >
                        <span className="truncate">{id}</span>
                      </button>
                    ))}
                  </div>
                ) : null
              }
            />
          ) : (
            <TextInput
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder={t("Model id")}
              className="font-mono text-label"
              spellCheck={false}
            />
          )}
        </StackedField>
        <StackedField label={t("Thinking level")}>
          <Select
            value={thinking}
            options={THINKING_LEVELS.map((level) => ({
              value: level,
              label: level ? thinkingLevelLabel(level) : t("Automatic"),
            }))}
            onValueChange={setThinking}
            ariaLabel={t("Thinking level")}
            disabled={busy}
          />
        </StackedField>
      </div>
      <div className="mt-2 flex items-center gap-2">
        <Button size="sm" disabled={busy} onClick={() => void save()}>
          {t("Save defaults")}
        </Button>
        {modelsLoading ? (
          <span className="flex items-center gap-1 text-micro text-faint">
            <Loader2 size={11} className="animate-spin" />
            {t("Loading models…")}
          </span>
        ) : null}
      </div>
      {projectDefaults ? (
        <p className="mt-2 rounded-md border border-warning/25 bg-warning/5 px-2 py-1.5 text-micro leading-4 text-warning">
          {t(
            "This project sets its own startup default ({model}). It overrides the user default for new sessions in this project.",
            {
              model:
                [projectDefaults.provider, projectDefaults.model].filter(Boolean).join("/") ||
                t("Automatic"),
            },
          )}
        </p>
      ) : null}
    </FormSection>
  );
}
