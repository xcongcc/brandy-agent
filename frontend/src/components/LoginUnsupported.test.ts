import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { LoginUnsupportedNote } from "./LoginUnsupported";

test("terminal sign-in help is usable without an external site", () => {
  const html = renderToStaticMarkup(createElement(LoginUnsupportedNote));
  expect(html).toContain("PI_CODING_AGENT_DIR");
  expect(html).toContain(String.raw`\.brandy-agent\agent`);
  expect(html).toContain("pi auth login");
  expect(html).not.toContain("href=");
});
