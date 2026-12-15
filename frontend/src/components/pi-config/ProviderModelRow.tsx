import { CheckboxField } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { InlineField, TextInput } from "@/components/ui/field";
import { Select, type SelectOption } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ChevronRight, Trash2 } from "lucide-react";

import { issueMessage, type FetchNote } from "../../lib/fetched-params";
import { t } from "../../lib/i18n";
import {
  isOptIn,
  levelState,
  setLevel,
  supportedLevels,
  THINKING_LEVELS,
  thinkingLevelLabel,
  validateLevels,
  type LevelError,
  type LevelMap,
  type LevelState,
} from "../../lib/thinking-levels";
import type { ConfiguredModel, ProviderModel } from "../../mygo";

/**
 * The model's input with image toggled on or off; text is always kept.
 * Turning off an image the loaded model did not declare restores the loaded
 * field, so a toggle on and back off writes nothing.
 */
function inputWithImage(
  input: string[] | undefined,
  image: boolean,
  loaded: string[] | undefined,
): string[] | undefined {
  if (!image && !loaded?.includes("image")) return loaded;
  const next = (input ?? []).filter((value) => value !== "image");
  if (image) next.push("image");
  if (!next.includes("text")) next.unshift("text");
  return next;
}

/**
 * One model of the provider form: id, name, token counts, Reasoning, image
 * input, and the thinking-level editor. `loaded` is the model as models.json held it when
 * the form opened (matched by `prevId`); it supplies the read-only sampling
 * parameters and the values that are not validated again. `note` is what a
 * fetched list said about a row it added: invalid declared values and token
 * fields the provider did not declare.
 */
export function ProviderModelRow({
  model,
  loaded,
  note,
  busy,
  onChange,
  onRemove,
}: {
  model: ProviderModel;
  loaded?: ConfiguredModel;
  note?: FetchNote;
  busy: boolean;
  onChange: (next: Partial<ProviderModel>) => void;
  onRemove: () => void;
}) {
  const errors = validateLevels(model.thinkingLevelMap, loaded?.thinkingLevelMap);
  const hasErrors = Object.keys(errors).length > 0;
  const hasMap = Object.keys(model.thinkingLevelMap ?? {}).length > 0;
  const undeclared = (field: "contextWindow" | "maxTokens") => !!note?.undeclared.includes(field);
  const undeclaredHint = (field: "contextWindow" | "maxTokens") =>
    undeclared(field) ? t("Not declared by the provider; pi uses its default") : undefined;
  return (
    <div className="space-y-1.5 rounded-md border border-border bg-surface px-2 py-1.5">
      <div className="flex gap-1.5">
        <TextInput
          value={model.id}
          onChange={(e) => onChange({ id: e.target.value })}
          aria-label={t("Model id")}
          placeholder="qwen3-coder"
          className="min-w-0 flex-1 font-mono text-label"
          spellCheck={false}
        />
        <TextInput
          value={model.name ?? ""}
          onChange={(e) => onChange({ name: e.target.value })}
          aria-label={t("Model name")}
          placeholder="Qwen3 Coder"
          className="min-w-0 flex-1 text-label"
        />
        <Tooltip>
          <TooltipTrigger
            onClick={onRemove}
            className="flex size-8 shrink-0 items-center justify-center rounded-md text-faint hover:bg-danger/10 hover:text-danger"
            aria-label={t("Remove model")}
          >
            <Trash2 size={11} />
          </TooltipTrigger>
          <TooltipContent>{t("Remove model")}</TooltipContent>
        </Tooltip>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-micro text-subtle">
        <InlineField className="gap-1" label={t("Context")}>
          <TextInput
            type="number"
            min={0}
            value={model.contextWindow ?? ""}
            onChange={(e) =>
              onChange({ contextWindow: e.target.value ? Number(e.target.value) : 0 })
            }
            placeholder={undeclared("contextWindow") ? t("Not declared") : "128000"}
            aria-description={undeclaredHint("contextWindow")}
            className="w-28 text-label"
          />
        </InlineField>
        <InlineField className="gap-1" label={t("Max output")}>
          <TextInput
            type="number"
            min={0}
            value={model.maxTokens ?? ""}
            onChange={(e) => onChange({ maxTokens: e.target.value ? Number(e.target.value) : 0 })}
            placeholder={undeclared("maxTokens") ? t("Not declared") : "16384"}
            aria-description={undeclaredHint("maxTokens")}
            className="w-28 text-label"
          />
        </InlineField>
        <CheckboxField
          checked={model.reasoning}
          onCheckedChange={(checked) => onChange({ reasoning: checked })}
          disabled={busy}
          className="flex items-center gap-1"
          ariaLabel={t("Reasoning")}
        >
          {t("Reasoning")}
        </CheckboxField>
        <CheckboxField
          checked={model.input?.includes("image") ?? false}
          onCheckedChange={(checked) =>
            onChange({ input: inputWithImage(model.input, checked, loaded?.input) })
          }
          disabled={busy}
          className="flex items-center gap-1"
          ariaLabel={t("Image input")}
        >
          {t("Image input")}
        </CheckboxField>
      </div>
      {!model.contextWindow ? (
        // pi reads a missing contextWindow as 128000 (models-configuration.md),
        // and both its compaction threshold and output cap use that value.
        <p data-context-window-hint className="text-micro leading-4 text-faint">
          {t(
            "Without a context window, pi assumes 128,000 tokens. If the model's real limit is smaller, automatic compaction starts too late and replies fail with a context overflow.",
          )}
        </p>
      ) : null}
      {note && note.issues.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <StatusPill tone="warning">{t("Needs manual check")}</StatusPill>
          <span className="text-micro text-warning">{note.issues.map(issueMessage).join(" ")}</span>
        </div>
      ) : null}
      {model.reasoning || hasErrors ? (
        <ThinkingLevels
          model={model}
          errors={errors}
          busy={busy}
          onChange={(thinkingLevelMap) => onChange({ thinkingLevelMap })}
        />
      ) : null}
      {!model.reasoning && hasMap ? (
        <p className="text-micro text-faint">
          {t("Thinking levels are ignored while Reasoning is off and stay in models.json.")}
        </p>
      ) : null}
      <SamplingParams model={loaded} />
    </div>
  );
}

function levelOptions(level: string): SelectOption[] {
  if (isOptIn(level))
    return [
      { value: "off", label: t("Off") },
      { value: "effort", label: t("On") },
    ];
  return [
    { value: "default", label: t("pi default") },
    { value: "hidden", label: level === "off" ? t("Can't turn off") : t("Hidden") },
    { value: "effort", label: t("Custom value") },
  ];
}

function ThinkingLevels({
  model,
  errors,
  busy,
  onChange,
}: {
  model: ProviderModel;
  errors: Partial<Record<string, LevelError>>;
  busy: boolean;
  onChange: (map: LevelMap | undefined) => void;
}) {
  const map = model.thinkingLevelMap;
  const offered = supportedLevels({ reasoning: true, thinkingLevelMap: map });
  return (
    <Collapsible defaultOpen={Object.keys(errors).length > 0}>
      <CollapsibleTrigger className="group flex w-full min-w-0 items-center gap-1 rounded-md text-left text-micro text-subtle hover:text-fg">
        <ChevronRight
          size={12}
          className="shrink-0 transition-transform group-aria-expanded:rotate-90"
        />
        <span className="shrink-0">{t("Thinking levels")}</span>
        <span className="min-w-0 truncate text-faint">
          {offered.length > 0
            ? offered.map(thinkingLevelLabel).join(" · ")
            : t("No level is offered")}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-1.5 space-y-1.5 border-l border-border pl-3">
        {THINKING_LEVELS.map((level) => {
          const state = levelState(map, level);
          const value = map?.[level];
          const error = errors[level];
          const label = thinkingLevelLabel(level);
          return (
            <div key={level} className="flex flex-wrap items-center gap-1.5">
              <span className="w-12 shrink-0 text-micro text-subtle">{label}</span>
              <Select
                value={state}
                options={levelOptions(level)}
                onValueChange={(next) => onChange(setLevel(map, level, next as LevelState))}
                ariaLabel={t("{level} thinking level", { level: label })}
                disabled={busy}
                className="h-7 w-36"
              />
              {state === "effort" ? (
                <TextInput
                  value={typeof value === "string" ? value : ""}
                  onChange={(e) => onChange(setLevel(map, level, "effort", e.target.value))}
                  aria-label={t("Value sent to the provider for {level}", { level: label })}
                  aria-invalid={error ? true : undefined}
                  placeholder={t("e.g. {value}", { value: level === "off" ? "none" : level })}
                  className="h-7 w-36 font-mono text-label"
                  spellCheck={false}
                />
              ) : null}
              {error ? <span className="text-micro text-danger">{t(error)}</span> : null}
            </div>
          );
        })}
        {levelState(map, "off") === "hidden" ? (
          <p className="text-micro text-faint">
            {t(
              "Thinking can't be turned off for this model. On the OpenAI Responses APIs, pi then doesn't send the “none” effort.",
            )}
          </p>
        ) : null}
        {offered.length === 0 ? (
          <p className="text-micro text-warning">
            {t("Every level is hidden, so pi has no thinking level to offer for this model.")}
          </p>
        ) : null}
      </CollapsibleContent>
    </Collapsible>
  );
}

function SamplingParams({ model }: { model?: ConfiguredModel }) {
  const rows = [
    { label: t("Sampling parameters"), value: model?.samplingParams },
    {
      label: t("Sampling parameters by thinking level"),
      value: model?.samplingParamsByThinkingLevel,
    },
  ].filter((row) => row.value !== undefined && row.value !== null);
  if (rows.length === 0) return null;
  return (
    <div className="space-y-1">
      {rows.map((row) => (
        <div key={row.label}>
          <p className="text-micro text-subtle">{row.label}</p>
          <pre className="max-h-24 overflow-auto rounded bg-surface-2 px-1.5 py-1 font-mono text-micro text-subtle">
            {JSON.stringify(row.value, null, 2)}
          </pre>
        </div>
      ))}
      <p className="text-micro text-faint">
        {t("Applies only to OpenAI-compatible APIs. Edit models.json to change it.")}
      </p>
    </div>
  );
}
