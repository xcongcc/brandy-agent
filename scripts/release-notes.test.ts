import { expect, test } from "bun:test";
import { prereleaseBase, prereleaseChangelog, sectionNotes } from "./release-notes";

const changelog = `# Changelog

Intro.

## [0.2.0](https://example.com/compare) (2026-12-24)

- Later.

## v0.1.0 (2026-12-02)

- First.

- Second.

## 0.0.9

- Earlier.
`;

test("finds a prerelease's base version", () => {
  expect(prereleaseBase("0.1.0-rc.2")).toBe("0.1.0");
  expect(prereleaseBase("v0.1.0-rc.2+build.5")).toBe("0.1.0");
  expect(prereleaseBase("0.1.0")).toBeUndefined();
  expect(prereleaseBase("0.1.0+build-5")).toBeUndefined();
});

test("matches sections as mygo does", () => {
  expect(sectionNotes(changelog, "0.1.0")).toBe("- First.\n\n- Second.");
  expect(sectionNotes(changelog, "0.2.0")).toBe("- Later.");
  expect(sectionNotes(changelog.replaceAll("\n", "\r\n"), "0.0.9")).toBe("- Earlier.");
  expect(sectionNotes(changelog, "0.1")).toBe("");
});

test("writes the base notes under the prerelease heading", () => {
  expect(prereleaseChangelog(changelog, "0.1.0-rc.2", "CHANGELOG.md")).toBe(
    "## 0.1.0-rc.2\n\n- First.\n\n- Second.\n",
  );
  expect(sectionNotes(prereleaseChangelog(changelog, "0.2.0-beta.1", "c"), "0.2.0-beta.1")).toBe(
    "- Later.",
  );
});

test("fails without a base section", () => {
  expect(() => prereleaseChangelog(changelog, "0.3.0-rc.1", "CHANGELOG.md")).toThrow(
    'CHANGELOG.md has no notes for 0.3.0: add a "## 0.3.0" section for 0.3.0-rc.1',
  );
  expect(() => prereleaseChangelog(changelog, "0.1.0", "CHANGELOG.md")).toThrow(
    "0.1.0 is not a prerelease",
  );
});
