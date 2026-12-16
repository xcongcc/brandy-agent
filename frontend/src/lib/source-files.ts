import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * For source guard tests: every `.ts`, `.tsx`, and `.css` file under
 * `frontend/src` except tests and `__fixtures__` (deliberate violations that a
 * guard test checks it reports), keyed by its path from `lib/` ("../styles.css",
 * "../lib/i18n.ts"). It reads the files from disk, because Vitest does not
 * process CSS and a `?raw` glob import of a stylesheet comes back empty.
 */
export function frontendSources(): Record<string, string> {
  // Under jsdom, `URL` resolves against the page, so derive the path from the module path.
  const src = dirname(dirname(fileURLToPath(import.meta.url)));
  const sources: Record<string, string> = {};
  for (const path of readdirSync(src, { recursive: true, encoding: "utf8" })) {
    if (!/\.(ts|tsx|css)$/.test(path) || path.endsWith(".test.ts")) continue;
    if (path.split(/[\\/]/).includes("__fixtures__")) continue;
    sources[`../${path.split("\\").join("/")}`] = readFileSync(join(src, path), "utf8");
  }
  return sources;
}
