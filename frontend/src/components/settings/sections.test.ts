import { afterEach, describe, expect, it } from "vitest";

import { setLocale } from "../../lib/i18n";
import { filterSections, SECTIONS } from "./sections";

afterEach(() => setLocale("en"));

const ids = (query: string) => filterSections(query).map((entry) => entry.id);

describe("filterSections", () => {
  it("returns every section in table order for an empty or blank query", () => {
    expect(filterSections("")).toBe(SECTIONS);
    expect(filterSections("   ")).toBe(SECTIONS);
  });

  it("matches labels and keywords in English, case-insensitively", () => {
    expect(ids("palette")).toEqual(["appearance"]);
    expect(ids("THINKING LEVEL")).toEqual(["defaults"]);
    expect(ids("Add package")).toEqual(["extensions"]);
  });

  it("matches aliases as written", () => {
    expect(ids("mcp.json")).toEqual(["mcp"]);
    expect(ids("tts")).toEqual(["voice"]);
  });

  it("matches copy in the app language as well as English", () => {
    setLocale("zh");
    expect(ids("色板")).toEqual(["appearance"]);
    expect(ids("palette")).toEqual(["appearance"]);
  });

  it("returns nothing when no section matches", () => {
    expect(ids("no such setting")).toEqual([]);
  });
});
