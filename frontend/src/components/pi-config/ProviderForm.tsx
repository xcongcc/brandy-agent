import { Autocomplete } from "@/components/ui/autocomplete";
import { Button } from "@/components/ui/button";
import { CheckboxField } from "@/components/ui/checkbox";
import { StackedField, TextInput } from "@/components/ui/field";
import { Plus } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/cn";
import { noteOf, withoutField, type FetchNote, type ParamField } from "../../lib/fetched-params";
import { t } from "../../lib/i18n";
import { validateLevels } from "../../lib/thinking-levels";
import { useWidthStage } from "../../lib/use-width-stage";
import type {
  ConfiguredModel,
  ListedModel,
  Provider,
  ProviderInput,
  ProviderModel,
} from "../../mygo";
import { ProviderModelFetch, requestKeyOf } from "./ProviderModelFetch";
import { ProviderModelRow } from "./ProviderModelRow";

/**
 * The provider grid width, in CSS px, from which the fields sit side by side:
 * the grid's `clientWidth` at UI 14 in a 640 px window, where the fields went
 * side by side. The width is the grid's own (P-076); below it the fields stack.
 */
export const PROVIDER_GRID_COLUMNS_AT = 306;

function providerColumns(width: number): 1 | 2 {
  return width >= PROVIDER_GRID_COLUMNS_AT ? 2 : 1;
}

const API_OPTIONS = [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
  "google-generative-ai",
  "mistral-conversations",
  "bedrock-converse-stream",
  "azure-openai-responses",
  "openai-codex-responses",
  "google-vertex",
] as const;

export function emptyProvider(): ProviderInput {
  return {
    id: "",
    create: true,
    name: "",
    api: "openai-completions",
    baseUrl: "",
    apiKey: "",
    clearKey: false,
    entryHash: "",
    models: [],
  };
}

/**
 * The edit draft of a loaded provider. Each model row carries only the
 * editable fields and `prevId`; the read-only sampling parameters stay in the
 * loaded provider.
 */
export function editProvider(provider: Provider): ProviderInput {
  return {
    id: provider.id,
    create: false,
    name: provider.name ?? "",
    api: provider.api ?? "",
    baseUrl: provider.baseUrl ?? "",
    apiKey: "",
    clearKey: false,
    entryHash: provider.entryHash,
    models: provider.models.map((model): ProviderModel => ({
      id: model.id,
      name: model.name,
      contextWindow: model.contextWindow,
      maxTokens: model.maxTokens,
      reasoning: model.reasoning,
      input: model.input,
      thinkingLevelMap: model.thinkingLevelMap ? { ...model.thinkingLevelMap } : undefined,
      prevId: model.prevId,
    })),
  };
}

/** True when any model row has a thinking-level value `SaveProvider` would refuse. */
export function hasLevelErrors(input: ProviderInput, loaded: ConfiguredModel[]): boolean {
  return input.models.some(
    (model) =>
      Object.keys(
        validateLevels(model.thinkingLevelMap, loadedModel(loaded, model)?.thinkingLevelMap),
      ).length > 0,
  );
}

function loadedModel(loaded: ConfiguredModel[], model: ProviderModel): ConfiguredModel | undefined {
  return model.prevId ? loaded.find((m) => m.prevId === model.prevId) : undefined;
}

export function ProviderForm({
  input,
  isNew,
  storedKey,
  originalBaseUrl,
  loaded = [],
  busy,
  onChange,
  onCancel,
  onSave,
}: {
  input: ProviderInput;
  isNew: boolean;
  storedKey: boolean;
  originalBaseUrl: string;
  /** The provider's models as loaded, for read-only fields and validation. */
  loaded?: ConfiguredModel[];
  busy: boolean;
  onChange: (next: ProviderInput) => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  // The grid's width comes from the dialog, not from its columns.
  const [grid, columns] = useWidthStage<HTMLDivElement, 1 | 2>(providerColumns, 2);
  const patch = (next: Partial<ProviderInput>) => onChange({ ...input, ...next });
  // Notes on rows added from a fetched list, by model id. They belong to that
  // list: a change of the inputs it was fetched with drops them.
  const requestKey = requestKeyOf(input);
  const [fetchNotes, setFetchNotes] = useState<{ key: string; byId: Map<string, FetchNote> }>();
  if (fetchNotes && fetchNotes.key !== requestKey) setFetchNotes(undefined);
  const notes = fetchNotes?.key === requestKey ? fetchNotes.byId : undefined;
  const patchModel = (index: number, next: Partial<ProviderModel>) => {
    const models = input.models.map((m, i) => (i === index ? { ...m, ...next } : m));
    const id = input.models[index]?.id.trim() ?? "";
    let note = notes?.get(id);
    for (const field of ["contextWindow", "maxTokens", "reasoning"] as ParamField[]) {
      if (note && field in next) note = withoutField(note, field);
    }
    if (notes && note !== notes.get(id)) {
      const byId = new Map(notes);
      if (note) byId.set(id, note);
      else byId.delete(id);
      setFetchNotes({ key: requestKey, byId });
    }
    patch({ models });
  };
  // A removed row takes its note along, so the same id typed again has none.
  const removeModel = (index: number) => {
    const id = input.models[index]?.id.trim() ?? "";
    if (notes?.has(id)) {
      const byId = new Map(notes);
      byId.delete(id);
      setFetchNotes({ key: requestKey, byId });
    }
    patch({ models: input.models.filter((_, i) => i !== index) });
  };
  const addFetchedModels = (models: ProviderModel[], added: ListedModel[]) => {
    const byId = new Map(notes);
    for (const model of added) {
      const note = noteOf(model);
      if (note) byId.set(model.id, note);
      else byId.delete(model.id);
    }
    setFetchNotes({ key: requestKey, byId });
    patch({ models });
  };
  return (
    <div className="rounded-lg border border-border bg-canvas/60 p-3">
      <div ref={grid} className={cn("grid gap-2", columns === 2 && "grid-cols-2")}>
        <StackedField label={t("Provider id")}>
          <TextInput
            value={input.id}
            readOnly={!isNew}
            onChange={(e) => patch({ id: e.target.value })}
            placeholder="my-provider"
            className="font-mono text-label read-only:opacity-70"
            spellCheck={false}
          />
        </StackedField>
        <StackedField label={t("Display name")}>
          <TextInput
            value={input.name}
            onChange={(e) => patch({ name: e.target.value })}
            placeholder={t("Optional")}
            className="text-label"
          />
        </StackedField>
        <StackedField label={t("API")}>
          <Autocomplete
            value={input.api}
            suggestions={API_OPTIONS}
            onValueChange={(api) => patch({ api })}
            ariaLabel={t("API")}
            inputClassName="font-mono"
            spellCheck={false}
          />
        </StackedField>
        <StackedField label={t("Base URL")}>
          <TextInput
            value={input.baseUrl}
            onChange={(e) => patch({ baseUrl: e.target.value })}
            placeholder="https://api.example.com/v1"
            className="font-mono text-label"
            spellCheck={false}
          />
        </StackedField>
      </div>
      <StackedField className="mt-2" label={t("API key (optional)")}>
        <TextInput
          type="password"
          value={input.apiKey}
          onChange={(e) =>
            patch({ apiKey: e.target.value, ...(e.target.value ? { clearKey: false } : {}) })
          }
          placeholder={storedKey ? t("Leave empty to keep the stored key") : t("API key")}
          className="font-mono text-label"
          spellCheck={false}
        />
      </StackedField>
      <div className="mt-1.5 flex flex-wrap items-center gap-3">
        {storedKey ? (
          <CheckboxField
            checked={input.clearKey}
            onCheckedChange={(checked) =>
              patch({ clearKey: checked, ...(checked ? { apiKey: "" } : {}) })
            }
            disabled={busy}
            className="flex items-center gap-1.5 text-micro text-subtle"
            ariaLabel={t("Remove stored key")}
          >
            {t("Remove stored key")}
          </CheckboxField>
        ) : null}
        <span className="text-micro text-faint">
          {t("Use $NAME for an environment variable. The key is written to pi's models.json.")}
        </span>
      </div>
      {storedKey && !input.apiKey && input.baseUrl.trim() !== originalBaseUrl.trim() ? (
        <p className="mt-1.5 rounded-md border border-warning/25 bg-warning/5 px-2 py-1.5 text-micro leading-4 text-warning">
          {t(
            "The stored API key will be sent to the new base URL. Re-enter the key if the host changed.",
          )}
        </p>
      ) : null}

      <div className="mt-3 border-t border-border pt-2.5">
        <ProviderModelFetch
          input={input}
          busy={busy}
          undeclared={input.models.filter((m) => notes?.get(m.id.trim())?.undeclared.length).length}
          onModelsChange={addFetchedModels}
        />
        <div className="mt-1.5 space-y-1.5">
          {input.models.map((model, index) => (
            <ProviderModelRow
              key={index}
              model={model}
              loaded={loadedModel(loaded, model)}
              note={notes?.get(model.id.trim())}
              busy={busy}
              onChange={(next) => patchModel(index, next)}
              onRemove={() => removeModel(index)}
            />
          ))}
        </div>
        <Button
          size="xs"
          variant="ghost"
          className="mt-1.5"
          onClick={() =>
            patch({ models: [...input.models, { id: "", name: "", reasoning: false }] })
          }
        >
          <Plus size={11} />
          {t("Add model")}
        </Button>
      </div>

      <div className="mt-3 flex justify-end gap-2">
        <Button size="sm" variant="outline" disabled={busy} onClick={onCancel}>
          {t("Cancel")}
        </Button>
        <Button
          size="sm"
          variant="primary"
          disabled={busy || !input.id.trim() || hasLevelErrors(input, loaded)}
          onClick={onSave}
        >
          {t("Save provider")}
        </Button>
      </div>
    </div>
  );
}
