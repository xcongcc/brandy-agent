import { spawnSync } from "node:child_process";
import { createHash, createPublicKey, verify } from "node:crypto";
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const platforms = ["darwin", "linux", "windows"] as const;
type Platform = (typeof platforms)[number];
const architectures = ["amd64", "arm64"] as const;
type Arch = (typeof architectures)[number];
const noticeFiles = {
  LICENSE: "LICENSE",
  "NOTICE.md": "NOTICE.md",
  "THIRD_PARTY_NOTICES.md": ".cache/release-notices/THIRD_PARTY_NOTICES.md",
};

function run(program: string, args: string[], input?: Buffer): Buffer {
  const result = spawnSync(program, args, { input, maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) {
    // rpm -K reports a bad digest on stdout only.
    const output = result.stderr.toString() || result.stdout.toString().slice(0, 4096);
    throw new Error(`${program} ${args.join(" ")}: ${result.error ?? output}`);
  }
  return result.stdout;
}

/**
 * Relative path (with "/") to SHA-256 of every regular file under a
 * directory, with ":x" appended for an executable file when modes count.
 */
export type Tree = Map<string, string>;

// Modes count for the Linux archive and packages. 7z does not restore file
// modes from an NSIS installer, so the Windows comparison ignores them.
function hashTree(root: string, modes: boolean): Tree {
  const tree: Tree = new Map();
  const walk = (dir: string, prefix: string) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      const stat = lstatSync(path);
      if (stat.isDirectory()) walk(path, `${prefix}${name}/`);
      else if (stat.isFile())
        tree.set(`${prefix}${name}`, digest(path) + (modes && stat.mode & 0o111 ? ":x" : ""));
      else throw new Error(`${path}: not a regular file or directory`);
    }
  };
  walk(root, "");
  return tree;
}

function withTemp<T>(use: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "brandy-release-"));
  try {
    return use(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The files an update archive unpacks to. */
export function archiveTree(path: string, modes: boolean): Tree {
  return withTemp((dir) => {
    run("tar", ["-xzf", path, "-C", dir]);
    return hashTree(dir, modes);
  });
}

// What a Linux package installs outside /opt/brandy-agent, in place of the
// archive's top-level desktop entry and icon.
const linuxArchiveOnly = ["brandy-agent.desktop", "brandy-agent.png"];
const linuxSystemFiles = [
  "usr/share/applications/brandy-agent.desktop",
  "usr/share/icons/hicolor/256x256/apps/brandy-agent.png",
  "usr/share/icons/hicolor/512x512/apps/brandy-agent.png",
];

function differences(label: string, expected: Tree, actual: Tree): string[] {
  const problems: string[] = [];
  for (const [name, hash] of expected) {
    const found = actual.get(name);
    if (found === undefined) problems.push(`${label} is missing ${name}`);
    else if (found !== hash) problems.push(`${label} has different bytes or mode for ${name}`);
  }
  for (const name of actual.keys())
    if (!expected.has(name)) problems.push(`${label} has unexpected ${name}`);
  return problems;
}

/**
 * Checks that an installer's unpacked files carry exactly the update
 * archive's application files, byte for byte. The NSIS installer adds only
 * its own $PLUGINSDIR; a Linux package puts the application under
 * /opt/brandy-agent and the desktop entry and icons under /usr/share.
 */
export function checkPayload(
  path: string,
  kind: "exe" | "linux",
  archive: Tree,
  payload: Tree,
): void {
  const app: Tree = new Map();
  const system: string[] = [];
  for (const [name, hash] of payload) {
    if (kind === "exe") {
      if (!name.startsWith("$PLUGINSDIR/")) app.set(name, hash);
    } else if (name.startsWith("opt/brandy-agent/")) {
      app.set(name.slice("opt/brandy-agent/".length), hash);
    } else {
      system.push(name);
    }
  }
  const expected = new Map(archive);
  const problems: string[] = [];
  if (kind === "linux") {
    for (const name of linuxArchiveOnly) {
      if (!expected.delete(name)) problems.push(`update archive is missing ${name}`);
    }
    const systemProblems = differences(
      "package",
      new Map(linuxSystemFiles.map((name) => [name, ""])),
      new Map(system.map((name) => [name, ""])),
    );
    problems.push(...systemProblems);
  }
  problems.push(...differences("installer", expected, app));
  if (problems.length > 0) throw new Error(`${path}: ${problems.join("; ")}`);
}

function fields(control: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const line of control.split("\n")) {
    const match = /^([A-Za-z-]+):\s*(.*)$/.exec(line);
    if (match) result.set(match[1], match[2].trim());
  }
  return result;
}

/** Checks `dpkg-deb -f` output: name, version, architecture, and GTK/WebKit dependencies. */
export function checkDebControl(path: string, control: string, version: string, arch: Arch): void {
  const field = fields(control);
  const depends = (field.get("Depends") ?? "")
    .split(",")
    .map((clause) => clause.split("|").map((alt) => alt.replace(/\(.*\)/, "").trim()));
  const problems = [
    field.get("Package") !== "brandy-agent" && "Package is not brandy-agent",
    field.get("Version") !== debVersion(version) && `Version is not ${debVersion(version)}`,
    field.get("Architecture") !== arch && `Architecture is not ${arch}`,
    !depends.some((alts) => alts.includes("libgtk-3-0")) && "Depends lacks libgtk-3-0",
    !depends.some((alts) => alts.includes("libwebkit2gtk-4.1-0")) &&
      "Depends lacks libwebkit2gtk-4.1-0",
  ].filter(Boolean);
  if (problems.length > 0) throw new Error(`${path}: ${problems.join("; ")}`);
}

export const rpmQueryFormat = "%{NAME}\\n%{VERSION}\\n%{RELEASE}\\n%{ARCH}\\n";

/** Checks `rpm -qp --queryformat rpmQueryFormat` and `--requires` output. */
export function checkRpmHeader(
  path: string,
  header: string,
  requires: string,
  version: string,
  arch: Arch,
): void {
  const [name, rpmVer, release, rpmArch] = header.split("\n");
  const required = requires.split("\n").map((line) => line.trim());
  const expectedArch = arch === "amd64" ? "x86_64" : "aarch64";
  const problems = [
    name !== "brandy-agent" && "Name is not brandy-agent",
    rpmVer !== rpmVersion(version) && `Version is not ${rpmVersion(version)}`,
    release !== "1" && "Release is not 1",
    rpmArch !== expectedArch && `Arch is not ${expectedArch}`,
    ...["libgtk-3.so.0()(64bit)", "libwebkit2gtk-4.1.so.0()(64bit)"]
      .filter((soname) => !required.includes(soname))
      .map((soname) => `Requires lacks ${soname}`),
  ].filter(Boolean);
  if (problems.length > 0) throw new Error(`${path}: ${problems.join("; ")}`);
}

export type Expected = {
  notices: Record<string, Buffer>;
  version: string;
  arch: Arch;
  /** The same target's update archive; installers must carry its files. */
  archive?: Tree;
};

export function checkPackage(path: string, platform: Platform, expected: Expected): void {
  function checkNotices(read: (name: string) => Buffer): void {
    for (const [name, contents] of Object.entries(expected.notices)) {
      if (!read(name).equals(contents)) throw new Error(`${path}: incorrect ${name}`);
    }
  }
  function installer(kind: "exe" | "linux", unpack: (dir: string) => void): void {
    const { archive } = expected;
    if (!archive) throw new Error(`${path}: no update archive to compare the installer with`);
    withTemp((dir) => {
      unpack(dir);
      const app = kind === "exe" ? dir : join(dir, "opt/brandy-agent");
      checkNotices((name) => readFileSync(join(app, name)));
      checkPayload(path, kind, archive, hashTree(dir, kind === "linux"));
    });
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
    installer("exe", (dir) => run("7z", ["x", "-y", `-o${dir}`, path]));
  } else if (path.endsWith(".deb")) {
    checkDebControl(
      path,
      run("dpkg-deb", ["-f", path]).toString(),
      expected.version,
      expected.arch,
    );
    installer("linux", (dir) => run("dpkg-deb", ["-x", path, dir]));
  } else if (path.endsWith(".rpm")) {
    withTemp((db) => {
      // A private database: querying a file needs none, and the runner may have no /var/lib/rpm.
      const rpm = (...args: string[]) => run("rpm", ["--dbpath", db, ...args, path]).toString();
      rpm("-K", "--nosignature");
      checkRpmHeader(
        path,
        rpm("-qp", "--queryformat", rpmQueryFormat),
        rpm("-qp", "--requires"),
        expected.version,
        expected.arch,
      );
    });
    installer("linux", (dir) => run("bsdtar", ["-xf", path, "-C", dir]));
  } else {
    const prefix = platform === "darwin" ? "brandy-agent.app/Contents/Resources/" : "";
    checkNotices((name) => run("tar", ["-xOzf", path, `${prefix}${name}`]));
  }
}

export function assets(platform: Platform, version: string, arch: Arch): string[] {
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

// publicKey is the update key the manifests were verified against, so
// upload can refuse packages signed with any key but the release's.
type Index = {
  version: string;
  commit: string;
  publicKey: string;
  assets: Record<string, string>;
};

function updatePublicKey(): string {
  const value = process.env.BRANDY_AGENT_UPDATE_PUBLIC_KEY ?? "";
  if (Buffer.from(value, "base64").length !== 32)
    throw new Error("BRANDY_AGENT_UPDATE_PUBLIC_KEY must be the 32-byte update public key");
  return value;
}

function stage(
  platform: Platform,
  build: string,
  output: string,
  version: string,
  commit: string,
  repository: string,
): void {
  const publicKey = updatePublicKey();
  const key = createPublicKey({
    key: Buffer.concat([
      Buffer.from("302a300506032b6570032100", "hex"),
      Buffer.from(publicKey, "base64"),
    ]),
    format: "der",
    type: "spki",
  });
  mkdirSync(output);
  const index: Index = { version, commit, publicKey, assets: {} };
  const expectedNotices = Object.fromEntries(
    Object.entries(noticeFiles).map(([name, file]) => [name, readFileSync(file)]),
  );
  for (const arch of architectures) {
    const target = `${platform}-${arch}`;
    const dir = join(build, target);
    const required = assets(platform, version, arch);
    const archive =
      platform === "darwin"
        ? undefined
        : archiveTree(join(dir, `brandy-agent-${version}-${target}.tar.gz`), platform === "linux");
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
        checkPackage(file, platform, { notices: expectedNotices, version, arch, archive });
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
  const publicKey = updatePublicKey();
  mkdirSync(output);
  const hashes = new Map<string, string>();
  for (const platform of platforms) {
    const dir = join(input, `brandy-release-${platform}`);
    const index: Index = JSON.parse(readFileSync(join(dir, "verified.json"), "utf8"));
    if (index.version !== version || index.commit !== commit)
      throw new Error(`${dir}: wrong release version or commit`);
    if (index.publicKey !== publicKey)
      throw new Error(
        `${dir}: updates verified against another key than BRANDY_AGENT_UPDATE_PUBLIC_KEY`,
      );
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
