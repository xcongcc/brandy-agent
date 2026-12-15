import { Button } from "@/components/ui/button";
import { MultiCombobox, type ComboboxOption } from "@/components/ui/combobox";
import { SectionLabel } from "@/components/ui/section-label";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ListPlus, Loader2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { api } from "../../lib/api";
import { addFetched, declaredSummary, listedToRow } from "../../lib/fetched-params";
import { t, localeTag, type MessageKey } from "../../lib/i18n";
import type { ListedModel, ListModelsResult, ProviderInput, ProviderModel } from "../../mygo";

/** `SaveProvider` refuses more models than this. */
export const MAX_PROVIDER_MODELS = 500;
/** The picker shows this many matches; typing narrows them. */
export const PICKER_LIMIT = 200;

const PROBLEMS: Record<string, MessageKey> = {
  unsupported_api: "Listing models isn't supported for this API type.",
  invalid_url:
    "Enter a base URL that starts with http:// or https:// and has no user name or password.",
  missing_env: "The environment variable {name} is not set in brandy's environment.",
  command_value:
    "The key or a header runs a command. brandy doesn't run it to list models; type the key instead.",
  key_host_changed: "Type the API key again to fetch models from a different host.",
  invalid_key: "The API key contains characters that can't be sent.",
  bad_config: "A header in models.json is not valid. Fix it in models.json.",
  timeout: "The provider didn't answer in time.",
  network: "Couldn't reach the provider. Check the base URL and your network or proxy.",
  tls: "The provider's certificate isn't trusted.",
  redirect: "The provider redirected to another address. Use the final URL as the base URL.",
  unauthorized: "The provider rejected the key (HTTP {status}).",
  not_found: "This provider doesn't offer a model list at this address (HTTP {status}).",
  http_error: "The provider returned HTTP {status}.",
  bad_response: "The provider's answer isn't a model list.",
  too_large: "The provider's model list is too large to read.",
  empty: "The provider returned no models.",
};

type FetchState =
  | { key: string; phase: "loading" }
  | { key: string; phase: "done"; result: ListModelsResult }
  | { key: string; phase: "failed" };

/**
 * The inputs a fetched list belongs to. While creating, the provider id is
 * left out: typing it after a fetch keeps the list.
 */
export function requestKeyOf(input: ProviderInput): string {
  return JSON.stringify([
    input.create ? "" : input.id,
    input.create,
    input.api.trim(),
    input.baseUrl.trim(),
    input.apiKey,
    input.clearKey,
  ]);
}

/**
 * The Models heading of the provider form with "Fetch models": it lists the
 * draft provider's models through Go and lets the user pick IDs into the
 * draft, one by one or all at once. A new row gets the parameters the
 * provider declares; rows already in the draft are never changed. Nothing is
 * saved. A change of the inputs a list belongs to aborts the call and drops
 * the list. `onModelsChange` receives the fetched models it added, so the
 * form can note what they lack.
 */
export function ProviderModelFetch({
  input,
  busy,
  undeclared = 0,
  onModelsChange,
}: {
  input: ProviderInput;
  busy: boolean;
  /** How many rows added from the list lack a declared context or max output. */
  undeclared?: number;
  onModelsChange: (models: ProviderModel[], added: ListedModel[]) => void;
}) {
  const requestKey = requestKeyOf(input);
  const [state, setState] = useState<FetchState | null>(null);
  const [open, setOpen] = useState(false);
  const [revealing, setRevealing] = useState(false);
  const [capHit, setCapHit] = useState(false);
  const [bulk, setBulk] = useState<{ added: number; skipped: number } | null>(null);
  const controller = useRef<AbortController | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const [previousKey, setPreviousKey] = useState(requestKey);
  // Discard presentation before rendering the new inputs, even if they later
  // return to an earlier key. Keep the heading button mounted for focus.
  if (previousKey !== requestKey) {
    setPreviousKey(requestKey);
    setState(null);
    setOpen(false);
    setRevealing(false);
    setCapHit(false);
    setBulk(null);
  }
  const current = state?.key === requestKey ? state : null;

  // A change of the request's inputs, or unmounting, aborts the call in flight.
  useEffect(
    () => () => {
      controller.current?.abort();
      controller.current = null;
    },
    [requestKey],
  );

  const result = current?.phase === "done" ? current.result : null;
  const fetched = result && !result.problem ? result.models : null;
  const options = useMemo<ComboboxOption[]>(
    () =>
      (fetched ?? []).map((m) => ({
        value: m.id,
        label: m.id,
        detail: declaredSummary(m) || undefined,
      })),
    [fetched],
  );
  const fetchedIds = useMemo(() => new Set(options.map((o) => o.value)), [options]);
  const values = input.models.map((m) => m.id.trim()).filter((id) => fetchedIds.has(id));
  // What "Add all" would add now: the count is after the 500-model cap.
  const addAll = fetched ? addFetched(input.models, fetched, MAX_PROVIDER_MODELS) : null;
  // At the cap, Add all has nothing to add; say so instead of hiding it.
  const bulkNote =
    bulk ??
    (addAll && addAll.added.length === 0 && addAll.skipped > 0
      ? { added: 0, skipped: addAll.skipped }
      : null);

  // A new list focuses its search field and then opens, so the user can type
  // at once. Base UI closes a list whose field does not have focus.
  useEffect(() => {
    if (!revealing || !search.current) return;
    setRevealing(false);
    search.current.focus();
    setOpen(true);
  }, [revealing]);

  async function start() {
    controller.current?.abort();
    const ctl = new AbortController();
    controller.current = ctl;
    const key = requestKey;
    setState({ key, phase: "loading" });
    setOpen(false);
    setCapHit(false);
    setBulk(null);
    try {
      const next = await api.piConfigListModels(
        {
          providerId: input.create ? "" : input.id.trim(),
          create: input.create,
          api: input.api,
          baseUrl: input.baseUrl,
          apiKey: input.apiKey,
          clearKey: input.clearKey,
        },
        ctl.signal,
      );
      if (ctl.signal.aborted) return;
      setState({ key, phase: "done", result: next });
      if (!next.problem) setRevealing(true);
    } catch {
      if (ctl.signal.aborted) return;
      setState({ key, phase: "failed" });
    } finally {
      if (controller.current === ctl) controller.current = null;
    }
  }

  function cancel() {
    controller.current?.abort();
    controller.current = null;
    setState(null);
  }

  function pick(next: string[]) {
    const chosen = new Set(next);
    const had = new Set(values);
    const listed = new Map((fetched ?? []).map((m) => [m.id, m]));
    const kept = input.models.filter((m) => {
      const id = m.id.trim();
      return !fetchedIds.has(id) || chosen.has(id);
    });
    const added = next.filter((id) => !had.has(id)).map((id) => listed.get(id) ?? { id });
    const models = [...kept, ...added.map(listedToRow)];
    setBulk(null);
    if (added.length > 0 && models.length > MAX_PROVIDER_MODELS) {
      setCapHit(true);
      return;
    }
    setCapHit(false);
    onModelsChange(models, added);
  }

  function addAllFetched() {
    if (!addAll) return;
    setCapHit(false);
    setBulk(addAll.skipped > 0 ? { added: addAll.added.length, skipped: addAll.skipped } : null);
    onModelsChange(addAll.models, addAll.added);
  }

  const noBaseUrl = !input.baseUrl.trim();
  const loading = current?.phase === "loading";
  const problem = current?.phase === "failed" ? "failed" : result?.problem;

  return (
    <div>
      <div className="flex min-h-6 items-center justify-between gap-2">
        <SectionLabel>{t("Models")}</SectionLabel>
        <div className="flex items-center gap-2">
          {loading ? (
            <span className="flex items-center gap-1.5 text-micro text-faint">
              <Loader2 size={11} className="animate-spin" aria-hidden="true" />
              {t("Fetching models…")}
            </span>
          ) : null}
          {!loading && (noBaseUrl || busy) ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="xs"
                    variant="outline"
                    aria-disabled="true"
                    className="cursor-default opacity-50 hover:bg-transparent"
                  />
                }
              >
                <ListPlus size={11} aria-hidden="true" />
                {t("Fetch models")}
              </TooltipTrigger>
              <TooltipContent>
                {noBaseUrl
                  ? t("Enter a base URL to fetch models.")
                  : t("Wait until the provider is saved.")}
              </TooltipContent>
            </Tooltip>
          ) : (
            // One button for both actions, so focus stays on it while a fetch runs.
            <Button size="xs" variant="outline" onClick={loading ? cancel : () => void start()}>
              {loading ? null : <ListPlus size={11} aria-hidden="true" />}
              {loading ? t("Cancel fetch") : t("Fetch models")}
            </Button>
          )}
        </div>
      </div>
      <div role="status" className="empty:hidden">
        {problem ? (
          <p className="mt-1.5 rounded-md border border-warning/25 bg-warning/5 px-2 py-1.5 text-micro leading-4 text-warning">
            {problemMessage(problem, result)}
            {result?.hint === "anthropic_v1" ? (
              <> {t("Anthropic base URLs usually end without /v1.")}</>
            ) : null}
            {result?.detail && problem !== "missing_env" ? (
              <span className="mt-0.5 block break-words font-mono">{result.detail}</span>
            ) : null}
            <span className="mt-0.5 block">{t("You can still add models by hand.")}</span>
          </p>
        ) : fetched ? (
          <p className="mt-1.5 text-micro text-faint">
            {t("{count} models found · {selected} added", {
              count: fetched.length.toLocaleString(localeTag()),
              selected: values.length.toLocaleString(localeTag()),
            })}
            {result?.truncated ? (
              <>
                {" "}
                {t("Showing the first {count} models.", {
                  count: fetched.length.toLocaleString(localeTag()),
                })}
              </>
            ) : null}
          </p>
        ) : null}
        {fetched && undeclared > 0 ? (
          <p className="mt-1 text-micro text-faint">
            {t(
              "{count} added models don't declare context or max output; fields marked Not declared stay empty and pi uses its default.",
              { count: undeclared.toLocaleString(localeTag()) },
            )}
          </p>
        ) : null}
        {bulkNote ? (
          <p className="mt-1 text-micro text-warning">
            {t("Added {added} models. Skipped {skipped}: a provider can have at most 500 models.", {
              added: bulkNote.added.toLocaleString(localeTag()),
              skipped: bulkNote.skipped.toLocaleString(localeTag()),
            })}
          </p>
        ) : null}
        {capHit ? (
          <p className="mt-1 text-micro text-warning">
            {t("A provider can have at most 500 models.")}
          </p>
        ) : null}
      </div>
      {addAll && addAll.added.length > 0 ? (
        <Button size="xs" variant="outline" className="mt-1.5" onClick={addAllFetched}>
          <ListPlus size={11} aria-hidden="true" />
          {t("Add all ({count})", { count: addAll.added.length.toLocaleString(localeTag()) })}
        </Button>
      ) : null}
      {fetched ? (
        <MultiCombobox
          className="mt-1.5"
          values={values}
          options={options}
          onValuesChange={pick}
          ariaLabel={t("Fetched models")}
          placeholder={t("Search fetched models")}
          emptyLabel={t("No fetched models match.")}
          limit={PICKER_LIMIT}
          limitLabel={(shown, total) =>
            t("Showing {shown} of {total} matches. Type to narrow the list.", {
              shown: shown.toLocaleString(localeTag()),
              total: total.toLocaleString(localeTag()),
            })
          }
          inputRef={search}
          open={open}
          onOpenChange={setOpen}
        />
      ) : null}
    </div>
  );
}

function problemMessage(code: string, result: ListModelsResult | null): string {
  if (code === "failed") return t("Couldn't fetch models.");
  const key = PROBLEMS[code];
  if (!key) return code;
  return t(key, { name: result?.detail ?? "", status: result?.status ?? "" });
}
