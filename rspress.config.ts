import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { defineConfig } from "@rspress/core";
import { fileURLToPath } from "node:url";

const outDir = "docs-user-build";

export default defineConfig({
  root: "docs-user",
  outDir,
  plugins: [
    {
      name: "project-notices",
      async afterBuild() {
        const dependencies = [
          ["@rspress/core", "LICENSE"],
          ["flexsearch", "LICENSE"],
          ["medium-zoom", "LICENSE"],
          ["nprogress", "License.md"],
          ["react", "LICENSE"],
          ["react-dom", "LICENSE"],
          ["react-router", "LICENSE.md"],
          ["scheduler", "LICENSE"],
        ];
        const notices = await Promise.all(
          dependencies.map(async ([name, file]) => {
            const text = await readFile(`node_modules/${name}/${file}`, "utf8");
            return `## ${name}\n\n${text.trim()}`;
          }),
        );
        await mkdir(`${outDir}/LICENSES`, { recursive: true });
        await Promise.all([
          ...["LICENSE", "NOTICE.md", "LICENSES/Apache-2.0.txt"].map((file) =>
            copyFile(file, `${outDir}/${file}`),
          ),
          writeFile(
            `${outDir}/THIRD_PARTY_NOTICES.md`,
            ["# Third-party notices", ...notices].join("\n\n") + "\n",
          ),
        ]);
      },
    },
  ],
  globalStyles: fileURLToPath(new URL("docs-user/styles/index.css", import.meta.url)),
  lang: "en",
  title: "brandy",
  description:
    "brandy is a desktop coding assistant for organizing conversations, reviewing changes, and approving tool calls.",
  locales: [
    {
      lang: "en",
      label: "English",
      title: "brandy",
      description:
        "brandy is a desktop coding assistant for organizing conversations, reviewing changes, and approving tool calls.",
    },
    {
      lang: "zh",
      label: "简体中文",
      title: "brandy",
      description: "brandy 是一款桌面编程助手，可按项目整理对话、查看代码改动并审批工具调用。",
    },
  ],
  siteOrigin: process.env.BRANDY_AGENT_DOCS_SITE_ORIGIN,
  logo: {
    light: "/brand-wordmark-light.png",
    dark: "/brand-wordmark-dark.png",
    width: 76,
    height: 26,
  },
  head: [["link", { rel: "icon", href: "/icon.png" }]],
  themeConfig: {
    footer: {
      message: "brandy · Source code: MIT",
    },
  },
});
