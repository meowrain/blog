# Blog Admin Backend

A NestJS-based admin panel for a file-based Astro blog. It manages posts, notes, projects, the about page, friends, sponsors and `src/config.ts`, plus categories, tags, content linting and backups. The bundled admin UI is fully offline (no CDN or external fonts) and ships with the backend.

## Features

- **Article Management**: Create, read, update, delete articles with full schema support (`updated`, `thumb`, `pinned`, `series`, `seriesOrder`, `seriesTotal`, custom fields kept verbatim)
- **More Content**: Notes (`src/content/notes`), projects (`src/content/projects`), about page (`src/content/about/about.md`), friends and sponsors (`src/data/*/*.json`)
- **Site Config**: Read and safely patch `src/config.ts` via the TypeScript Compiler API, preserving comments, imports and untouched formatting
- **Category / Tag Management**: Auto-discover from directories and frontmatter, bulk operations, merge/rename
- **Content Lint**: Read-only checks for category/directory mismatches, tag casing duplicates, series order duplicates/gaps, empty descriptions, invalid dates and more
- **Dashboard**: Content counts, series distribution, recent activity, backup and directory health
- **Image Upload Proxy**: Server-side upload endpoint/token (`UPLOAD_ENDPOINT` / `UPLOAD_TOKEN`), never exposed to the browser
- **Backups**: Every write/delete keeps the previous file (posts and all other areas), listable and restorable; deletes offer one-click undo
- **Offline Admin Panel**: Vanilla ES modules + CSS, local Markdown renderer and icon set
- **File-based Storage**: No database required - uses markdown/JSON/TS files directly

## Setup

### Prerequisites

- Node.js 18+ and pnpm
- Existing Astro blog with markdown articles in `src/content/posts/`

### Installation

1. Navigate to the backend directory:
```bash
cd backend
```

2. Install dependencies:
```bash
pnpm install
```

3. Start the development server:
```bash
pnpm run start:dev
```

The backend will start on `http://localhost:3009` (override with `PORT`).

### Access the Admin Panel

Open your browser and navigate to:
- **Admin Panel**: `http://localhost:3009/admin/`
- **API Base URL**: `http://localhost:3009/api/`

## Frontmatter Schema

Articles use the following YAML frontmatter format (full `src/content/config.ts` posts schema):

```yaml
---
title: Article Title
published: 2025-01-19T12:00:00
updated: 2025-01-20T12:00:00
description: Article description
image: https://example.com/image.jpg
thumb: /covers/thumb.webp
tags: [tag1, tag2, tag3]
category: Category/Subcategory   # or [Category/Subcategory, Other]
series: JUC
seriesOrder: 1
seriesTotal: 10
pinned: false
draft: false
lang: zh_CN
---
```

All unknown frontmatter keys (including build-generated `prevTitle` / `prevSlug` / `nextTitle` / `nextSlug` and user-added fields) are preserved verbatim on every write. `category` accepts either a string (`A > B` display form) or an array of strings.

Other content:

- Notes: `published`, optional `title`, `tags`, `draft`, `pinned`, `mood`, `location`, `unlockAt`
- Projects: `title`, `description`, `url`, `repo`, `cnb`, `icon`, `logo`, `image`, `tags`, `status` (`active|wip|archived`), `featured`, `order`, `published`, `draft`
- About: single `about.md` with `title`, `description`, `updated` + Markdown body
- Friends / Sponsors: one JSON file per entry under `src/data/friends` / `src/data/sponsors`; file name is the entry id

## API Endpoints

### Articles

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/articles` | List articles (pagination, filtering, sorting) |
| GET | `/api/articles/*path` | Get single article |
| POST | `/api/articles` | Create new article |
| PATCH | `/api/articles/*path` | Update article (metadata, body, optional move/rename) |
| DELETE | `/api/articles/*path` | Delete article (returns its `backupPath`) |
| PATCH | `/api/articles/*path/toggle-draft` | Toggle draft status |
| POST | `/api/articles/bulk` | Bulk operations |

`*path` is the article's path relative to `POSTS_DIR`, and may contain slashes (`/api/articles/Java/Spring/Article.md`). Clients may also send it as one `encodeURIComponent`-escaped segment.

Notes:
- `POST /api/articles` answers **409 Conflict** when the generated path already exists; send `overwrite: true` to replace it (the previous file is backed up first).
- In an update, `category` only rewrites frontmatter; **`newCategory` moves the file**, and `newTitle` renames it. Moving onto an existing article answers 409. Send `null` for `updated` / `seriesOrder` / `seriesTotal` to clear them.
- Bulk `operation` values: `delete`, `update_category`, `add_tag`, `remove_tag`, `set_draft`, `set_pinned`, `set_series`, `set_lang`.

#### Query Parameters (GET /api/articles)

| Parameter | Type | Description |
|-----------|------|-------------|
| `page` | number | Page number (default: 1) |
| `limit` | number | Items per page (default: 20, max: 100) |
| `category` | string | Filter by category (subtree) |
| `tag` | string | Filter by tag (case-insensitive) |
| `search` | string | Search in title, description, tags, category, series |
| `draft` | string | Filter by status ("true", "false", or "all") |
| `pinned` | string | Filter by pinned ("true" / "false") |
| `series` | string | Exact series name, or `__none__` for articles outside any series |
| `lang` | string | Filter by language |
| `sortBy` | string | `published` (default), `updated`, `title`, `path`, `seriesOrder`, `created` |
| `order` | string | `desc` (default) or `asc` |

Unknown query parameters are rejected with 400.

### Notes / Projects / About

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/notes` | List notes (`search`, `tag`, `mood`, `draft`, `pinned`, `sortBy`, `order`) |
| GET | `/api/notes/tags` | Note tag counts |
| POST | `/api/notes` | Create note |
| GET | `/api/notes/:path` | Get note |
| PATCH | `/api/notes/:path` | Update note (supports `newSlug` rename) |
| PATCH | `/api/notes/:path/toggle-pinned` | Pin / unpin |
| PATCH | `/api/notes/:path/toggle-draft` | Draft / publish |
| DELETE | `/api/notes/:path` | Delete note (returns `backupPath`) |
| GET | `/api/projects` | List projects (`search`, `status`, `tag`, `featured`, `draft`) |
| GET | `/api/projects/tags` | Project tag counts |
| POST | `/api/projects` | Create project |
| GET | `/api/projects/:path` | Get project |
| PATCH | `/api/projects/:path` | Update project (supports `newSlug` rename, `clearOrder`) |
| PATCH | `/api/projects/:path/toggle-draft` | Draft / publish |
| PATCH | `/api/projects/:path/toggle-featured` | Featured on/off |
| DELETE | `/api/projects/:path` | Delete project |
| GET | `/api/about` | Read `about.md` (`exists: false` when missing) |
| PUT | `/api/about` | Create/update `about.md` |

### Friends / Sponsors

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/friends` | List friend entries (`search`) |
| POST | `/api/friends` | Create (`id`, `name`, `avatar`, `description`, `url`) |
| GET | `/api/friends/:id` | Get one entry |
| PATCH | `/api/friends/:id` | Update one entry |
| DELETE | `/api/friends/:id` | Delete (returns `backupPath`) |
| GET | `/api/sponsors` | List sponsor entries (`search`) |
| POST | `/api/sponsors` | Create (`id`, `name`, `avatar`, `date`, `amount`) |
| GET | `/api/sponsors/:id` | Get one entry |
| PATCH | `/api/sponsors/:id` | Update one entry |
| DELETE | `/api/sponsors/:id` | Delete (returns `backupPath`) |

`:id` is the JSON file name without `.json`.

### Site Config, Dashboard, Lint, Uploads

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/site-config` | Evaluated exports, source, and field metadata (`sections`) |
| PATCH | `/api/site-config` | Patch by key path, e.g. `{ "siteConfig.themeColor.hue": 200 }` |
| GET | `/api/dashboard` | Aggregated counts, series, recent content, backups, health |
| GET | `/api/lint` | Content health report (`collections=posts,notes,...` optional) |
| GET | `/api/uploads/config` | `{ enabled, maxBytes, field }` |
| POST | `/api/uploads/image` | Multipart `image` upload proxied to `UPLOAD_ENDPOINT` |
| GET | `/api/imgbed/status` | img-bed-service probe result: running / managed / url / repo / branch / upload config |
| POST | `/api/imgbed/start` | Start img-bed-service via `start.sh start` (no-op if already running) |
| POST | `/api/imgbed/stop` | Stop img-bed-service via `start.sh stop` |
| POST | `/api/imgbed/restart` | Restart img-bed-service via `start.sh restart` |

`PATCH /api/site-config` only accepts keys declared in `src/site-config/config-schema.ts`. The file is patched with minimal text edits (comments, imports, `LinkPreset.Home`-style references and untouched formatting survive), then re-parsed and re-evaluated before writing; the previous version is backed up under the `@config` area. Files using expressions that cannot be statically evaluated are reported in `unsupported` and read-only.

### Backup, Health and Meta

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/health` | Liveness plus whether `POSTS_DIR` is readable (always unauthenticated) |
| GET | `/api/meta` | Version, category separators, backup retention, `authRequired`, upload capability |
| GET | `/` | Backend name/version/status |
| GET | `/api/backups` | List stored backups (`page`, `limit`); items include `area` |
| POST | `/api/backups/restore` | Restore one backup by `backupPath` (optional `sourcePath`) |
| POST | `/api/backups/prune` | Delete backups older than `retentionDays` (1-3650) |

Every write (create, update, move, delete) across all content areas stores the previous file under `BACKUPS_DIR/YYYYMMDD/<action>/`. Posts keep the unprefixed layout; other areas tag the source with `@notes/`, `@projects/`, `@about/`, `@friends/`, `@sponsors/` or `@config/` and restore back to the matching directory. A retention sweep runs at startup and then once a day.

### Response Envelopes

Paged reads:

```json
{ "data": [], "total": 138, "page": 1, "limit": 20, "totalPages": 7 }
```

Mutations - `POST /api/articles/bulk` reports `success`, while the tag and category
endpoints report `count`; in both cases `total === success|count + skipped + failed`
always holds:

```json
{ "total": 3, "success": 1, "skipped": 1, "failed": 1, "failures": [{ "path": "Missing.md", "reason": "File not found: Missing.md" }] }
```

Errors:

```json
{ "code": "NOT_FOUND", "message": "...", "details": {}, "requestId": "…", "timestamp": "…", "path": "…" }
```

Every response carries an `x-request-id` header (echoing a client-supplied one when
sanitary), and the same id appears in every log line produced while handling it.

### Categories

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/categories` | List all categories with article counts |
| GET | `/api/categories/tree` | Nested category tree |
| GET | `/api/categories/:name` | Get category details |
| GET | `/api/categories/:name/articles` | Paged articles in a category |
| PATCH | `/api/categories/rename` | Rename or move a category (`oldName`, `newName`) |
| DELETE | `/api/categories/:name` | Delete a category |

`:name` accepts a full path (`Java/Spring`, or `Java%2FSpring`) or just its last
segment; the latter must be unique, otherwise the request is rejected with a list of
the matching paths. Category matching is case-sensitive. An article counts towards
each of its ancestor directories.

`DELETE` refuses to silently drop articles: send `?deleteArticles=true` or
`?moveTo=<category>`, and nothing happens without one of the two (400).

### Tags

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/tags` | List all tags |
| GET | `/api/tags/popular` | Get popular tags (`limit`) |
| GET | `/api/tags/suggest` | Tag suggestions (`q`, `limit`) |
| GET | `/api/tags/:name` | Get tag details |
| GET | `/api/tags/:name/articles` | Paged articles by tag (`page`, `limit`) |
| GET | `/api/tags/:name/related` | Co-occurring tags (`limit`) |
| PATCH | `/api/tags/:name` | Rename tag (`newName`) |
| DELETE | `/api/tags/:name` | Remove the tag from every article |
| POST | `/api/tags/bulk/add` | Add a tag to `articlePaths` |
| POST | `/api/tags/bulk/remove` | Remove a tag from `articlePaths` |

Tag names are compared case-insensitively but stored with their original casing, so
`PATCH /api/tags/java` with `newName: "Java"` merges both spellings into one tag.

Both article-list endpoints return the same paged envelope as `GET /api/articles`.

## Example API Requests

All examples assume no `API_TOKEN` is set. When it is, add
`-H "Authorization: Bearer $API_TOKEN"` to every request except `/api/health`.

### Create an Article

```bash
curl -X POST http://localhost:3009/api/articles \
  -H "Content-Type: application/json" \
  -d '{
    "title": "My New Article",
    "content": "# Introduction\n\nThis is my article content.",
    "category": "Programming",
    "tags": ["JavaScript", "Node.js"],
    "description": "A tutorial on Node.js",
    "draft": false
  }'
```

The article is written to `Programming/My-New-Article.md`; if that path already exists
the call returns 409 unless the body also has `"overwrite": true`.

### List Articles

```bash
curl "http://localhost:3009/api/articles?page=1&limit=10&category=Java"
```

### Update an Article

```bash
# Moves the file to Linux/Docker-Guide.md and syncs its frontmatter
curl -X PATCH "http://localhost:3009/api/articles/Programming/My-New-Article.md" \
  -H "Content-Type: application/json" \
  -d '{
    "newTitle": "Docker Guide",
    "newCategory": "Linux/Docker",
    "tags": ["JavaScript", "Node.js", "Tutorial"]
  }'
```

### Get Categories

```bash
curl http://localhost:3009/api/categories/tree
```

### Rename a Tag

```bash
curl -X PATCH "http://localhost:3009/api/tags/oldName" \
  -H "Content-Type: application/json" \
  -d '{"newName": "newName"}'
```

### Restore a Deleted Article

```bash
curl "http://localhost:3009/api/backups?limit=5"
curl -X POST http://localhost:3009/api/backups/restore \
  -H "Content-Type: application/json" \
  -d '{"backupPath": "20260101/delete/My-New-Article.md.20260101T000000Z.bak"}'
```

## Development

### Available Scripts

| Command | Description |
|---------|-------------|
| `pnpm run start:dev` | Start development server with hot reload |
| `pnpm run build` | Build for production |
| `pnpm run start:prod` | Start production server |
| `pnpm run lint` | Run linter |
| `pnpm run format` | Format code with Prettier |
| `pnpm test` | Run the unit test suite |

### Project Structure

```
backend/
├── src/
│   ├── admin/              # Admin panel static assets (offline, no CDN)
│   │   └── public/
│   ├── articles/           # Articles module
│   ├── notes/              # Notes module
│   ├── projects/           # Projects module
│   ├── about/              # About page module
│   ├── friends/            # Friends JSON module
│   ├── sponsors/           # Sponsors JSON module
│   ├── site-config/        # src/config.ts AST evaluator + patcher
│   ├── dashboard/          # Overview stats
│   ├── lint/               # Read-only content health checks
│   ├── uploads/            # Image upload proxy
│   ├── categories/         # Categories module
│   ├── tags/               # Tags module
│   ├── common/             # Shared, globally registered services and helpers
│   │   ├── app-logger.ts            # attaches the active requestId to every log line
│   │   ├── api-auth.middleware.ts   # optional bearer gate
│   │   ├── batch.util.ts            # concurrency-limited bulk execution
│   │   ├── constants.ts             # every environment variable lives here
│   │   ├── content-index.service.ts # mtime-keyed index of POSTS_DIR
│   │   ├── file.service.ts          # sole writer to POSTS_DIR, backups, locking
│   │   ├── frontmatter.service.ts
│   │   ├── pagination.util.ts
│   │   ├── path.util.ts             # category path helpers
│   │   └── request-context.ts       # AsyncLocalStorage request scope
│   ├── tags/               # Tags module
│   ├── app.module.ts       # Root module
│   └── main.ts             # Entry point
├── test/
│   └── jest.setup.js       # points the suites at temporary directories
├── package.json
└── tsconfig.json
```

## Configuration

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `3009` | Server port |
| `BLOG_ROOT` | `..` | Repository root used to resolve the defaults below |
| `POSTS_DIR` | `<root>/src/content/posts` | Markdown posts root |
| `NOTES_DIR` | `<root>/src/content/notes` | Notes directory |
| `PROJECTS_DIR` | `<root>/src/content/projects` | Projects directory |
| `ABOUT_DIR` | `<root>/src/content/about` | About page directory (`about.md`) |
| `FRIENDS_DIR` | `<root>/src/data/friends` | Friends JSON directory |
| `SPONSORS_DIR` | `<root>/src/data/sponsors` | Sponsors JSON directory |
| `CONFIG_FILE` | `<root>/src/config.ts` | Site config module edited by `/api/site-config` |
| `BACKUPS_DIR` | `./backups` | Where every write keeps a copy of the previous file |
| `API_TOKEN` | unset | When set, every `/api/*` route except `/api/health` and `/api/favicon.ico` requires `Authorization: Bearer <token>`. `/admin` static assets stay open; the UI asks for the token in-browser. |
| `UPLOAD_ENDPOINT` | unset | Image-bed upload URL used by the same-origin proxy `POST /api/uploads/image`; unset means 503 and the UI disables upload. Put it in `backend/.env` (git-ignored, loaded at startup) |
| `UPLOAD_TOKEN` | unset | Token sent to the image bed server-side only (never shipped to the browser) |
| `UPLOAD_FILE_FIELD` / `UPLOAD_URL_FIELD` | `image` / auto | Multipart field name and optional dotted path to the URL in the upstream JSON |
| `UPLOAD_MAX_BYTES` / `UPLOAD_TIMEOUT_MS` | `31457280` / `60000` | Upload size cap and upstream timeout |
| `IMGBED_DIR` | `<blog>/../img-bed-service` | Locate the bundled img-bed-service (its `start.sh` is called) |
| `IMGBED_AUTOSTART` | `true` (off in tests) | On backend startup, probe the img-bed-service `/healthz` and run `start.sh start` if it is not running |
| `IMGBED_AUTOSTOP` | `true` | On backend shutdown, stop the img-bed-service instance only if this backend started it |
| `IMGBED_URL` | derived from `img-bed-service/.env` (`IMG_HOST`/`IMG_PORT`, default `http://127.0.0.1:8787`) | Health probe / display URL override |
| `MAX_BODY_SIZE` | `10485760` | JSON body ceiling in bytes; larger payloads are rejected with 413 |
| `CORS_ORIGINS` | localhost dev origins | Comma-separated allow-list |
| `INDEX_TTL_MS` | `30000` | How long the built content index may be served before a rebuild |
| `BULK_CONCURRENCY` | `8` | Parallel file operations inside a bulk request |
| `SLOW_REQUEST_MS` | `500` | Requests at or above this duration are logged as warnings |
| `BACKUP_RETENTION_DAYS` | `30` | Age after which backups are pruned |
| `BACKUP_PRUNE_INTERVAL_MS` | `86400000` | Interval between retention sweeps (also runs at startup) |
| `BACKUP_PRUNE_ENABLED` | `true` | Set to `false` to disable the sweep entirely |
`API_TOKEN` protects the API; the bundled admin panel sends it from the browser (stored in localStorage) after prompting on first load.

### img-bed-service lifecycle

The backend owns the image-bed service process (`img-bed-service/start.sh`):

- On startup (`onModuleInit`), if `IMGBED_AUTOSTART` is on and `GET /healthz` on the service is unreachable, it runs `start.sh start` and waits for the port. Failures are logged as a warning; the backend still starts.
- On shutdown (`onApplicationShutdown`), it stops the service only when this backend started it (`managed`), so an instance you launched manually or under systemd is never killed.
- `GET /api/imgbed/status` returns `{ running, reachable, managed, url, healthUrl, repo, branch, baseUrl, uploadEndpointConfigured, serviceDir, message, checkedAt }`.
- The admin panel shows an "img-bed-service" card on the dashboard (status dot, URL, repo/branch, upload proxy readiness, last message) with Start / Restart / Stop / Refresh buttons, and a sidebar link that refreshes the probe on click.

## Admin Panel (Offline UI)

`pnpm run build` copies `src/admin/public` into `dist/admin/public`; `pnpm run start:prod` serves it at `/admin/` (run it from the `backend/` directory). The UI is plain ES modules with a local design system:

```
src/admin/public/
├── index.html        # shell: sidebar + topbar + view outlet
├── styles.css        # light/dark design tokens and components (no Tailwind)
└── js/
    ├── app.js        # router, theme, token dialog, global search
    ├── core.js       # API client, toasts, modals, formatting
    ├── icons.js      # inline SVG icon set
    ├── markdown.js   # local Markdown renderer + sanitizer for previews
    ├── fields.js     # tag input, cover field, datalist helpers
    └── views/        # dashboard, articles, editor, notes, projects,
                      # about, people (friends/sponsors), taxonomy,
                      # site-config, lint-backups
```

Views: 总览 / 内容体检 / 文章 / 碎碎念 / 项目 / 关于页 / 友链 / 赞助 / 分类 / 标签 / 站点配置 / 备份. All state filters live in `location.hash` (`#/articles?category=Java&sort=title:asc`), so refresh and shared links restore the same view. No CDN, web fonts or external scripts are loaded.

## Compatibility

This backend is designed to work with:
- Astro 5.7+ static blog
- Markdown files with YAML frontmatter
- File-based content in `src/content/posts/`

**Note**: The backend does not modify your Astro blog's build process. Articles remain as markdown files and are read directly by Astro's content collections.

## Troubleshooting

### Port Already in Use

If port 3009 is already in use, either:
1. Stop the conflicting process, or
2. Set a different port: `PORT=3010 pnpm run start:dev`

### Articles Not Appearing

- Ensure markdown files are in `src/content/posts/` directory
- Check that files have valid YAML frontmatter
- Verify file permissions
- A wrong `POSTS_DIR` used to look exactly like an empty blog. It now logs
  `Posts directory is missing or unreadable: <path>` at startup - check for that line.
  `GET /api/health` reports the directories the running process is using.

### Empty Category or Tag Lists

Categories and tags are derived from the article index, which is rebuilt when a write
lands, when `POSTS_DIR` changes on disk, or after `INDEX_TTL_MS`. Articles at the root
of `POSTS_DIR` have no category and contribute to no category count.

### 401 on Every Request

`API_TOKEN` is set. Open `/admin/`, enter the token in the prompt (stored in localStorage), or send `Authorization: Bearer <token>` from API clients. `/api/health` stays open.

### Build Errors

- Run `pnpm install` to ensure all dependencies are installed
- Check Node.js version: `node --version` (should be 18+)
- Clear cache: `rm -rf dist` and rebuild

## License

MIT
