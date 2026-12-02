import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// The version a prerelease leads to: 0.1.0 for 0.1.0-rc.2 or 0.1.0-rc.2+build.
// Undefined for a final version.
export function prereleaseBase(version: string): string | undefined {
  const [core] = version.replace(/^v/, "").split("+");
  const dash = core.indexOf("-");
  return dash < 0 ? undefined : core.slice(0, dash);
}

// The notes of a "## <version>" section, matched the way mygo matches them:
// the heading's first word, with Keep a Changelog's "[x]" or "[x](link)" and
// a leading "v" removed, equals the version.
export function sectionNotes(changelog: string, version: string): string {
  const notes: string[] = [];
  let inside = false;
  for (const line of changelog.replaceAll("\r\n", "\n").split("\n")) {
    if (line.startsWith("## ")) {
      if (inside) break;
      let first = line.slice(3).trim().split(/\s+/)[0] ?? "";
      if (first.startsWith("[")) first = first.slice(1).split("]")[0];
      inside = first !== "" && first.replace(/^v/, "") === version.replace(/^v/, "");
      continue;
    }
    if (inside) notes.push(line);
  }
  return notes.join("\n").trim();
}

// The changelog mygo signs into a prerelease's update manifests: the base
// version's notes under a heading for the prerelease.
export function prereleaseChangelog(changelog: string, version: string, source: string): string {
  const base = prereleaseBase(version);
  if (base === undefined) throw new Error(`${version} is not a prerelease`);
  const notes = sectionNotes(changelog, base);
  if (notes === "")
    throw new Error(
      `${source} has no notes for ${base}: add a "## ${base}" section for ${version}`,
    );
  return `## ${version}\n\n${notes}\n`;
}

if (import.meta.main) {
  const [version, source, output] = process.argv.slice(2);
  if (!version || !source || !output)
    throw new Error("use release-notes.ts <prerelease version> <changelog> <output>");
  try {
    const text = prereleaseChangelog(readFileSync(source, "utf8"), version, source);
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, text);
  } catch (error) {
    console.error(`release: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
