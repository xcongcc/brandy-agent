import { describe, expect, it } from "vitest";

import { zh } from "./i18n";
import { frontendSources } from "./source-files";

// Source guards for the message table. A missing Chinese entry is a type
// error (`t` takes only a `MessageKey`); these tests catch what types cannot.

const sources = frontendSources();
const code = Object.entries(sources).filter(
  ([path]) => /\.tsx?$/.test(path) && path !== "../lib/i18n.ts",
);

/**
 * Every string literal in the sources: double-quoted strings and templates
 * without `${}`. The formatter writes double quotes, so single-quoted strings
 * are not read; reading them would pair apostrophes in JSX text. Each pattern
 * scans the whole text on its own, so a stray quote of one kind cannot hide a
 * literal of the other.
 */
function literals(): Set<string> {
  const found = new Set<string>();
  for (const [, text] of code) {
    for (const [, body = ""] of text.matchAll(/"((?:[^"\\\n]|\\.)*)"/g)) {
      try {
        found.add(JSON.parse(`"${body}"`) as string);
      } catch {
        found.add(body); // A match inside a regular expression, not a string.
      }
    }
    for (const [, body = ""] of text.matchAll(/`([^`$\\]*)`/g)) found.add(body);
  }
  return found;
}

const placeholders = (text: string) =>
  [...text.matchAll(/\{(\w+)\}/g)]
    .map((m) => m[1] ?? "")
    .sort((a, b) => a.localeCompare(b))
    .join();

// Literal attribute values that are not copy. Each entry is file and value.
const ALLOWED_ATTRIBUTES = new Set([
  // The product name, which is not translated.
  "../components/Sidebar.tsx brandy",
  // Example values in the pi configuration and MCP forms (ids, commands, URLs), not copy.
  "../components/pi-config/ProviderForm.tsx my-provider",
  "../components/pi-config/ProviderForm.tsx https://api.example.com/v1",
  "../components/pi-config/ProviderModelRow.tsx qwen3-coder",
  "../components/pi-config/ProviderModelRow.tsx Qwen3 Coder",
  "../components/pi-config/PiPackages.tsx npm:pi-web-access",
  "../components/MCPDialog.tsx filesystem",
  "../components/MCPDialog.tsx npx",
  "../components/MCPDialog.tsx -y @modelcontextprotocol/server-filesystem .",
  "../components/MCPDialog.tsx https://mcp.example.com/mcp",
]);

describe("message table", () => {
  it("has no entry that the sources never use", () => {
    const used = literals();
    expect(Object.keys(zh).filter((key) => !used.has(key))).toEqual([]);
  });

  it("keeps the placeholders of each English string", () => {
    const mismatched = Object.entries(zh).filter(
      ([source, text]) => placeholders(source) !== placeholders(text),
    );
    expect(mismatched).toEqual([]);
  });
});

describe("copy outside the message table", () => {
  it("does not branch on the language by hand", () => {
    const offenders = code
      .filter(([, text]) => /getLocale\(\)\s*[!=]==?\s*["']zh["']/.test(text))
      .map(([path]) => path);
    expect(offenders).toEqual([]);
  });

  it("does not put English in accessible names, alt text, or placeholders", () => {
    const offenders: string[] = [];
    for (const [path, text] of code) {
      if (!path.endsWith(".tsx")) continue;
      const attributes =
        /\b(?:aria-label|ariaLabel|closeLabel|placeholder|label|description|alt|title)=(?:"([^"]*)"|\{\s*"([^"]*)"\s*\})/g;
      for (const match of text.matchAll(attributes)) {
        const value = match[1] ?? match[2] ?? "";
        if (/\p{L}/u.test(value) && !ALLOWED_ATTRIBUTES.has(`${path} ${value}`)) {
          offenders.push(`${path}: ${match[0]}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
