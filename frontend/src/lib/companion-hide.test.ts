import { expect, it } from "vitest";

import { HIDE_GROUPS, shownBreakdown } from "./companion-hide";

const breakdown = {
  system: 100,
  tools: 80,
  skills: 30,
  project: 40,
  sections: { preamble: 20, tools: 50, rules: 25, skills: 30, project_context: 40, cwd: 5 },
};

it("subtracts each hidden section from its row", () => {
  expect(shownBreakdown(breakdown, [])).toEqual(breakdown);
  expect(shownBreakdown(breakdown, undefined)).toEqual(breakdown);
  expect(
    shownBreakdown(breakdown, ["preamble", "tools", "rules", "docs", "project_context", "skills"]),
  ).toMatchObject({ system: 55, tools: 30, skills: 0, project: 0 });
  // An older transcript has no per-section estimate.
  const { sections: _sections, ...old } = breakdown;
  expect(shownBreakdown(old, ["preamble"])).toEqual(old);
});

it("lists the sections in pi's order", () => {
  expect(HIDE_GROUPS.flatMap((group) => group.sections.map((section) => section.name))).toEqual([
    "preamble",
    "tools",
    "rules",
    "docs",
    "addendum",
    "project_context",
    "skills",
  ]);
});
