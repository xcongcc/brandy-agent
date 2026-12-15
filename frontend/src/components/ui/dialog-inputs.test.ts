// @vitest-environment node
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { API, type Project } from "typescript/unstable/sync";
import type { Node, SourceFile } from "typescript/unstable/ast";
import {
  isCallExpression,
  isIdentifier,
  isJsxAttribute,
  isJsxExpression,
  isJsxOpeningLikeElement,
  isPropertyAccessExpression,
  isStringLiteral,
} from "typescript/unstable/ast/is";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { frontendSources } from "../../lib/source-files";

// Text fields use TextInput and Textarea from field.tsx so size, focus, and labels match. The
// guard parses every component with the TypeScript compiler and rejects a native text-like
// <input> and any <textarea>. Inputs that are not text (file pickers, hidden values, ranges) stay
// allowed here; checkboxes and radios fail the native choice guard below. Only the primitives
// themselves and the composer, whose auto-growing textarea has its own layout, render native text
// controls.
const NON_TEXT_TYPES = new Set(["file", "hidden", "checkbox", "radio", "range"]);
const NATIVE_ALLOWED = new Set(["../components/ui/field.tsx", "../components/Composer.tsx"]);

const src = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
let api: API;
let project: Project;
let files: Array<{ path: string; sf: SourceFile }> = [];

beforeAll(() => {
  api = new API({ cwd: dirname(src) });
  project = api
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

/** The attributes with this name, in source order, each with its element's attribute list. */
function attributes(sf: SourceFile, name: string) {
  const found: Array<{ name: Node; props: Node }> = [];
  const visit = (node: Node) => {
    if (isJsxOpeningLikeElement(node)) {
      for (const prop of node.attributes.properties) {
        if (isJsxAttribute(prop) && sf.text.slice(prop.name.pos, prop.name.end).trim() === name) {
          found.push({ name: prop.name, props: node.attributes });
        }
      }
    }
    node.forEachChild(visit);
  };
  visit(sf);
  return found;
}

/**
 * Whether each attribute sets a prop declared only in files that `where` accepts. The checker
 * types an element's attributes with the props it takes: React's DOM attribute types
 * (`@types/react`) for an HTML element or a primitive that passes its props on to one, and the
 * component's own props type for a prop such as FormSection's `title` heading.
 */
function declaredIn(found: Array<{ name: Node; props: Node }>, where: (path: string) => boolean) {
  return found.map(({ name, props }) => {
    const type = project.checker.getContextualType(props as never);
    const text = (name as { text?: string }).text ?? "";
    const prop = type && project.checker.getPropertyOfType(type, text);
    if (!prop) throw new Error(`the checker does not resolve the ${text} prop`);
    return prop.declarations.length > 0 && prop.declarations.every((d) => where(d.path));
  });
}

const reactDom = (path: string) => path.includes("/@types/react/");

/** `title` attributes that reach an HTML element, where the engine shows a native tooltip. */
function nativeTitles(sf: SourceFile) {
  const titles = attributes(sf, "title");
  return declaredIn(titles, reactDom)
    .map((native, i) => (native ? lineOf(titles[i]!.name, sf) : 0))
    .filter(Boolean);
}

const NATIVE_DIALOGS = new Set(["alert", "confirm", "prompt"]);
const domLib = (path: string) => /\/lib\.dom(\.[\w.]+)?\.d\.ts$/.test(path);

/** Identifiers with this text that are called, bare or as a member: `x()` or `a.x()`. */
function calledNames(sf: SourceFile, names: Set<string>) {
  const found: Array<Node & { text: string }> = [];
  const visit = (node: Node) => {
    if (isCallExpression(node)) {
      const callee = node.expression;
      const name = isPropertyAccessExpression(callee) ? callee.name : callee;
      if (isIdentifier(name) && names.has(name.text)) found.push(name);
    }
    node.forEachChild(visit);
  };
  visit(sf);
  return found;
}

/** Calls of the engine's alert, confirm, and prompt, bare or through `window`. */
function nativeDialogCalls(sf: SourceFile) {
  const names = calledNames(sf, NATIVE_DIALOGS);
  if (names.length === 0) return [];
  return project.checker
    .getSymbolAtLocation(names)
    .map((symbol, i) => {
      const name = names[i]!;
      if (!symbol) throw new Error(`the checker does not resolve ${name.text}()`);
      return symbol.declarations.some((d) => domLib(d.path))
        ? `${lineOf(name, sf)} ${name.text}()`
        : "";
    })
    .filter(Boolean);
}

/** Native selects, options, checkboxes, and radios; the Base UI wrappers replace them. */
function nativeChoices(sf: SourceFile) {
  const found: Array<{ tag: string; line: number }> = [];
  const visit = (node: Node) => {
    if (isJsxOpeningLikeElement(node)) {
      const tag = tagName(node, sf);
      const type = tag === "input" ? inputType(node, sf) : undefined;
      if (tag === "select" || tag === "option" || type === "checkbox" || type === "radio") {
        found.push({ tag: type ? `${tag} type="${type}"` : tag, line: lineOf(node, sf) });
      }
    }
    node.forEachChild(visit);
  };
  visit(sf);
  return found;
}

describe("native browser UI", () => {
  it("tells a title that reaches an HTML element from a component's title prop", () => {
    const file = (name: string) => files.find(({ path }) => path.endsWith(name))!.sf;
    // FormSection, DialogHeader, and ConfirmDialog take `title` as their own prop.
    const settings = file("/settings/AppearanceSection.tsx");
    const sections = attributes(settings, "title");
    expect(sections.length).toBeGreaterThan(0);
    expect(declaredIn(sections, reactDom).every((native) => !native)).toBe(true);
    const confirm = file("/settings/ApprovalsSection.tsx");
    expect(declaredIn(attributes(confirm, "title"), reactDom)).toEqual([false, false]);
    // The same lookup resolves a DOM attribute on an HTML element and on Button, which passes
    // its props on to a <button>, to React's DOM types.
    const nav = file("/settings/SettingsNav.tsx");
    const labels = attributes(nav, "aria-label");
    expect(labels.length).toBeGreaterThan(1);
    expect(declaredIn(labels, reactDom).every(Boolean)).toBe(true);
    const ids = attributes(file("/ui/field.tsx"), "htmlFor");
    expect(declaredIn(ids, reactDom).length).toBeGreaterThan(0);
    expect(declaredIn(ids, reactDom).every(Boolean)).toBe(true);
  });

  it("shows tooltips with Tooltip, not a native title", () => {
    const offenders: string[] = [];
    for (const { path, sf } of files) {
      for (const line of nativeTitles(sf)) offenders.push(`${path}:${line} title=`);
    }
    expect(offenders, "use Tooltip from components/ui/tooltip.tsx").toEqual([]);
  });

  it("asks with ConfirmDialog, not the engine's alert, confirm, or prompt", () => {
    const pi = files.find(({ path }) => path === "../components/PiConfigDialog.tsx")!.sf;
    // The panel's own confirm() is not the engine's, and the lookup does find the engine's API.
    expect(calledNames(pi, NATIVE_DIALOGS)).toHaveLength(1);
    expect(nativeDialogCalls(pi)).toEqual([]);
    const diagnostics = files.find(({ path }) =>
      path.endsWith("/settings/DiagnosticsSection.tsx"),
    )!;
    const [writeText] = calledNames(diagnostics.sf, new Set(["writeText"]));
    const symbol = project.checker.getSymbolAtLocation(writeText!);
    expect(symbol?.declarations.some((d) => domLib(d.path))).toBe(true);
    const offenders: string[] = [];
    for (const { path, sf } of files) {
      for (const call of nativeDialogCalls(sf)) offenders.push(`${path}:${call}`);
    }
    expect(offenders, "use ConfirmDialog or a toast").toEqual([]);
  });

  it("uses Select, Checkbox, and the menu radio items instead of native choices", () => {
    const offenders: string[] = [];
    for (const { path, sf } of files) {
      for (const { tag, line } of nativeChoices(sf)) offenders.push(`${path}:${line} <${tag}>`);
    }
    expect(offenders, "use ui/select.tsx, ui/checkbox.tsx, or ui/menu-compat.tsx").toEqual([]);
  });
});

// Settings and pi configuration forms label each control with a shared field: Field,
// StackedField, or InlineField from field.tsx, or CheckboxField. A native <label>, or any native
// form control, in these folders bypasses the shared layout and naming.
const SETTINGS_FORMS = ["../components/settings/", "../components/pi-config/"];
const SETTINGS_NATIVE = new Set(["label", "input", "textarea", "select"]);

describe("settings forms", () => {
  const forms = () =>
    files.filter(({ path }) => SETTINGS_FORMS.some((dir) => path.startsWith(dir)));

  it("covers the settings and pi configuration sections", () => {
    const paths = forms().map(({ path }) => path);
    expect(paths).toContain("../components/settings/AppearanceSection.tsx");
    expect(paths).toContain("../components/settings/VoiceSettings.tsx");
    expect(paths).toContain("../components/pi-config/ProviderForm.tsx");
    expect(paths).toContain("../components/pi-config/ProviderModelRow.tsx");
  });

  it("label controls with the shared field components", () => {
    const offenders: string[] = [];
    for (const { path, sf } of forms()) {
      const visit = (node: Node) => {
        if (isJsxOpeningLikeElement(node) && SETTINGS_NATIVE.has(tagName(node, sf))) {
          offenders.push(`${path}:${lineOf(node, sf)} <${tagName(node, sf)}>`);
        }
        node.forEachChild(visit);
      };
      visit(sf);
    }
    expect(offenders, "use Field, StackedField, InlineField, TextInput, or CheckboxField").toEqual(
      [],
    );
  });
});
