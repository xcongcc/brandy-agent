// @vitest-environment node
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { API } from "typescript/unstable/sync";
import type { Node, SourceFile } from "typescript/unstable/ast";
import {
  isJsxAttribute,
  isJsxExpression,
  isJsxOpeningLikeElement,
  isStringLiteral,
} from "typescript/unstable/ast/is";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { frontendSources } from "../../lib/source-files";

// Text fields use TextInput and Textarea from field.tsx so size, focus, and labels match. The
// guard parses every component with the TypeScript compiler and rejects a native text-like
// <input> and any <textarea>. Inputs that are not text (file pickers, hidden values, checkboxes,
// radios, ranges) stay allowed. Only the primitives themselves and the composer, whose
// auto-growing textarea has its own layout, render native text controls.
const NON_TEXT_TYPES = new Set(["file", "hidden", "checkbox", "radio", "range"]);
const NATIVE_ALLOWED = new Set(["../components/ui/field.tsx", "../components/Composer.tsx"]);

const src = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
let api: API;
let files: Array<{ path: string; sf: SourceFile }> = [];

beforeAll(() => {
  api = new API({ cwd: dirname(src) });
  const project = api
    .updateSnapshot({ openProjects: [join(dirname(src), "tsconfig.json")] })
    .getProjects()[0]!;
  files = Object.keys(frontendSources())
    .filter((path) => path.endsWith(".tsx"))
    .map((path) => {
      const sf = project.program.getSourceFile(join(src, path.slice("../".length)));
      if (!sf) throw new Error(`${path} is not in the frontend program`);
      return { path, sf };
    });
});

afterAll(() => api?.close());

function tagName(node: Node & { tagName: Node }, sf: SourceFile): string {
  return sf.text.slice(node.tagName.pos, node.tagName.end).trim();
}

/** The 1-based line where a node's own text starts, after its leading trivia. */
function lineOf(node: Node, sf: SourceFile): number {
  const rest = sf.text.slice(node.pos);
  const start = node.pos + rest.length - rest.trimStart().length;
  return sf.text.slice(0, start).split("\n").length;
}

/** The literal `type` of an <input>; undefined when absent, null when not a literal. */
function inputType(node: Node & { attributes: { properties: readonly Node[] } }, sf: SourceFile) {
  for (const prop of node.attributes.properties) {
    if (!isJsxAttribute(prop) || sf.text.slice(prop.name.pos, prop.name.end).trim() !== "type") {
      continue;
    }
    let value: Node | undefined = prop.initializer;
    if (value && isJsxExpression(value)) value = value.expression;
    return value && isStringLiteral(value) ? value.text : null;
  }
  return undefined;
}

function scan(sf: SourceFile) {
  const natives: Array<{ tag: string; line: number }> = [];
  const visit = (node: Node) => {
    if (isJsxOpeningLikeElement(node)) {
      const tag = tagName(node, sf);
      const type = tag === "input" ? inputType(node, sf) : undefined;
      if (tag === "textarea" || (tag === "input" && !(type && NON_TEXT_TYPES.has(type)))) {
        natives.push({ tag: type ? `${tag} type="${type}"` : tag, line: lineOf(node, sf) });
      }
    }
    node.forEachChild(visit);
  };
  visit(sf);
  return natives;
}

/** <datalist> elements and `list=` attributes, which open the engine's own suggestion popup. */
function scanSuggestionLists(sf: SourceFile) {
  const found: Array<{ tag: string; line: number }> = [];
  const visit = (node: Node) => {
    if (isJsxOpeningLikeElement(node)) {
      const tag = tagName(node, sf);
      const hasList = node.attributes.properties.some(
        (prop) =>
          isJsxAttribute(prop) && sf.text.slice(prop.name.pos, prop.name.end).trim() === "list",
      );
      if (tag === "datalist" || (hasList && (tag === "input" || tag === "TextInput"))) {
        found.push({ tag: tag === "datalist" ? tag : `${tag} list`, line: lineOf(node, sf) });
      }
    }
    node.forEachChild(visit);
  };
  visit(sf);
  return found;
}

describe("text inputs", () => {
  it("components use TextInput and Textarea instead of native text controls", () => {
    const offenders: string[] = [];
    for (const { path, sf } of files) {
      if (NATIVE_ALLOWED.has(path)) continue;
      for (const { tag, line } of scan(sf)) offenders.push(`${path}:${line} <${tag}>`);
    }
    expect(offenders, "use TextInput or Textarea from components/ui/field.tsx").toEqual([]);
  });

  it("finds the native controls in the allowed files", () => {
    for (const path of NATIVE_ALLOWED) {
      const file = files.find((f) => f.path === path);
      expect(file, path).toBeDefined();
      expect(scan(file!.sf).length, path).toBeGreaterThan(0);
    }
  });

  it("allows non-text inputs such as the companion avatar file picker", () => {
    const companion = files.find(({ path }) => path.endsWith("/CompanionDialog.tsx"));
    expect(companion).toBeDefined();
    expect(companion!.sf.text).toContain('type="file"');
    expect(scan(companion!.sf)).toEqual([]);
  });

  it("offers suggestions through Autocomplete instead of a native datalist", () => {
    const offenders: string[] = [];
    for (const { path, sf } of files) {
      for (const { tag, line } of scanSuggestionLists(sf))
        offenders.push(`${path}:${line} <${tag}>`);
    }
    expect(offenders, "use ui/autocomplete.tsx").toEqual([]);
  });
});
