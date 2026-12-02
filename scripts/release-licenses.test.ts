import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { checkReviewedNotices, frontendNotice } from "./release-licenses";

const example = { name: "example", version: "1.0.0" };

test("includes notice text for a permitted license", () => {
  expect(frontendNotice({ ...example, identifier: "MIT", text: "Copyright Example" })).toContain(
    "Copyright Example",
  );
});

test("rejects missing license text and unreviewed license expressions", () => {
  expect(() => frontendNotice({ ...example, identifier: "MIT" })).toThrow("missing or unapproved");
  expect(() => frontendNotice({ ...example, identifier: "GPL-3.0-only", text: "license" })).toThrow(
    "missing or unapproved",
  );
});

test("rejects new dependencies and missing notices even with an approved license type", () => {
  const reviewed = "## original@1.0.0 (MIT)\n\nLicense text\n\nRequired notice";
  const digest = createHash("sha256").update(reviewed).digest("hex");
  expect(() => checkReviewedNotices(reviewed, digest)).not.toThrow();
  expect(() => checkReviewedNotices(reviewed.replace("Required notice", ""), digest)).toThrow(
    "desktop notices changed",
  );
  expect(() => checkReviewedNotices(`${reviewed}\n\n## new@1.0.0 (MIT)`, digest)).toThrow(
    "desktop notices changed",
  );
});

test("includes the published text for reviewed package exceptions", () => {
  expect(frontendNotice({ name: "rehype-katex", version: "7.0.1", identifier: "MIT" })).toContain(
    "Copyright (c) 2017 Junyoung Choi",
  );
  expect(() => frontendNotice({ name: "rehype-katex", version: "8.0.0" })).toThrow(
    "missing or unapproved",
  );
});

test("rejects an es-toolkit version whose NOTICE has not been reviewed", () => {
  expect(() =>
    frontendNotice({
      name: "es-toolkit",
      version: "1.54.0",
      identifier: "MIT",
      text: "MIT License",
    }),
  ).toThrow("missing or unapproved license for es-toolkit@1.54.0");
});
