import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  archiveTree,
  assemble,
  assets,
  builtName,
  checkDebControl,
  checkPackage,
  checkPayload,
  checkRpmHeader,
  type Tree,
} from "./release-bundles";

const releaseKey = Buffer.alloc(32, 1).toString("base64");
const savedKey = process.env.BRANDY_AGENT_UPDATE_PUBLIC_KEY;
beforeEach(() => {
  process.env.BRANDY_AGENT_UPDATE_PUBLIC_KEY = releaseKey;
});
afterEach(() => {
  if (savedKey === undefined) delete process.env.BRANDY_AGENT_UPDATE_PUBLIC_KEY;
  else process.env.BRANDY_AGENT_UPDATE_PUBLIC_KEY = savedKey;
});

function fixture(use: (root: string) => void): void {
  const prefix = join(realpathSync(tmpdir()), "brandy-release-test-");
  const root = mkdtempSync(prefix);
  if (!root.startsWith(prefix) || root !== realpathSync(root))
    throw new Error("invalid fixture path");
  try {
    use(root);
  } finally {
    if (root === realpathSync(root)) rmSync(root, { recursive: true });
  }
}

test("compares the actual notices inside a portable tarball", () => {
  fixture((root) => {
    const archive = join(root, "app.tar.gz");
    const notices = {
      LICENSE: Buffer.from("source license"),
      "NOTICE.md": Buffer.from("source and artwork credits"),
      "THIRD_PARTY_NOTICES.md": Buffer.from("runtime dependencies"),
    };
    for (const [name, contents] of Object.entries(notices))
      writeFileSync(join(root, name), contents);
    const pack = (...names: string[]) => {
      const result = spawnSync("tar", ["-czf", archive, "-C", root, ...names]);
      expect(result.status).toBe(0);
    };
    const names = Object.keys(notices);
    const expected = { notices, version: "0.1.0", arch: "amd64" as const };
    pack(...names);
    expect(() => checkPackage(archive, "linux", expected)).not.toThrow();
    pack("LICENSE", "NOTICE.md");
    expect(() => checkPackage(archive, "linux", expected)).toThrow("THIRD_PARTY_NOTICES.md");
    writeFileSync(join(root, "THIRD_PARTY_NOTICES.md"), "not the verified notice");
    pack(...names);
    expect(() => checkPackage(archive, "linux", expected)).toThrow(
      "incorrect THIRD_PARTY_NOTICES.md",
    );
  });
});

test("assembles only verified bytes for the current version and commit", () => {
  fixture((root) => {
    const version = "0.1.0";
    const commit = "test-commit";
    for (const platform of ["darwin", "linux", "windows"] as const) {
      const dir = join(root, `brandy-release-${platform}`);
      mkdirSync(dir);
      const all = new Set([
        ...assets(platform, version, "amd64"),
        ...assets(platform, version, "arm64"),
      ]);
      const index: Record<string, string> = {};
      for (const name of all) {
        writeFileSync(join(dir, name), name);
        index[name] = createHash("sha256").update(name).digest("hex");
      }
      writeFileSync(
        join(dir, "verified.json"),
        JSON.stringify({ version, commit, publicKey: releaseKey, assets: index }),
      );
    }
    const staged = join(root, "assembled");
    assemble(root, staged, version, commit);
    const checksums = readFileSync(join(staged, "SHA256SUMS"), "utf8");
    expect(checksums.match(/  install\.sh\n/g)).toHaveLength(1);
    expect(checksums).toContain("brandy-agent-0.1.0-windows-arm64.tar.gz");
    expect(() => assemble(root, join(root, "wrong"), version, "another-commit")).toThrow(
      "wrong release version or commit",
    );
    // Packages verified against a key made for a CI run never reach a release.
    process.env.BRANDY_AGENT_UPDATE_PUBLIC_KEY = Buffer.alloc(32, 2).toString("base64");
    expect(() => assemble(root, join(root, "other-key"), version, commit)).toThrow(
      "another key than BRANDY_AGENT_UPDATE_PUBLIC_KEY",
    );
    process.env.BRANDY_AGENT_UPDATE_PUBLIC_KEY = releaseKey;
    writeFileSync(join(root, "brandy-release-windows", "install.ps1"), "changed");
    expect(() => assemble(root, join(root, "invalid"), version, commit)).toThrow(
      "changed after package verification",
    );
  });
});

test("finds mygo's Linux package files for a prerelease's SemVer asset names", () => {
  expect(builtName("brandy-agent_0.1.0-rc.2_amd64.deb", "0.1.0-rc.2")).toBe(
    "brandy-agent_0.1.0~rc.2_amd64.deb",
  );
  expect(builtName("brandy-agent-0.1.0-rc.2-1.aarch64.rpm", "0.1.0-rc.2")).toBe(
    "brandy-agent-0.1.0~rc.2-1.aarch64.rpm",
  );
  expect(builtName("brandy-agent_1.0.0-beta-2_arm64.deb", "1.0.0-beta-2")).toBe(
    "brandy-agent_1.0.0~beta.2_arm64.deb",
  );
  expect(builtName("brandy-agent-1.0.0-beta-2-1.x86_64.rpm", "1.0.0-beta-2")).toBe(
    "brandy-agent-1.0.0~beta_2-1.x86_64.rpm",
  );
  for (const name of assets("linux", "0.1.0", "amd64")) expect(builtName(name, "0.1.0")).toBe(name);
  for (const name of assets("windows", "0.1.0-rc.2", "arm64"))
    expect(builtName(name, "0.1.0-rc.2")).toBe(name);
});

// The update archive's files, as stage reads them for linux-amd64.
const archive: Tree = new Map([
  ["LICENSE", "l"],
  ["LICENSES/Apache-2.0.txt", "a"],
  ["NOTICE.md", "n"],
  ["THIRD_PARTY_NOTICES.md", "t"],
  [".mygo-files", "m"],
  ["brandy-agent", "b"],
  ["brandy-agent.desktop", "d"],
  ["brandy-agent.png", "p"],
  ["icon.png", "i"],
]);

function linuxPayload(change: (tree: Tree) => void = () => {}): Tree {
  const tree: Tree = new Map();
  for (const [name, hash] of archive)
    if (name !== "brandy-agent.desktop" && name !== "brandy-agent.png")
      tree.set(`opt/brandy-agent/${name}`, hash);
  tree.set("usr/share/applications/brandy-agent.desktop", "D");
  tree.set("usr/share/icons/hicolor/256x256/apps/brandy-agent.png", "P1");
  tree.set("usr/share/icons/hicolor/512x512/apps/brandy-agent.png", "P2");
  change(tree);
  return tree;
}

test("accepts a Linux package that carries exactly the update archive's application", () => {
  expect(() => checkPayload("app.deb", "linux", archive, linuxPayload())).not.toThrow();
});

test.each([
  {
    name: "a missing application file",
    change: (tree: Tree) => tree.delete("opt/brandy-agent/THIRD_PARTY_NOTICES.md"),
    problem: "installer is missing THIRD_PARTY_NOTICES.md",
  },
  {
    name: "different application bytes",
    change: (tree: Tree) => tree.set("opt/brandy-agent/brandy-agent", "other"),
    problem: "installer has different bytes or mode for brandy-agent",
  },
  {
    name: "an extra application file",
    change: (tree: Tree) => tree.set("opt/brandy-agent/debug.log", "x"),
    problem: "installer has unexpected debug.log",
  },
  {
    name: "a missing desktop entry",
    change: (tree: Tree) => tree.delete("usr/share/applications/brandy-agent.desktop"),
    problem: "package is missing usr/share/applications/brandy-agent.desktop",
  },
  {
    name: "a file outside the application and desktop integration",
    change: (tree: Tree) => tree.set("etc/brandy-agent.conf", "x"),
    problem: "package has unexpected etc/brandy-agent.conf",
  },
])("rejects a Linux package with $name", ({ change, problem }) => {
  expect(() => checkPayload("app.deb", "linux", archive, linuxPayload(change))).toThrow(problem);
});

test("rejects a Linux package whose binary lost its executable bit", () => {
  fixture((root) => {
    const app = join(root, "app");
    mkdirSync(app);
    writeFileSync(join(app, "brandy-agent"), "binary");
    chmodSync(join(app, "brandy-agent"), 0o755);
    writeFileSync(join(app, "icon.png"), "icon");
    const archivePath = join(root, "app.tar.gz");
    expect(spawnSync("tar", ["-czf", archivePath, "-C", app, "."]).status).toBe(0);
    const tree = archiveTree(archivePath, true);
    expect(tree.get("brandy-agent")).toEndWith(":x");
    expect(tree.get("icon.png")).not.toEndWith(":x");
    // 7z drops modes, so the Windows comparison reads them from neither side.
    expect(archiveTree(archivePath, false).get("brandy-agent")).not.toEndWith(":x");

    const linux: Tree = new Map(archive);
    linux.set("brandy-agent", tree.get("brandy-agent") ?? "");
    const payload = linuxPayload((files) =>
      files.set("opt/brandy-agent/brandy-agent", tree.get("brandy-agent") ?? ""),
    );
    expect(() => checkPayload("app.deb", "linux", linux, payload)).not.toThrow();
    const lost = linuxPayload((files) =>
      files.set("opt/brandy-agent/brandy-agent", (tree.get("brandy-agent") ?? "").slice(0, -2)),
    );
    expect(() => checkPayload("app.deb", "linux", linux, lost)).toThrow(
      "installer has different bytes or mode for brandy-agent",
    );
  });
});

test("rejects a Linux package whose archive has no desktop entry to install", () => {
  const without = new Map(archive);
  without.delete("brandy-agent.desktop");
  expect(() => checkPayload("app.rpm", "linux", without, linuxPayload())).toThrow(
    "update archive is missing brandy-agent.desktop",
  );
});

test("compares an NSIS installer with the archive, ignoring only its own plugins", () => {
  const windows: Tree = new Map([...archive].filter(([name]) => !name.startsWith("brandy-agent")));
  windows.set("brandy-agent.exe", "e");
  const payload = new Map(windows);
  payload.set("$PLUGINSDIR/System.dll", "s");
  payload.set("$PLUGINSDIR/nsExec.dll", "x");
  expect(() => checkPayload("setup.exe", "exe", windows, payload)).not.toThrow();
  payload.delete("LICENSES/Apache-2.0.txt");
  expect(() => checkPayload("setup.exe", "exe", windows, payload)).toThrow(
    "installer is missing LICENSES/Apache-2.0.txt",
  );
});

test("an installer cannot be checked without its update archive", () => {
  expect(() =>
    checkPackage("setup.exe", "windows", { notices: {}, version: "0.1.0", arch: "amd64" }),
  ).toThrow("no update archive to compare the installer with");
});

// `dpkg-deb -f` output of a mygo package.
const control = `Package: brandy-agent
Version: 0.1.0~ci.1
Architecture: amd64
Maintainer: brandy-agent
Depends: libgtk-3-0 | libgtk-3-0t64, libwebkit2gtk-4.1-0
Description: brandy-agent
 brandy-agent is a desktop application.
`;

test("checks the Debian control fields of a prerelease package", () => {
  expect(() => checkDebControl("a.deb", control, "0.1.0-ci.1", "amd64")).not.toThrow();
  expect(() => checkDebControl("a.deb", control, "0.1.0-ci.1", "arm64")).toThrow(
    "Architecture is not arm64",
  );
  expect(() => checkDebControl("a.deb", control, "0.1.0-ci.2", "amd64")).toThrow(
    "Version is not 0.1.0~ci.2",
  );
  const noWebKit = control.replace(", libwebkit2gtk-4.1-0", "");
  expect(() => checkDebControl("a.deb", noWebKit, "0.1.0-ci.1", "amd64")).toThrow(
    "Depends lacks libwebkit2gtk-4.1-0",
  );
});

// `rpm -qp --queryformat rpmQueryFormat` and `rpm -qp --requires` output.
const header = "brandy-agent\n0.1.0~ci.1\n1\nx86_64\n";
const requires = `libgtk-3.so.0()(64bit)
libwebkit2gtk-4.1.so.0()(64bit)
rpmlib(CompressedFileNames) <= 3.0.4-1
`;

test("checks the rpm header and the GTK and WebKit requirements", () => {
  expect(() => checkRpmHeader("a.rpm", header, requires, "0.1.0-ci.1", "amd64")).not.toThrow();
  expect(() => checkRpmHeader("a.rpm", header, requires, "0.1.0-ci.1", "arm64")).toThrow(
    "Arch is not aarch64",
  );
  expect(() =>
    checkRpmHeader("a.rpm", header.replace("\n1\n", "\n2\n"), requires, "0.1.0-ci.1", "amd64"),
  ).toThrow("Release is not 1");
  const noGtk = requires.replace("libgtk-3.so.0()(64bit)\n", "");
  expect(() => checkRpmHeader("a.rpm", header, noGtk, "0.1.0-ci.1", "amd64")).toThrow(
    "Requires lacks libgtk-3.so.0()(64bit)",
  );
});
