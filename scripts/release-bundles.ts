import { spawnSync } from "node:child_process";
import { createHash, createPublicKey, verify } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const platforms = ["darwin", "linux", "windows"] as const;
type Platform = (typeof platforms)[number];
const architectures = ["amd64", "arm64"] as const;
const noticeFiles = {
  LICENSE: "LICENSE",
  "NOTICE.md": "NOTICE.md",
  "THIRD_PARTY_NOTICES.md": ".cache/release-notices/THIRD_PARTY_NOTICES.md",
};

function run(program: string, args: string[], input?: Buffer): Buffer {
  const result = spawnSync(program, args, { input, maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) {
    throw new Error(`${program} ${args.join(" ")}: ${result.error ?? result.stderr.toString()}`);
  }
  return result.stdout;
}

export function checkPackage(
  path: string,
  platform: Platform,
  expected: Record<string, Buffer>,
): void {
  function checkNotices(read: (name: string) => Buffer): void {
    for (const [name, contents] of Object.entries(expected)) {
      if (!read(name).equals(contents)) throw new Error(`${path}: incorrect ${name}`);
    }
  }
  if (path.endsWith(".dmg")) {
    const mount = mkdtempSync(join(tmpdir(), "brandy-release-"));
    try {
      run("hdiutil", [
        "attach",
        "-readonly",
        "-nobrowse",
        "-noautoopen",
        "-mountpoint",
        mount,
        path,
      ]);
      try {
        checkNotices((name) =>
          readFileSync(join(mount, "brandy-agent.app/Contents/Resources", name)),
        );
      } finally {
        run("hdiutil", ["detach", mount]);
      }
    } finally {
      rmdirSync(mount);
    }
  } else if (path.endsWith(".exe")) {
    checkNotices((name) => run("7z", ["x", "-so", "-y", path, name]));
  } else if (path.endsWith(".deb") || path.endsWith(".rpm")) {
    let payload: Buffer | undefined;
    if (path.endsWith(".deb")) {
      const entries = run("ar", ["t", path]).toString().split("\n");
      const data = entries.find((name) => /^data\.tar\.(gz|xz|zst)$/.test(name));
      if (!data) throw new Error(`${path}: missing Debian payload`);
      payload = run("ar", ["p", path, data]);
    }
    checkNotices((name) =>
      run("bsdtar", ["-xOf", payload ? "-" : path, `./opt/brandy-agent/${name}`], payload),
    );
  } else {
    const prefix = platform === "darwin" ? "brandy-agent.app/Contents/Resources/" : "";
    checkNotices((name) => run("tar", ["-xOzf", path, `${prefix}${name}`]));
  }
}

export function assets(
  platform: Platform,
  version: string,
  arch: (typeof architectures)[number],
): string[] {
  const stem = `brandy-agent-${version}`;
  const target = `${platform}-${arch}`;
  const installers =
    platform === "darwin"
      ? [`${stem}-${arch}.dmg`]
      : platform === "windows"
        ? [`brandy-agent-setup-${version}-${arch}.exe`]
        : [
            `brandy-agent_${version}_${arch}.deb`,
            `${stem}-1.${arch === "amd64" ? "x86_64" : "aarch64"}.rpm`,
          ];
  return [
    ...installers,
    `${stem}-${target}.tar.gz`,
    `update-${target}.json`,
    platform === "windows" ? "install.ps1" : "install.sh",
  ];
}

// The Debian version mygo gives a package: a prerelease sorts before its
// release with "~" (0.1.0-rc.2 is 0.1.0~rc.2).
export function debVersion(version: string): string {
  let v = version.replace(/^v/, "");
  const dash = v.indexOf("-");
  if (dash >= 0) v = `${v.slice(0, dash)}~${v.slice(dash + 1).replaceAll("-", ".")}`;
  return v.replaceAll("+", "~");
}

// The rpm version mygo gives a package: 0.1.0-rc.2 is 0.1.0~rc.2.
export function rpmVersion(version: string): string {
  const [rest, build] = version.replace(/^v/, "").split(/\+(.*)/s);
  const dash = rest.indexOf("-");
  let v = dash < 0 ? rest : `${rest.slice(0, dash)}~${rest.slice(dash + 1)}`;
  if (build) v += `+${build}`;
  v = v.replace(/[^A-Za-z0-9._+~^]+/g, "_");
  return v === "" ? "0" : v;
}

// The file mygo writes for a release asset. The Linux packages carry the
// package manager's version in their names; the release keeps the SemVer
// name its download table links to, which has no "~".
export function builtName(name: string, version: string): string {
  if (name.endsWith(".deb")) return name.replace(`_${version}_`, `_${debVersion(version)}_`);
  if (name.endsWith(".rpm")) return name.replace(`-${version}-1.`, `-${rpmVersion(version)}-1.`);
  return name;
}

function digest(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

type Index = { version: string; commit: string; assets: Record<string, string> };

function stage(
  platform: Platform,
  build: string,
  output: string,
  version: string,
  commit: string,
  repository: string,
): void {
  const rawPublicKey = Buffer.from(process.env.BRANDY_AGENT_UPDATE_PUBLIC_KEY ?? "", "base64");
  if (rawPublicKey.length !== 32) throw new Error("stage requires the 32-byte update public key");
  const key = createPublicKey({
    key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), rawPublicKey]),
    format: "der",
    type: "spki",
  });
  mkdirSync(output);
  const index: Index = { version, commit, assets: {} };
  const expectedNotices = Object.fromEntries(
    Object.entries(noticeFiles).map(([name, file]) => [name, readFileSync(file)]),
  );
  for (const arch of architectures) {
    const target = `${platform}-${arch}`;
    const dir = join(build, target);
    const required = assets(platform, version, arch);
    for (const name of required) {
      const file = join(dir, builtName(name, version));
      if (name.startsWith("update-")) {
        const manifest = JSON.parse(readFileSync(file, "utf8"));
        const archive = `brandy-agent-${version}-${target}.tar.gz`;
        const archiveBytes = readFileSync(join(output, archive));
        const sha256 = createHash("sha256").update(archiveBytes).digest();
        if (
          manifest.version !== version ||
          manifest.url !==
            `https://github.com/${repository}/releases/download/v${version}/${archive}` ||
          manifest.size !== archiveBytes.length ||
          typeof manifest.signature !== "string" ||
          !verify(null, sha256, key, Buffer.from(manifest.signature, "base64"))
        ) {
          throw new Error(`${file}: incorrect update version, target archive, or signature`);
        }
      } else if (!name.startsWith("install.")) {
        checkPackage(file, platform, expectedNotices);
      }
      const hash = digest(file);
      if (index.assets[name] === undefined) {
        copyFileSync(file, join(output, name));
        index.assets[name] = hash;
      } else if (index.assets[name] !== hash) {
        throw new Error(`${file}: differs from the other architecture's ${name}`);
      }
    }
  }
  writeFileSync(join(output, "verified.json"), JSON.stringify(index));
}

export function assemble(input: string, output: string, version: string, commit: string): void {
  mkdirSync(output);
  const hashes = new Map<string, string>();
  for (const platform of platforms) {
    const dir = join(input, `brandy-release-${platform}`);
    const index: Index = JSON.parse(readFileSync(join(dir, "verified.json"), "utf8"));
    if (index.version !== version || index.commit !== commit)
      throw new Error(`${dir}: wrong release version or commit`);
    const required = new Set(architectures.flatMap((arch) => assets(platform, version, arch)));
    for (const name of required) {
      const file = join(dir, name);
      const hash = digest(file);
      if (index.assets[name] !== hash)
        throw new Error(`${file}: changed after package verification`);
      const previous = hashes.get(name);
      if (previous === undefined) {
        copyFileSync(file, join(output, name));
        hashes.set(name, hash);
      } else if (previous !== hash) {
        throw new Error(`${file}: differs from another platform's ${name}`);
      }
    }
  }
  const sums = [...hashes.keys()]
    .sort()
    .map((name) => `${hashes.get(name)}  ${name}`)
    .join("\n");
  writeFileSync(join(output, "SHA256SUMS"), `${sums}\n`);
}

if (import.meta.main) {
  const version = process.env.BRANDY_AGENT_VERSION;
  const commit = process.env.GITHUB_SHA;
  const repository = process.env.GITHUB_REPOSITORY;
  const [action, input, output, system] = process.argv.slice(2);
  if (!version || !commit || !repository || !input || !output)
    throw new Error("missing release version, commit, repository, or artifact directories");
  if (action === "stage" && platforms.includes(system as Platform))
    stage(system as Platform, input, output, version, commit, repository);
  else if (action === "assemble") assemble(input, output, version, commit);
  else throw new Error("use stage <input> <output> <platform> or assemble <input> <output>");
}
