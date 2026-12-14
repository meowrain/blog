# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

**Fuwari** is a personal blog theme built with Astro 5.7, customized for AcoFork. It's a static site generator focused on technical blogging with Chinese language support.

## Common Commands

```bash
# Install dependencies (uses pnpm)
pnpm install

# Development server
pnpm dev        # or pnpm start

# Build for production
pnpm build

# Preview production build
pnpm preview

# Type checking
pnpm type-check

# Create new blog post (creates file in src/content/posts/)
pnpm new-post <title>

# Create a short note (creates file in src/content/notes/)
pnpm new-note [slug]

# Unit tests for pure utils (search-core, personal-core)
pnpm test

# Rebuild the gallery index public/api/i/images.json (pnpm build runs this first).
# Scans public/api/i, or --dir / GALLERY_BED_DIR elsewhere.
# Exits 0 without writing when the image directory is absent (CI has no image bed).
pnpm gallery:index

# Clean unused images from src/content/assets/
pnpm clean

# Format code (uses Biome)
pnpm format

# Lint and fix code (uses Biome)
pnpm lint
```

## Architecture

### Framework & Build System
- **Astro 5.7** - Static site generator with component islands architecture
- **Vite** - Build tool (configured via astro.config.mjs)
- **Output**: Static HTML/CSS/JS to `dist/` directory

### Styling Architecture
- **Tailwind CSS** - Utility-first CSS with Nesting plugin
- **Stylus** - Preprocessor for global styles and CSS variables
- **Theme System**: HSL-based color system with configurable hue in `src/config.ts`
  - Uses CSS custom properties defined in `src/styles/variables.styl`
  - Dark/light mode toggle via `data-theme` attribute

### Component Architecture
- **Svelte 5** - Interactive components (`.svelte` files in `src/components/`)
- **Astro components** - Static components (`.astro` files)
- **Layout hierarchy**: `Layout.astro` (root) → page-specific layouts

### Content System
- **Blog posts**: `src/content/posts/*.md` with frontmatter schema validation
- **Short notes**: `src/content/notes/*.md`, rendered as a timeline at `/notes/` (no per-note page, anchors only)
- **Projects**: `src/content/projects/*.md`, cards at `/projects/` plus `/projects/<slug>/` detail pages
- **About**: `src/content/about/about.md`, single entry rendered at `/about/`
- **Assets**: `src/content/assets/` for images/media
- **Content collections**: Defined in `src/content/config.ts` with TypeScript schemas
- **Personal helpers**: `src/utils/personal-core.ts` (pure, tested) + `src/utils/personal-utils.ts` (collection access)

### Plugin System (src/plugins/)
Custom remark/rehype plugins for Markdown processing:
- `remark-reading-time.mjs` - Calculates reading time
- `remark-excerpt.js` - Generates post excerpts
- `remark-directive-rehype.js` - Parses custom directives
- `rehype-component-admonition.mjs` - GitHub-style callouts (note, tip, warning, etc.)
- `rehype-component-github-card.mjs` - GitHub repo embedding
- `rehype-image-fallback.mjs` - Image fallback on failure
- `rehype-link-card.mjs` - Turns a paragraph holding a single external link into a site card (see below)
- `expressive-code/custom-copy-button.ts` - Custom code block copy button

## Configuration Files

- **`src/config.ts`** - Main site configuration
  - Site metadata (title, description, lang)
  - Theme colors (hue, dark mode)
  - Navigation links
  - Profile info
  - Banner/background settings
  - License, analytics, edit links

- **`astro.config.mjs`** - Build configuration
  - Integrations (Tailwind, Svelte, Swup, Sitemap, Icon)
  - Markdown remark/rehype plugins pipeline
  - Expressive Code settings
  - Redirects
  - Image service (passthrough mode)

- **`tailwind.config.cjs`** - Tailwind configuration
  - Dark mode (`class` strategy)
  - Typography plugin
  - Font family extensions

## Key Integrations

- **Swup** - Page transitions with SPA-like navigation (configured containers: `main`, `#toc`)
- **astro-icon** - Icon system with multiple icon sets (FontAwesome, Simple Icons, Material Symbols)
- **@astrojs/sitemap** - Automatic sitemap generation
- **Expressive Code** - Code highlighting with GitHub dark theme, collapsible sections, line numbers

### AI 助手（两个入口，一套实现）

- `src/pages/chat.astro` → `src/components/chat/ChatPanel.svelte`（`/chat/` 整页）
- `src/components/widget/FindAgent.svelte`（全站右下角悬浮面板，挂在 `Layout.astro`）
- **两者是同一个 ChatPanel**：悬浮壳用 `<ChatPanel embedded ...>`，只负责入口按钮 / 浮层尺寸 / 收起。
  后端统一 `POST /assistant`（`agents/assistant/`）。新增聊天功能只改 ChatPanel 与 `/assistant`，
  两处自动同步 —— 不要再复制一份精简实现。
- 文章页的「讲解 / 出题 / 批改」由 `src/utils/article-context.ts` 从 DOM 抽正文递给后端，
  `read_article` 工具读取；站内工具定义在 `agents/find/_tools.ts` 的 `SITE_TOOLS` / `READ_ARTICLE_TOOL`。
- `agents/find/`（`POST /find`）保留为独立路由，工具定义与 `/assistant` 共用。

## Code Quality

- **Biome** - Primary linter and formatter (replaces ESLint/Prettier)
- **TypeScript** - Strict mode enabled, path aliases configured
- **Type checking**: `pnpm type-check` uses `tsc --noEmit --isolatedDeclarations`

## Content Frontmatter Schema

Posts use this frontmatter format:
```yaml
---
title: Post Title
published: 2024-01-01T12:00:00
description: Post description
image: ./cover.jpg  # Relative to post
tags: [tag1, tag2]
category: Category
series: JUC  # Optional, groups posts into a series with prev/next chapter + progress bar
seriesOrder: 1  # Optional, chapter order inside the series (defaults to published date)
draft: false
lang: zh_CN  # Optional, overrides site default
---
```

Notes and projects use their own schemas:

```yaml
# notes
published: 2026-10-20T23:40:00
title: ""        # optional, falls back to the first sentence
tags: []
mood: ""         # optional
location: ""     # optional
pinned: false
# optional 时间胶囊：到点前只显示「封存中」，客户端倒计时到点自动展开。
# 正文仍在 HTML 里，只是仪式感；封存期间不进 /notes/rss.xml。
unlockAt: 2027-01-01T00:00:00

# projects
title: Project Name
description: One-liner
url: ""                        # optional
repo: ""                       # optional, GitHub
cnb: ""                        # optional, CNB 镜像；卡片/详情页各留一个入口
icon: material-symbols:rocket-launch-outline-rounded
logo: ""                       # optional, 方形项目 logo，如 /projects/<slug>/logo.webp
image: ""                      # optional, 1200x630 封面，卡片顶部与详情页头图
tags: []
status: active                 # active | wip | archived
featured: false
order: 1                       # optional, lower comes first
published: 2026-01-01
```

## Custom Markdown Features

- **GitHub Admonitions**: `> [!NOTE]`, `> [!WARNING]`, etc.
- **Math**: KaTeX support via `$...$` (inline) and `$$...$$` (block)
- **Custom directives**: `:::github[repo](url)` for repo cards
- **Auto TOC**: Generated from headings (configurable depth in `siteConfig.toc.depth`)

### Link cards (独占段落的外链 → 站点卡片)

Written by `src/plugins/rehype-link-card.mjs`, configured by `linkCardConfig` in
`src/config.ts`, styled in `src/styles/markdown-extend.styl` (`.link-card*`).

Turns into a card only when a paragraph `<p>` contains exactly one `http(s)` link
and nothing else (no other text, image or inline code). Both bare URLs and
`[title](url)` work; the link text is used as the card title fallback.

Left untouched: paragraphs with extra text / several links, links inside lists,
blockquotes, tables, headings and admonitions, same-site links (`site` plus its
subdomains), non-`http(s)` protocols, and anything inside code blocks.

```md
https://scoop.sh

[Astro 官方文档](https://docs.astro.build)

<!-- 单条关闭卡片 -->
[Astro 官方文档](https://docs.astro.build){linkcard=false}
```

Metadata (`og:title` / `og:description` / `og:image` / favicon) is fetched **at
build time** — never in the browser, so no CORS problems. Each URL gets 5s
(one retry within that budget), 4 fetched in parallel, and results are cached on disk in
`.link-card-cache/` (gitignored, 7 days). Any timeout, non-200 status or missing
meta degrades to a compact card showing the domain + URL; it only prints
`warn: [link-card] ...`.

**The plugin holds the event loop open while fetching** (`keepAlive`) and caps
each request with a hard deadline on top of the AbortSignal. Without both, a
CI build on a restricted network fails: undici's sockets are `unref`ed, so when
every fetch stalls the loop drains and Node fires `beforeExit`; rollup then
reports `Unexpected early exit. This happens when Promises returned by plugins
cannot resolve.` and the build dies **without Astro printing anything**. This
only shows up on cache-cold machines (`EdgeOne` clones fresh every time) — a
local machine with `.link-card-cache/` never fetches, so it never reproduces.

Global switch: `linkCardConfig.enable` in `src/config.ts` (set `false` to leave
every link alone). For CI builds with restricted egress, set `LINK_CARD=0` in the
environment to skip all fetching without touching the config (read inside the
plugin, because `config.ts` is also imported by client components).

## Deployment

- **Static site**: Builds to `dist/` directory
- **CI/CD**: GitHub Actions for Alibaba Cloud ESA deployment
- **Redirects**: Configured in `astro.config.mjs` redirects section
