import { t, localeTag, type MessageKey } from "./i18n";
import type { ListedModel, ParamIssue, ProviderModel } from "../mygo";

/** The model fields a fetched list can declare. */
export type ParamField = "contextWindow" | "maxTokens" | "reasoning";

/**
 * What the form shows about a row added from a fetched list: the declared
 * values that could not be used and the token fields the provider did not
 * declare. Notes live only in the page; nothing of them is saved.
 */
export type FetchNote = { issues: ParamIssue[]; undeclared: ParamField[] };

const ISSUES: Record<string, MessageKey> = {
  not_number: "{source} is not a number.",
  not_positive: "{source} is not a positive number.",
  not_integer: "{source} is not a whole number.",
  too_large: "{source} is too large for a token count.",
  not_boolean: "{source} is not true or false.",
  bad_shape: "{source} doesn't have the expected shape.",
  exceeds_context: "{source} is larger than the context window.",
};

/** The draft row for a fetched model: only the values it declares. */
export function listedToRow(model: ListedModel): ProviderModel {
  const row: ProviderModel = { id: model.id, name: model.name ?? "", reasoning: !!model.reasoning };
  if (model.contextWindow) row.contextWindow = model.contextWindow;
  if (model.maxTokens) row.maxTokens = model.maxTokens;
  // Only an image declaration is written; a text-only declaration leaves pi's
  // default in place.
  if (model.input?.includes("image")) row.input = ["text", "image"];
  return row;
}

/** The note of a fetched model, or undefined when it has nothing to say. */
export function noteOf(model: ListedModel): FetchNote | undefined {
  const issues = model.issues ?? [];
  const flagged = new Set(issues.map((issue) => issue.field));
  const undeclared = (["contextWindow", "maxTokens"] as const).filter(
    (field) => !model[field] && !flagged.has(field),
  );
  if (issues.length === 0 && undeclared.length === 0) return undefined;
  return { issues, undeclared };
}

/**
 * The note after the user edits field: what it said about field is gone. A
 * note that says nothing about field is returned as is.
 */
export function withoutField(note: FetchNote, field: ParamField): FetchNote | undefined {
  if (!note.undeclared.includes(field) && !note.issues.some((issue) => issue.field === field)) {
    return note;
  }
  const next = {
    issues: note.issues.filter((issue) => issue.field !== field),
    undeclared: note.undeclared.filter((f) => f !== field),
  };
  return next.issues.length === 0 && next.undeclared.length === 0 ? undefined : next;
}

/** One issue as a sentence; an unknown code is shown as is. */
export function issueMessage(issue: ParamIssue): string {
  const source = issue.value ? `${issue.source} (${issue.value})` : issue.source;
  const key = ISSUES[issue.code];
  return key ? t(key, { source }) : `${source}: ${issue.code}`;
}

function compact(count: number): string {
  return new Intl.NumberFormat(localeTag(), {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(count);
}

/** The picker's detail line: the name, then what the provider declares. */
export function declaredSummary(model: ListedModel): string {
  const parts: string[] = [];
  if (model.name) parts.push(model.name);
  if (model.contextWindow)
    parts.push(t("{count} context", { count: compact(model.contextWindow) }));
  if (model.maxTokens) parts.push(t("{count} output", { count: compact(model.maxTokens) }));
  if (model.reasoning) parts.push(t("reasoning"));
  if (model.input?.includes("image")) parts.push(t("images"));
  if (model.issues?.length) parts.push(t("Needs manual check"));
  return parts.join(" · ");
}

/**
 * Appends the fetched models that are not in models yet, in list order, while
 * the provider has room for them. Rows already in models are never changed.
 */
export function addFetched(
  models: ProviderModel[],
  fetched: ListedModel[],
  max: number,
): { models: ProviderModel[]; added: ListedModel[]; skipped: number } {
  const present = new Set(models.map((m) => m.id.trim()));
  const fresh = fetched.filter((m) => !present.has(m.id));
  const added = fresh.slice(0, Math.max(0, max - models.length));
  return {
    models: [...models, ...added.map(listedToRow)],
    added,
    skipped: fresh.length - added.length,
  };
}
