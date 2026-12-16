import type { File } from "../mygo";
import { t, type MessageKey } from "./i18n";

/** A diff line, without its leading marker. */
export type DiffLine = { kind: "add" | "del" | "ctx" | "note"; text: string };

/**
 * Classifies the lines of one hunk body by their first character. Unlike a
 * whole diff, a hunk body has no file headers, so a line "+++" is an added
 * "++". "\ No newline at end of file" is a note.
 */
export function hunkLines(lines: string[]): DiffLine[] {
  return lines.map((line) => {
    const marker = line[0];
    const text = line.slice(1);
    if (marker === "+") return { kind: "add", text };
    if (marker === "-") return { kind: "del", text };
    if (marker === "\\") return { kind: "note", text: line.slice(2) };
    return { kind: "ctx", text };
  });
}

export type HunkRange = {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  /** The function or section git printed after the second "@@". */
  context: string;
};

const HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;

/** Reads a hunk header; null when it is not one. */
export function hunkRange(header: string): HunkRange | null {
  const m = HEADER.exec(header);
  if (!m) return null;
  return {
    oldStart: Number(m[1]),
    oldCount: m[2] === undefined ? 1 : Number(m[2]),
    newStart: Number(m[3]),
    newCount: m[4] === undefined ? 1 : Number(m[4]),
    context: m[5] ?? "",
  };
}

/**
 * Names a hunk by the lines it covers in the newer version, or in the older
 * one when it only removes lines.
 */
export function hunkLabel(header: string): string {
  const range = hunkRange(header);
  if (!range) return header;
  const [start, count] =
    range.newCount > 0 ? [range.newStart, range.newCount] : [range.oldStart, range.oldCount];
  if (count <= 1) return t("Line {line}", { line: start });
  return t("Lines {start}–{end}", { start, end: start + count - 1 });
}

/** A file row's stage checkbox: all, some, or none of its changes staged. */
export type StageState = "staged" | "partial" | "unstaged";

export function stageState(file: Pick<File, "staged" | "unstaged">): StageState {
  if (file.staged && file.unstaged) return "partial";
  return file.staged ? "staged" : "unstaged";
}

/** Conflicted files are resolved outside brandy and cannot be staged here. */
export function canStage(file: Pick<File, "status">): boolean {
  return file.status !== "U";
}

const WHOLE: Record<string, MessageKey> = {
  untracked: "This file is untracked. Stage the whole file to add it.",
  conflict: "This file has merge conflicts. Resolve them outside brandy, then stage it.",
  binary: "Binary files are staged as a whole file.",
  new: "New files are staged and unstaged as a whole file.",
  deleted: "Deleted files are staged and unstaged as a whole file.",
  renamed: "Renamed files are unstaged as a whole file.",
  submodule: "Submodules are staged as a whole.",
  symlink: "Symbolic links are staged as a whole.",
  large: "This diff is too large to stage by hunk. Stage the whole file.",
  other: "brandy cannot split this change into hunks. Stage the whole file.",
};

/** Why a side can be changed only as a whole file; unknown reasons show as is. */
export function wholeReason(reason: string): string {
  const key = WHOLE[reason];
  return key ? t(key) : reason;
}
