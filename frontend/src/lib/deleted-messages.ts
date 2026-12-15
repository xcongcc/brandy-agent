import type { Entry } from "../mygo";

/**
 * The bridge's record of a deletion (ADR-037): `{ ids }` lists the entries
 * one deletion removed from the model context, `{ restore }` the entries an
 * undo put back. Both are custom entries on the branch.
 */
export const DELETE_ENTRY = "brandy-agent-delete";

/**
 * How a deleted entry stands: "pending" until pi applies the deletion at the
 * end of the next turn, when it can still be undone; "permanent" once pi
 * holds its own context_edit for it, or a compaction followed the deletion.
 */
export type DeletedState = "pending" | "permanent";

/**
 * A deleted entry: how its deletion stands, and `record`, the first entry id
 * of the deletion that removed it. Undo sends that one id; the bridge
 * restores the whole deletion it belongs to.
 */
export type DeletedMark = { state: DeletedState; record: string };

function ids(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
}

function recordOf(entry: Entry): { ids: string[]; restore: string[] } | null {
  if (entry.type !== "custom" || entry.customType !== DELETE_ENTRY) return null;
  const data = entry.data as { ids?: unknown; restore?: unknown } | null | undefined;
  return { ids: ids(data?.ids), restore: ids(data?.restore) };
}

export function isDeleteRecord(entry: Entry): boolean {
  return recordOf(entry) !== null;
}

/**
 * The deleted entries of a loaded page and how each stands. The page is a
 * suffix of one branch, and a record always follows the entries it names, so
 * every loaded entry's record is loaded too. The bridge applies the same
 * rules and has the last word.
 */
export function deletedEntries(entries: readonly Entry[]): Map<string, DeletedMark> {
  let records: { at: number; ids: string[] }[] = [];
  entries.forEach((entry, at) => {
    const record = recordOf(entry);
    if (!record) return;
    if (record.ids.length > 0) records.push({ at, ids: record.ids });
    if (record.restore.length > 0) {
      const restore = new Set(record.restore);
      records = records.filter((r) => !r.ids.some((id) => restore.has(id)));
    }
  });
  const out = new Map<string, DeletedMark>();
  if (records.length === 0) return out;
  const edited = new Set<string>();
  for (const entry of entries) {
    if (entry.type !== "context_edit" || !entry.targetId) continue;
    if (entry.replacement === null) edited.add(entry.targetId);
    else edited.delete(entry.targetId);
  }
  for (const record of records) {
    const compacted = entries.slice(record.at + 1).some((entry) => entry.type === "compaction");
    const state: DeletedState =
      compacted || record.ids.some((id) => edited.has(id)) ? "permanent" : "pending";
    const mark: DeletedMark = { state, record: record.ids[0]! };
    for (const id of record.ids) out.set(id, mark);
  }
  return out;
}

/**
 * Entries whose messages a compaction summarized: they are no longer in the
 * model context, so they cannot be deleted. Only the latest compaction counts;
 * it keeps its entries from `firstKeptEntryId` on. When that entry is on an
 * earlier page, every loaded entry before the compaction is kept.
 */
export function compactedEntries(entries: readonly Entry[]): Set<string> {
  const out = new Set<string>();
  const at = entries.findLastIndex((entry) => entry.type === "compaction");
  if (at < 0) return out;
  const firstKept = entries[at]!.firstKeptEntryId;
  const kept = firstKept ? entries.findIndex((entry) => entry.id === firstKept) : at;
  if (firstKept && kept < 0) return out;
  for (const entry of entries.slice(0, Math.min(kept, at))) out.add(entry.id);
  return out;
}
