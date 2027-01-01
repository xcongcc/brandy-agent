import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
const reviewedDigestPath = "LICENSES/desktop-notices.sha256";

export function checkReviewedNotices(report: string, expected: string): void {
  const digest = createHash("sha256").update(report).digest("hex");
  if (digest !== expected) {
    throw new Error(
      `desktop notices changed (${digest}); review versions and license text before updating ${reviewedDigestPath}`,
    );
  }
}

interface Dependency {
  name: string;
  version: string;
  identifier?: string;
  text?: string;
}

const permittedFrontend = new Set(["Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "MIT"]);

function read(path: string): string {
  const text = readFileSync(path, "utf8").trim();
  if (!text) throw new Error(`empty license file: ${path}`);
  return text;
}

export function frontendNotice(dependency: Dependency): string {
  const key = `${dependency.name}@${dependency.version}`;
  let { identifier, text } = dependency;
  switch (key) {
    case "khroma@2.1.0":
      identifier = "MIT";
      break;
    case "fastdom@1.0.12":
      text = read("node_modules/fastdom/README.md").split("\n## License\n")[1]?.trim();
      break;
    case "rehype-katex@7.0.1":
    case "remark-math@6.0.0":
      text = read("LICENSES/remark-math-MIT.txt");
      break;
    case "dompurify@3.5.0":
      identifier = "Apache-2.0";
      text = `Copyright (c) Cure53 and other contributors\n\n${read("LICENSES/Apache-2.0.txt")}`;
      break;
  }
  if (!identifier || !permittedFrontend.has(identifier) || !text?.trim()) {
    throw new Error(`missing or unapproved license for ${key} (${identifier ?? "unknown"})`);
  }
  // es-toolkit ships a NOTICE that the license metadata omits; another version needs a new review.
  if (dependency.name === "es-toolkit" && key !== "es-toolkit@1.53.2")
    throw new Error(`missing or unapproved license for ${key} (NOTICE not reviewed)`);
  const extra =
    dependency.name === "es-toolkit" ? `\n\n${read("node_modules/es-toolkit/NOTICE")}` : "";
  return `## ${key} (${identifier})\n\n${text.trim()}${extra}`;
}

const css = [
  ["tailwindcss", "4.3.5", "LICENSE"],
  ["shadcn", "4.24.1", "LICENSE.md"],
  ["tw-animate-css", "1.5.0", "LICENSE"],
] as const;

const reviewedGoModules = new Set([
  "github.com/charmbracelet/x/conpty@v0.2.0",
  "github.com/creack/pty@v1.1.24",
  "github.com/ebitengine/purego@v0.11.3",
  "github.com/egoist/mygo@v0.11.1",
  "github.com/tailscale/hujson@v0.0.0-20250605163823-992244df8c5a",
  "go.yaml.in/yaml/v3@v3.0.6",
  "golang.org/x/net@v0.65.0",
  "golang.org/x/sys@v0.51.0",
  "golang.org/x/text@v0.45.0",
]);

function go(args: string[], env = process.env): string {
  const result = spawnSync("go", args, { encoding: "utf8", env });
  if (result.status !== 0) throw new Error(result.stderr.trim() || String(result.error));
  return result.stdout.trim();
}

function goNotices(): string[] {
  const goroot = go(["env", "GOROOT"]);
  const notes = new Map<string, string>([[`Go ${go(["env", "GOVERSION"])}`, goroot]]);
  for (const GOOS of ["darwin", "linux", "windows"]) {
    for (const GOARCH of ["amd64", "arm64"]) {
      const packages = go(
        [
          "list",
          "-mod=readonly",
          "-tags=mygo_nodownload,mygo_noinspector",
          "-deps",
          "-f",
          '{{with .Module}}{{if not .Main}}{{.Path}}@{{.Version}}{{"\\t"}}{{.Dir}}{{end}}{{else}}{{.ImportPath}}{{end}}',
          ".",
        ],
        { ...process.env, GOOS, GOARCH, CGO_ENABLED: "0" },
      );
      for (const row of packages.split("\n")) {
        const [key, dir] = row.split("\t");
        if (dir) {
          if (!reviewedGoModules.has(key)) throw new Error(`unreviewed Go module: ${key}`);
          notes.set(key, dir);
        } else if (key.startsWith("vendor/")) {
          const vendor = key.split("/").slice(0, 4).join("/");
          notes.set(vendor, join(goroot, "src", vendor));
        }
      }
    }
  }
  return [...notes.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, dir]) => {
      const names = readdirSync(dir).filter((file) =>
        /^(LICENSE|NOTICE|PATENTS)(\..+)?$/i.test(file),
      );
      if (!names.some((name) => /^LICENSE/i.test(name)))
        throw new Error(`missing Go license: ${key}`);
      return [`## ${key}`, ...names.sort().map((name) => read(join(dir, name)))].join("\n\n");
    });
}

if (import.meta.main) {
  const output = process.argv[2];
  if (!output) throw new Error("expected an output path for third-party notices");
  const modules: Dependency[] = JSON.parse(read("frontend/dist/THIRD_PARTY_FRONTEND.json"));
  if (!modules.length) throw new Error("the bundled frontend license list is empty");
  const notes = modules.map(frontendNotice);
  for (const [name, version, file] of css) {
    const dir = join("node_modules", name);
    const metadata = JSON.parse(read(join(dir, "package.json")));
    if (metadata.version !== version)
      throw new Error(`review CSS license for ${name}@${metadata.version}`);
    notes.push(
      frontendNotice({ name, version, identifier: metadata.license, text: read(join(dir, file)) }),
    );
  }
  for (const [name, version, title, file] of [
    ["katex", "0.19.1", "KaTeX fonts (OFL-1.1)", "KaTeX-fonts-OFL-1.1.txt"],
    [
      "@shikijs/engine-oniguruma",
      "4.6.0",
      "Embedded Oniguruma WebAssembly",
      "vscode-oniguruma.txt",
    ],
    // @streamdown/math 1.1.0 inlines these three packages and no longer depends on them, so the
    // bundle's license list omits them. Another version needs a new look at what it inlines.
    [
      "@streamdown/math",
      "1.1.0",
      "rehype-katex and remark-math, inlined in @streamdown/math (MIT)",
      "remark-math-MIT.txt",
    ],
    [
      "@streamdown/math",
      "1.1.0",
      "micromark-extension-math, inlined in @streamdown/math (MIT)",
      "micromark-extension-math-MIT.txt",
    ],
  ]) {
    if (!modules.some((dep) => dep.name === name && dep.version === version)) {
      throw new Error(`review supplemental notice for ${name}`);
    }
    notes.push(`## ${title}\n\n${read(join("LICENSES", file))}`);
  }
  const report = (
    ["# Third-party notices", ...notes, ...goNotices()].join("\n\n") + "\n"
  ).replaceAll("\r\n", "\n");
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, report);
  checkReviewedNotices(report, read(reviewedDigestPath));
}
