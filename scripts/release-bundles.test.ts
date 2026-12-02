import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assemble, assets, builtName, checkPackage } from "./release-bundles";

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
    pack(...names);
    expect(() => checkPackage(archive, "linux", notices)).not.toThrow();
    pack("LICENSE", "NOTICE.md");
    expect(() => checkPackage(archive, "linux", notices)).toThrow("THIRD_PARTY_NOTICES.md");
    writeFileSync(join(root, "THIRD_PARTY_NOTICES.md"), "not the verified notice");
    pack(...names);
    expect(() => checkPackage(archive, "linux", notices)).toThrow(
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
      writeFileSync(join(dir, "verified.json"), JSON.stringify({ version, commit, assets: index }));
    }
    const staged = join(root, "assembled");
    assemble(root, staged, version, commit);
    const checksums = readFileSync(join(staged, "SHA256SUMS"), "utf8");
    expect(checksums.match(/  install\.sh\n/g)).toHaveLength(1);
    expect(checksums).toContain("brandy-agent-0.1.0-windows-arm64.tar.gz");
    expect(() => assemble(root, join(root, "wrong"), version, "another-commit")).toThrow(
      "wrong release version or commit",
    );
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
