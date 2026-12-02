import { afterEach, describe, expect, it } from "vitest";

import { pathName, workspaceAt } from "./paths";
import { setPlatform } from "./platform";
import { frontendSources } from "./source-files";

afterEach(() => setPlatform(""));

describe("pathName", () => {
  it.each([
    ["C:\\Users\\me\\proj", "proj"],
    ["C:\\Users\\me\\proj\\", "proj"],
    ["C:/Users/me/proj", "proj"],
    ["C:\\", "C:\\"],
    ["C:", "C:"],
    ["C:/", "C:/"],
    ["\\\\server\\share", "\\\\server\\share"],
    ["\\\\server\\share\\", "\\\\server\\share\\"],
    ["\\\\server\\share\\dir\\", "dir"],
    ["\\\\?\\C:\\long\\x", "x"],
    ["\\\\?\\C:\\", "\\\\?\\C:\\"],
    ["\\\\?\\UNC\\srv\\share", "\\\\?\\UNC\\srv\\share"],
    ["\\\\?\\UNC\\srv\\share\\x", "x"],
    ["/Users/me/p", "p"],
    ["/", "/"],
    ["", ""],
  ])("on Windows, %s is %s", (path, name) => {
    setPlatform("windows");
    expect(pathName(path)).toBe(name);
  });

  it.each([
    ["/home/me/a\\b", "a\\b"],
    ["/home/me/proj/", "proj"],
    ["/home/me/proj", "proj"],
    ["//", "//"],
    ["/", "/"],
    ["", ""],
  ])("on macOS and Linux, %s is %s", (path, name) => {
    for (const platform of ["darwin", "linux"]) {
      setPlatform(platform);
      expect(pathName(path)).toBe(name);
    }
  });
});

describe("workspaceAt", () => {
  it("returns the known project for a path", () => {
    const known = { path: "C:\\work\\api", lastOpened: "2026-01-01T00:00:00Z" };
    expect(workspaceAt("C:\\work\\api", [known])).toBe(known);
  });

  it("makes a project for a path it does not know", () => {
    setPlatform("windows");
    const ws = workspaceAt("C:\\Users\\me\\proj");
    expect(ws.path).toBe("C:\\Users\\me\\proj");
    expect(pathName(ws.path)).toBe("proj");
  });
});

// Project and file names come from pathName, which knows Windows separators and roots.
it("does not split paths on / by hand", () => {
  const offenders = Object.entries(frontendSources())
    .filter(([, text]) => /\.split\(\s*["']\/["']\s*\)\s*\.pop\(\)/.test(text))
    .map(([path]) => path);
  expect(offenders).toEqual([]);
});
