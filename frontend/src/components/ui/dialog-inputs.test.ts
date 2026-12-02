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

// Dialogs use TextInput and Textarea from field.tsx so size, focus, and labels match. The guard
// parses each component with the TypeScript compiler and, in every file that renders a Dialog
// primitive, rejects a native text-like <input> and any <textarea>. Inputs that are not text
// (file pickers, hidden values, checkboxes, radios, ranges) stay allowed.
const NON_TEXT_TYPES = new Set(["file", "hidden", "checkbox", "radio", "range"]);
const DIALOG_TAG = /^(?:Dialog|AlertDialog)\.\w+$|^DialogSurface$/;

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
  let dialog = false;
  const natives: Array<{ tag: string; line: number }> = [];
  const visit = (node: Node) => {
    if (isJsxOpeningLikeElement(node)) {
      const tag = tagName(node, sf);
      if (DIALOG_TAG.test(tag)) dialog = true;
      const type = tag === "input" ? inputType(node, sf) : undefined;
      if (tag === "textarea" || (tag === "input" && !(type && NON_TEXT_TYPES.has(type)))) {
        const rest = sf.text.slice(node.pos);
        const start = node.pos + rest.length - rest.trimStart().length;
        const line = sf.text.slice(0, start).split("\n").length;
        natives.push({ tag: type ? `${tag} type="${type}"` : tag, line });
      }
    }
    node.forEachChild(visit);
  };
  visit(sf);
  return { dialog, natives };
}

describe("dialog text inputs", () => {
  it("dialogs use TextInput and Textarea instead of native text controls", () => {
    const offenders: string[] = [];
    let dialogs = 0;
    for (const { path, sf } of files) {
      const { dialog, natives } = scan(sf);
      if (!dialog) continue;
      dialogs += 1;
      for (const { tag, line } of natives) offenders.push(`${path}:${line} <${tag}>`);
    }
    expect(dialogs, "the guard found no dialogs; check DIALOG_TAG").toBeGreaterThan(10);
    expect(offenders, "use TextInput or Textarea from components/ui/field.tsx in dialogs").toEqual(
      [],
    );
  });

  it("allows non-text inputs such as the companion avatar file picker", () => {
    const companion = files.find(({ path }) => path.endsWith("/CompanionDialog.tsx"));
    expect(companion).toBeDefined();
    expect(companion!.sf.text).toContain('type="file"');
    expect(scan(companion!.sf)).toEqual({ dialog: true, natives: [] });
  });
});
