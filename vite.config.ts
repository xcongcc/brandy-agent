import { defineConfig } from "vite-plus";

export default defineConfig({
  fmt: {
    ignorePatterns: [
      ".agents/**",
      "build/**",
      ".mygo/**",
      "frontend/dist/**",
      "frontend/src/mygo.ts",
      "docs-user/**",
      "docs-dev/**",
      "docs-user-build/**",
      "frontend/public/**",
      "resources/**",
      "README.md",
      "CHANGELOG.md",
      // Byte-exact fixtures shared by the Go and bridge tests.
      "internal/companions/testdata/**",
      // Byte-exact models.json fixtures and goldens.
      "internal/piconf/testdata/**",
    ],
  },
  lint: {
    ignorePatterns: [
      ".agents/**",
      "build/**",
      ".mygo/**",
      "frontend/dist/**",
      "frontend/src/mygo.ts",
      "docs-user/**",
      "docs-dev/**",
      "docs-user-build/**",
    ],
    options: {
      typeAware: true,
      typeCheck: true,
    },
    overrides: [
      {
        files: ["frontend/src/components/ExtensionStatusRail.tsx"],
        rules: { "no-control-regex": "off" },
      },
    ],
  },
});
