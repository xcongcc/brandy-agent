import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";

import type { ReviewRequestView } from "../lib/review";
import { ReviewRequestRow } from "./ReviewRows";

const row = (review: Partial<ReviewRequestView>) =>
  renderToStaticMarkup(
    createElement(ReviewRequestRow, {
      item: {
        kind: "review-request",
        id: "r1",
        review: {
          reviewId: "r",
          target: "uncommitted",
          files: 2,
          partial: 0,
          omittedCount: 0,
          skippedCount: 0,
          truncated: false,
          ...review,
        },
      },
    }),
  );

test("tells files the size limit left out apart from files that cannot be shown", () => {
  const skipped = row({ skippedCount: 3 });
  expect(skipped).toContain(
    "3 untracked files are not shown: they are binary, not regular files, or unreadable.",
  );
  expect(skipped).not.toContain("too large");
  expect(row({ skippedCount: 1 })).toContain("1 untracked file is not shown");

  const cut = row({ truncated: true, omittedCount: 2 });
  expect(cut).toContain("The diff was too large: 2 more files were left out");
  expect(cut).not.toContain("untracked");
  expect(row({})).not.toContain("not shown");
});
