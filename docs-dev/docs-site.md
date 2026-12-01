# Documentation site

English | [简体中文](docs-site.zh.md)

Rspress builds the user guide from `docs-user/en/` and `docs-user/zh/`. English uses `/`; Simplified Chinese uses `/zh/`. Keep routes and navigation in sync across both languages. Engineering notes are not part of the site.

## Develop and build

```sh
bun install --frozen-lockfile
bun run docs:dev
bun run docs:build
bun run docs:preview
```

`docs:build` writes `docs-user-build/`. Check the home, first-run, sign-in, and data pages in both languages. Follow their links and check the browser console for failed assets. Files under `docs-user/public/` can be copied to the output even when no page links to them. Do not put private screenshots or draft assets there. Use synthetic data in any screenshot.

## Deploy

When a production host is approved, set `BRANDY_AGENT_DOCS_SITE_ORIGIN` to its HTTPS origin at build time. Rspress uses it for canonical URLs and the sitemap. Do not set the production origin for local builds. Deploy `docs-user-build/` as a static site; do not edit the output by hand. Serve both language trees and verify them on the production host.

A local build is not proof that the production site exists. Add downloads and published-site links only after their targets are verified. The MIT source license does not cover project artwork; see [copyright and third-party notices](../NOTICE.md).
