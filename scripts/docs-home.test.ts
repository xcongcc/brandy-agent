import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const pages = [
  {
    prefix: "",
    actions: [
      ["Install brandy", "/guide/install"],
      ["Explore the interface", "/guide/interface"],
    ],
  },
  {
    prefix: "/zh",
    actions: [
      ["安装 brandy", "/zh/guide/install"],
      ["认识界面", "/zh/guide/interface"],
    ],
  },
];

for (const { prefix, actions } of pages) {
  test(`homepage ${prefix || "/"} hero links stay in their language`, () => {
    const links: { text: string; href: string | null }[] = [];
    new HTMLRewriter()
      .on("a.rp-home-hero__action", {
        element(element) {
          links.push({ text: "", href: element.getAttribute("href") });
        },
        text(chunk) {
          links[links.length - 1].text += chunk.text;
        },
      })
      .transform(readFileSync(`docs-user-build${prefix}/index.html`, "utf8"));
    expect(links.map(({ text, href }) => [text.trim(), href])).toEqual(actions);
  });
}
