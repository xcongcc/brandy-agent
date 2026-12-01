# 文档站

[English](docs-site.md) | 简体中文

Rspress 从 `docs-user/en/` 和 `docs-user/zh/` 构建用户指南。英文使用 `/`，简体中文使用 `/zh/`。两种语言的路由和导航保持一致。工程文档不随网站发布。

## 本地开发与构建

```sh
bun install --frozen-lockfile
bun run docs:dev
bun run docs:build
bun run docs:preview
```

`docs:build` 写入 `docs-user-build/`。检查两种语言的首页、首次运行、登录和数据页面，跟随页面内的链接，并查看浏览器是否有资源加载错误。即使页面没有引用，`docs-user/public/` 中的文件也可能进入构建产物。不要把内部截图或草稿素材放入该目录。截图使用合成数据。

## 部署

生产域名获批后，在构建时把 `BRANDY_AGENT_DOCS_SITE_ORIGIN` 设为站点的 HTTPS 源地址。Rspress 用它生成规范网址和站点地图。本地构建不要设置生产源地址。将 `docs-user-build/` 作为静态网站部署，不要手工改写产物。部署后，在生产站点核对两种语言。

本地构建不代表网站已经上线。确认下载和站点地址可用之后，再加入链接。源码的 MIT 许可证不覆盖项目图稿，见[版权与第三方声明](../NOTICE.md)。
