# MeowRain Blog

基于 [Fuwari](https://github.com/saicaca/fuwari) 二次开发并持续定制的个人技术博客。前端使用 Astro 生成静态站点，内容以 Markdown/MDX 文件维护；仓库内还包含一个 NestJS 管理后台，用于直接管理文章、碎碎念、项目、关于页、友链、赞助、站点配置，以及分类、标签和备份。

线上站点：

- EdgeOne CN: <https://blog.meowrain.cn>
- Global: <https://blog2.meowrain.cn>
- Global: <https://www.meowrain.cn>

> 这个仓库包含较多个人定制，已经不是简单的上游主题模板。若要二次使用，建议先阅读 `src/config.ts`、`astro.config.mjs`、`src/content/config.ts` 和 `backend/README.md`。

## 功能

- Astro 5 静态站点，构建产物可直接部署到任意静态托管平台
- 文章、归档、分类、标签、相册、友链和赞助页面
- 个人主页化：`/about/` 自我介绍、`/projects/` 项目卡片（含详情页）、`/notes/` 碎碎念时间线，首页顶部也有入口
- 年度报告页与归档页「那年今天」卡片：按年聚合写作统计，回看往年同一天发布的文章
- Markdown/MDX 内容集合，带 frontmatter 校验
- 站内搜索：正文分片倒排索引（中文 bigram + 单字），按查询词只拉命中的分片与正文块，中文多关键词 AND、字段加权排序，支持 ⌘K 快捷键及分类/标签筛选
- 系列（合集）导航：用 `series` frontmatter 把同一主题的文章串成系列，正文顶部给出上一章 / 下一章和阅读进度条，`/series/` 汇总全部系列
- 响应式布局、深色/浅色主题和主题色自定义
- Swup 页面过渡、目录、阅读时长、代码高亮和复制按钮
- 移动端目录抽屉与顶部阅读进度条：窄屏下右下角按钮唤出目录，当前章节高亮跟随 IntersectionObserver，页面顶部细条显示正文阅读进度
- 文章分享卡片：复用文章 OG 图，支持系统分享、复制链接和下载卡片
- 数据分享卡：歌单、追番、监控、年度报告页复用同一套 resvg 管线生成分享图
- KaTeX 数学公式、GitHub 风格的提示块和仓库卡片
- 图片画廊、图片放大预览和渐进图片回退
- 音乐页：云函数代理网易云 / QQ 音乐的歌单接口，多个歌单可切，直接播放、歌词滚动（网易云支持私有歌单）
- RSS、Sitemap、robots.txt 和 SEO 元信息
- 可选 NestJS 管理后台：离线可用的全新管理 UI，覆盖文章、碎碎念、项目、关于页、友链、赞助、站点配置、内容体检、总览与备份；图片上传走后端代理

## 技术栈

| 层级 | 技术 |
| --- | --- |
| 前端框架 | Astro 5 |
| 交互组件 | Svelte 5 |
| 样式 | Tailwind CSS、Stylus |
| Markdown | remark、rehype、KaTeX、Expressive Code |
| 包管理 | pnpm 9 |
| 管理后台 | NestJS 11、Express、TypeScript |
| 代码质量 | Biome、TypeScript、ESLint、Prettier、Jest |

## 快速开始

### 环境要求

- Node.js 18+
- pnpm 9.x

如果本机还没有 pnpm，可以通过 Corepack 启用：

```bash
corepack enable
```

### 安装依赖

```bash
pnpm install
```

### 启动开发服务器

```bash
pnpm dev
```

默认开发端口配置在 `astro.config.mjs` 中，为 `http://localhost:25544`。

### 构建和预览

```bash
pnpm build
pnpm preview
```

构建产物位于 `dist/`。

### 常用脚本

| 命令 | 说明 |
| --- | --- |
| `pnpm dev` | 启动 Astro 开发服务器 |
| `pnpm build` | 构建生产站点 |
| `pnpm preview` | 预览生产构建 |
| `pnpm type-check` | 运行 TypeScript 类型检查 |
| `pnpm test` | 运行搜索核心、分片倒排索引、个人主页等 Node 单元测试 |
| `pnpm new-post <path>` | 创建新文章 |
| `pnpm new-note [slug]` | 创建一条碎碎念 |
| `pnpm gallery:index` | 扫描图床目录，生成相册索引 `images.json`（`pnpm build` 会自动先跑） |
| `pnpm clean` | 清理 `src/content/assets` 下未被引用的图片 |
| `pnpm format` | 使用 Biome 格式化 `src` |
| `pnpm lint` | 使用 Biome 检查并修复 `src` |

## 编写文章

文章位于 `src/content/posts/`，可以使用 Markdown 或 MDX。内置脚本会根据参数创建目录和后缀为 `.md` 的文件：

```bash
pnpm new-post java/spring-boot
```

生成的路径为 `src/content/posts/java/spring-boot.md`。

文章支持以下 frontmatter 字段：

```yaml
---
title: 文章标题
published: 2026-10-08T12:00:00
updated: 2026-10-09T09:00:00
description: 文章简介
image: ./cover.jpg
tags: [Astro, NestJS]
category: 开发/博客
series: JUC
seriesOrder: 1
draft: false
lang: zh_CN
pinned: false
---
```

字段说明：

| 字段 | 类型 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- | --- |
| `title` | string | 是 | - | 文章标题 |
| `published` | date | 是 | - | 发布时间 |
| `updated` | date | 否 | - | 更新时间 |
| `description` | string | 否 | `""` | 文章摘要 |
| `image` | string | 否 | `""` | 封面图片 |
| `tags` | string[] | 否 | `[]` | 标签列表 |
| `category` | string \| string[] | 否 | - | 分类，可使用路径形式 |
| `draft` | boolean | 否 | `false` | 是否为草稿 |
| `lang` | string | 否 | `""` | 文章语言 |
| `pinned` | boolean | 否 | `false` | 是否置顶 |
| `series` | string | 否 | `""` | 所属系列名，同名文章自动串成系列并可上一章 / 下一章翻页 |
| `seriesOrder` | number | 否 | - | 系列内的章节序号，留空按发布时间排序 |

## 个人主页内容

除了文章，站点还有三个内容集合，都是 `src/content/` 下的 Markdown 文件：

### 碎碎念 `src/content/notes/`

```yaml
---
published: 2026-10-20T23:40:00
title: 可选，不写就用正文第一句
tags: [站务]
mood: 可选
location: 可选
pinned: false
draft: false
---
```

`/notes/` 按月份分组渲染整条正文，`pinned: true` 的排最前。每一条都有锚点
（`/notes/#文件名`），首页「最近在记」和单独的 `/notes/rss.xml` 都指向它。

### 项目 `src/content/projects/`

```yaml
---
title: 项目名
description: 一句话说明
url: https://example.com      # 可选，项目主页
repo: https://github.com/...  # 可选，源码
icon: material-symbols:rocket-launch-outline-rounded
tags: [Astro]
status: active                # active / wip / archived
featured: true                # 在 /projects/ 的「精选」区单独列出
order: 1                      # 可选，数字越小越靠前
published: 2026-01-01
draft: false
---
```

`/projects/` 列卡片，`/projects/<文件名>/` 渲染正文，并给出上一个 / 下一个和标签相同的相关项目。

### 关于 `src/content/about/about.md`

只放一份，`/about/` 的名片区、站点数据（文章数、碎碎念数、项目数、系列数）和正文
都来自它和内容集合。

## 站点配置

主要站点配置位于 `src/config.ts`：

- `siteConfig`: 标题、描述、语言、主题色、横幅、背景、目录、favicon 和站点链接
- `navBarConfig`: 导航栏链接
- `profileConfig`: 头像、昵称、简介和个人链接
- `licenseConfig`: 文章版权协议
- `umamiConfig`: Umami 统计
- `expressiveCodeConfig`: 代码高亮主题
- `gitHubEditConfig`: 文章编辑链接
- `musicConfig`: 音乐页要展示的歌单（网易云 / QQ 音乐，可多个）

构建和 Markdown 处理配置位于 `astro.config.mjs`，包括重定向、Swup、Sitemap、图标、Expressive Code、KaTeX、提示块和外部链接处理。

## 相册

相册图片放在按日期组织的目录中：

```text
public/api/i/YYYY/MM/DD/<filename>.<ext>
```

生成或更新相册索引：

```bash
pnpm gallery:index
```

脚本会扫描 `public/api/i`，并写入 `public/api/i/images.json`。相册页面读取该索引并生成瀑布流和灯箱预览。

`pnpm build` 会先跑一次这个脚本再 `astro build`，所以本地把图放进目录、直接构建就能看到更新。目录不存在时脚本打印一行提示后跳过（退出码 0），不写空索引——线上 `/api/i/*` 是 EdgeOne Pages Function 代理到 CNB 图床，构建机上没有 `public/api/i` 是正常的。

图床不在默认位置时用 `--dir` 或 `GALLERY_BED_DIR` 指定，两者和 `src/plugins/dev-image-bed.mjs` 的环境变量同名：

```bash
pnpm gallery:index --dir ../img-bed/public/api/i
```


## 音乐页

`/music/` 用来直接播放歌单，歌单、曲目和歌词来自网易云音乐和 QQ 音乐，可以配多个歌单来回切（聊天页的 AI 电台另外也接入 QQ 音乐，见下文）。浏览器不直接请求上游：上游不返回 CORS 头，还会按 Referer / Cookie 风控，所以统一走同源代理：

- 线上：`cloud-functions/api/music/[[default]].js`（EdgeOne Makers 云函数，部署时按文件路径自动生成 `^/api/music/(.*)$` 路由）
- 本地：`src/plugins/dev-music-api.mjs` 在 `astro dev` 里复用同一个 `onRequest`，两边行为一致

代理有五个动作：`/api/music/playlist?id=`、`/api/music/song?id=`、`/api/music/lyric?id=`、`/api/music/search?q=` 和 `/api/music/artist?id=|q=`。播放地址带时效（约 20 分钟），因此只在前端真要播放时才去取。歌单接口会顺手探一遍可播性，把无版权的歌滤掉；歌单详情一次只给 1000 首，更大的歌单会再按 `trackIds` 补齐（上限 2000 首）。

`playlist` 也认 `source=qq`，走 QQ 音乐的歌单（见下文「第二个曲库」）。注意**两家的歌单 id 都是纯数字**，没法像歌曲 id 那样按形状分流，所以 QQ 歌单必须显式带 `source=qq`，缺省仍然是网易云。QQ 歌单只支持公开的（那条路不登录、不读 Cookie），私密或已下架的歌单会回 404，前端把它列进「没加载出来的歌单」。QQ 歌单一次最多取 1000 首再去探可播性。

`search` / `artist` 是给聊天页电台用的，返回的每一首都**已经探过可播放性**（搜索结果里同名翻唱、无版权的一大堆）。`search&lyric=1` 会顺带取每首开头的两三句歌词，给模型写串词用。

### 第二个曲库：QQ 音乐

`playlist` / `search` / `artist` / `song` / `lyric` 都额外认一个 `source` 参数：

| source | 行为 |
| --- | --- |
| 不传 / `netease` | 只问网易云（站内播放器、老调用方都是这个口径） |
| `qq` | 只问 QQ 音乐，不登录、不读 Cookie |

（`search` / `artist` 另有一个 `all`，两边都问再合并去重，是电台的默认口径；`playlist` 没有 `all`，一个歌单只能属于一家。）

为什么要有第二个源：两家**未登录能听的免费曲库不重合**，实测

```text
网易云一首能放的都没有：毛不易、梁博、郭顶
QQ 整页要会员（一首拿不到）：周杰伦、许嵩、陈奕迅、林俊杰
```

只问一家，访客点这些歌手时助手永远「搜不到」。QQ 那边一页 24 首里约有两成能放，免费曲目和网易云是同一个量级，能补上另一边的缺口。

- 上游封装在 `cloud-functions/_qqmusic.js`：搜索走 `client_search_cp`（`new_json=1` 才带 `album.mid` / `file.media_mid`），歌单走 `fcg_ucc_getcdinfo_byids_cp`（**必须带 `Referer: https://y.qq.com/`**，否则回 `invalid referer`；一次返回整单，字段名和搜索接口完全不是一套：`songmid` / `albummid` / `strMediaMid` / `songname`），播放地址走 `musicu.fcg` 的 `vkey.GetVkeyServer`，歌词走 `fcg_query_lyric_new`。全部是网页端接口，不碰登录态。
- `purl` 为空就是放不了（会员 / 下架 / 版权受限），和不开会员在网页版能听到的范围一致。QQ 这边**没有 30 秒试听**这种中间态，所以没有 `trial` 标记。
- 播放地址是 `sip` + `purl` 拼出来的 https 直链，和 IP 绑定、约 2 小时过期，随用随取不缓存。上游的 `Content-Type` 是 COS 的默认值 `application/x-www-form-urlencoded`，但内容是正常音频，`<audio>` 按魔数嗅探能播。
- 曲目 id 各自在自己的上游里有效：网易云是纯数字，QQ 是 base62 的 songmid。响应里都带 `source`；不带 `source` 时服务端按 id 形状认，所以老对话里存下的播放卡也能继续放。

在 `src/config.ts` 的 `musicConfig.playlists` 里填歌单 ID 就能用，可以填多个，页面上会出一排歌单标签来回切：

```ts
playlists: [
  { id: "158197454", name: "我喜欢的音乐" },                 // 缺省 = 网易云
  { id: "9808976613", name: "爱听的", source: "qq" },        // QQ 音乐要显式写 source
]
```

- 网易云的 ID 是歌单分享链接里 `id=` 后面那串数字（`music.163.com/#/playlist?id=158197454`）。
- QQ 音乐的 ID 是 `/playlist/` 后面那串**长数字**（`y.qq.com/n/ryqq/playlist/9808976613`）。别用旧界面里的短 dissid，那个打歌单接口会回 `80120`。
- 每一项可以用 `name` 覆盖显示名。

歌单的身份在前端按 `<source>:<id>` 认（`player.svelte.ts` 的 `playlistKey`），因为两家的 id 都是纯数字，只按 id 认会让「上次听的歌单」在刷新后跑到另一家去。默认放的是本人的「我喜欢的音乐」（`158197454`）和一个 QQ 歌单（`9808976613`）。

网易云的会员歌和私密歌单需要登录 Cookie，配到部署环境的 `NETEASE_COOKIE`（控制台环境变量）；本地调试用 `NETEASE_COOKIE="MUSIC_U=..." pnpm dev`。这个变量只从服务端读，不接受请求方传入，否则代理就成了任何人拿你的账号听歌的入口。QQ 那条路不登录、也没有对等方案，所以 **QQ 只支持公开歌单**，会员曲直接放不了（不是 30 秒试听）。

没配 Cookie 时，会员曲目只能拿到 30 秒试听片段：这些歌在页面上会标「试听」，曲目列表底部也会说明有多少首是这种情况。

### AI 电台

聊天页（`/chat/`）里说「放点适合深夜写代码的」，助手会挑歌、给每首写一句串词，回一张播放卡；点「开始收听」后先念串词再放歌，放完自动接下一首。

- 工具在 `agents/assistant/_radio.ts`：`radio_tracks` 找歌（走 `/api/music/search?source=all` 与 `/artist`，网易云和 QQ 各问一遍再合并，结果已滤掉不能播的），`radio_play` 出卡。id 只认本次真的搜出来过的曲目，模型自己拼的一律丢掉。
- 播放卡是 `src/components/chat/RadioCard.svelte`，播放本身交给常驻的 `MusicPlayerHost`；`player.svelte.ts` 里的 `playRadio` / `stopRadio` 管队列，队列开着时 `tracks()` 优先读它，`advance()` 不改就跟着走。队列里的曲目可能来自两个曲库，`Track.source` 一路带到取播放地址和歌词为止。
- 串词默认走云函数 `/api/tts/say` 合成的神经语音（Edge 朗读同款，默认晓晓女声，见 `cloud-functions/_edge-tts.js`），音色 / 语速在 `src/config.ts` 的 `musicConfig.tts` 里调，可选音色见该文件顶部的 `ALLOWED_VOICES`。云函数不可用（没部署、上游超时、限流）时自动回落浏览器自带的 `speechSynthesis`，串词照念，只是音色回到系统合成器。本地 `pnpm dev` 由 `src/plugins/dev-tts-api.mjs` 顶替云函数。
- 实测边界：搜索接口只在歌手名/歌名上准，题材词是字面匹配。所以系统提示要求模型先用 `web_search` 查到具体歌手，再回来搜歌。
- 工具调用偶尔会被模型写成**正文里的 DSML 标记**（`<｜｜DSML｜｜ invoke name="radio_play">` 加一串 `<｜｜DSML｜｜ parameter …>`），这时不会有 `tool_calls`，卡片就出不来了。`agents/_shared.ts` 的 `createDsmlFilter` 不只删标记，还整块吞掉 `invoke` 之间的参数体（那段 JSON 不在任何标记里，删了标签就会裸着出现在屏幕上），并把 parameter 解析成真正的调用交回 `_agent-loop` 执行。系统提示也明确禁止模型把调用写进正文。
- 已经落库的旧会话救不回来那段 JSON 的话，前端 `radio-card.ts` 的 `strayRadioCard` 会认「整段只有一个曲目数组」的正文并就地画成播放卡；`radio_play` 收参数时也兼容 `artist` / `note` 与字符串化的数组，模型抄错字段名时不至于整卡为空。

## 数据分享卡

除了文章 OG 图，歌单、追番、监控和年度报告页也各有分享卡。它们复用同一条 satori + resvg 渲染管线（`cloud-functions/api/og/[[default]].js`），只是换一份 `buildTree`：

```text
GET /api/og/<slug>?type=playlist|bangumi|monitor|year
    &title=&subtitle=&badge=&stats=标签:数值|标签:数值&tags=&bars=
```

- 云函数只排版，不请求任何上游：数据由页面算好后拼进查询参数。歌单和监控的数据要等接口返回才有，页面脚本通过 `publishOgCardData()` 推给 `DataShareCard` 组件，卡片地址随之更新。
- 布局按高度预算逐级降级：指标超过一行就去掉柱条、收副标题，保证内容不会顶穿底栏（satori 不裁切溢出）。
- 参数拼装收在 `src/utils/og-card.ts`（纯函数，有单测），不要在页面里手拼查询串。

## 站内 AI 助手（`/chat/`）

`/chat/` 是一个通用助手，接口在 `agents/assistant/`（EdgeOne Makers 的 agent 路由，挂在 `POST /assistant`）。页面占着 `/chat/`，接口不能同名，否则静态文件会把 POST 整个接走。

能力与边界：

- **两个入口共用一套实现**：`/chat/` 页面和全站右下角的悬浮面板是**同一个** `src/components/chat/ChatPanel.svelte`、同一个后端 `POST /assistant`、同一份会话索引。悬浮壳 `src/components/widget/FindAgent.svelte` 只负责入口按钮、浮层尺寸与「收起」，通过 `embedded` prop 把 ChatPanel 切成紧凑形态。**不要再写第二个聊天组件**：以前悬浮面板是一份独立实现，/chat/ 每加一个功能都要抄一遍，两份代码必然分叉。新能力只写一遍，两处自动一致。
- **文章页自动带正文**：悬浮面板在文章页时，`src/utils/article-context.ts` 从 `.markdown-content` 抽出正文与按标题切好的小节（纯逻辑、有单测），随请求递给 `/assistant`；后端用 `read_article` 工具交给模型，用来「讲解 / 出题 / 批改」。`/chat/` 页面不带这一组字段。
- **会话与站内工具**：站内工具（`search` / `read_post` / `read_notes` / `list_series` / `read_series` / `read_article`）定义在 `agents/find/_tools.ts` 的 `SITE_TOOLS` / `READ_ARTICLE_TOOL`，`/find` 与 `/assistant` 共用 —— 站内只有一套检索与阅读能力，两个 agent 不各玩一套。
- **多会话**：会话列表只存在浏览器 `localStorage`（`eo_chat_conversations`，最多 30 条，按更新时间倒序），正文才从 `/history` 拉。**不要**改成服务端列表：`store.listConversations` 是账号级的、没有 userId 维度，取出来等于把这个 EdgeOne 项目下所有访客的会话标题一起列出去。删除走 `POST /history { action: 'delete' }`，服务端真删。
- **过期清理**：会话正文存在平台 Blob 上，**没有 TTL、周期切换也不清零**，而列表只在 localStorage —— 访客清了站点数据后，服务端那些会话就再没人访问、也没人点得到删除。`edgeone.json` 的 `schedules` 每天 03:00（Asia/Shanghai）触发 `POST /api/cron/cleanup`，把空闲超过 `CHAT_RETENTION_DAYS`（默认 15 天）的会话 `clearMessages` + `deleteConversation` 掉，顺带回收 `/api/chat-image` 超出滑动窗口的限流计数键。判据是 `lastMessageAt`（缺了退 `createdAt`），**时间戳缺失的条目一律跳过**，宁可留僵尸也不误删。单次运行限 5 页 / 20s，删不完的下一天接着来（从最旧开始，不需要持久游标）。纯逻辑在 `cloud-functions/_chat-cleanup.js`，测试在 `tests/chat-cleanup.test.ts`；`POST /api/cron/cleanup { "force": true }` 可手动跳过一小时的频率闸门。
- **图片输入：浏览器直传 base64，不过图床**。粘贴 / 拖拽 / 文件选择三种入口，收 png / jpeg / webp / gif，单张原图 ≤5MB、单条 ≤3 张；浏览器先压到最长边 1024、JPEG q0.85（GIF 不重编码，否则只剩第一帧），再转成 data URL 塞进 `/assistant` 的请求体 —— 模型收到的本来就是 base64，中间那圈"上传图床 → 服务端再抓回来"纯属多余，而且图床 token 没配时整条路是坏的。**没有上传接口，也没有 `IMAGE_BED_*` 环境变量**。
- **体积闸门在浏览器**（`src/utils/chat-images.ts`，纯函数、有单测）：压缩在 `createImageBitmap` / `OffscreenCanvas` 不可用时会退化成"原样返回原图"（旧 Safari、微信内置浏览器走这条），5MB 原图 base64 后 6.7MB，必撞平台 6MB 的请求体上限拿 500。所以单张 data URL 卡 1.5MB、整轮合计卡 3MB，超了就按 `COMPRESS_LADDER` 降边长 / 降质量重压（最多三档），还超就拒绝这张并明说原因，不静默发出去。服务端另有同口径的兜底（`agents/_multimodal.ts` 的 `MAX_DATA_URL_CHARS`，也是 1.5MB），只拦绕过前端直接打 `/assistant` 的调用方 —— 两边阈值必须一致，否则会出现「前端放行、服务端悄悄丢掉」。
- **请求里只有最后一轮带图**：服务端本来就只读最新一轮（`latestImages`），`mirrorForRequest()` 会把历史轮次的 `images` 摘掉 —— 否则第 n 轮就是 n 份 base64，几轮就撞 6MB。历史文字里的图片换成 `[历史消息中的图片已省略]`，避免多轮下来撑爆 `MAX_HISTORY_TOKENS`。
- **落库只存 `metadata.images`**：data URL 有几十万字符，拼进 `content` 会被 `MAX_USER_TURN_CHARS` 截成无效串，也会让前端回捞图片的正则跑进 base64 里。正文只留文字（纯图那一轮写"（图片）"），回放时 `parseHistoryMessages` 优先读 metadata，两条路都认 data URL 与老会话的图床外链。
- **图片理解默认可用**：线上跑的就是多模态模型，没有 `VISION_*` 开关要配，代码一律带图发送 → 上游 400/422 且「报错提到 image / content / multimodal」或「根本没给原因（空 body、只有 `upstream_error` 这类壳子）」时，压回纯文本重试一次并发一条 `notice`，同时在这个实例里记住「不支持」。有具体原因的 4xx（上下文超长、参数错、余额不足）和 429/5xx 不降级。换模型 / 换网关之后可跑一次 `node scripts/probe-vision.mjs` 手动确认（不进 CI，会真的打上游）。
- **网关可换**：`LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` 是一组，任何 OpenAI 兼容端点都能接（2026-11-21 起线上用 `https://cpa.acetaffy.mom/v1` + `deepseek/deepseek-v4.1-flash-1017`）。用 `LLM_*` 而不是 `AI_GATEWAY_*` 是因为 EdgeOne Makers 会给 agent 注入后者指向平台内置网关，自定义值会被盖掉；代码先读 `LLM_*`，没配才回落 `AI_GATEWAY_*`。只换 BASE_URL 不换 MODEL 会拿旧模型名打新网关。该模型实测能读普通 PNG/JPEG/GIF，但**尺寸极小的纯色小图会被上游 400**（`probe-vision.mjs` 内置的 16×16 探针正好撞上，报「能读图 + 空回答」即此因）。代码会把无理由的 400 当成视觉不支持、压回纯文本重试，不会整轮报错。
- **联网**：`web_search` 走腾讯云元宝搜索（TC3 签名，`WSA_SECRET_ID` / `WSA_SECRET_KEY`）。没配这对密钥时 system prompt 会禁用它，首轮前也会发一条 `notice`：「本次未启用联网」。
- SSE 除 `ai_response` / `tool_call` / `tool_result` / `usage` / `error_message` 外，新增 `notice`（`level` + `code` + `message`），前端渲染成消息区顶部可关闭的细条；未知 type 旧客户端会静默忽略。

环境变量见 `.env.example` 的 `LLM_*` / `WSA_SECRET_*` 段（图片输入不需要配置）。

## 管理后台

管理后台位于 `backend/`，通过文件 API 直接读写博客内容，不需要数据库。管理页是零外网依赖的静态资源（本地图标、Markdown 渲染与样式，全部随后端一起提供），断网也能完整使用。

```bash
cd backend
pnpm install
pnpm run start:dev
```

启动后访问：

- 管理后台: <http://localhost:3009/admin/>
- API: <http://localhost:3009/api/>
- 健康检查: <http://localhost:3009/api/health>

默认情况下，后台使用仓库下的 `src/content/*`、`src/data/*` 与 `src/config.ts`，并将备份写入 `backend/backups`。可以通过环境变量覆盖：

```bash
PORT=3010
POSTS_DIR=../src/content/posts
NOTES_DIR=../src/content/notes
PROJECTS_DIR=../src/content/projects
ABOUT_DIR=../src/content/about
FRIENDS_DIR=../src/data/friends
SPONSORS_DIR=../src/data/sponsors
CONFIG_FILE=../src/config.ts
BACKUPS_DIR=./backups
API_TOKEN=your-token
UPLOAD_ENDPOINT=https://domitory.acc.meowrain.cn/
UPLOAD_TOKEN=<与图床服务的 IMG_UPLOAD_TOKEN 相同>
# 上面两项建议写在 backend/.env（已被 git 忽略），启动时自动加载
```

> `API_TOKEN` 保护 `/api/*`（`/api/health` 除外），管理页通过左下角「API Token」输入并保存在浏览器 localStorage，所有请求自动带上 `Authorization: Bearer`。启用后打开 `/admin/` 会自动弹出 Token 输入框。
>
> 图片上传由后端代理：图床地址和 Token 只放在服务端环境变量 `UPLOAD_ENDPOINT` / `UPLOAD_TOKEN` 中，前端调用 `POST /api/uploads/image`，不再把任何密钥写进前端代码。未配置时管理页会禁用上传并给出说明，仍可手动填写图片 URL。

管理页导航覆盖：总览、内容体检、文章、碎碎念、项目、关于页、友链、赞助、分类、标签、站点配置、备份。编辑器支持实时 Markdown 预览、工具栏、`Ctrl/Cmd+S` 保存、未保存更改保护和图片粘贴/拖拽上传；`src/config.ts` 通过 TypeScript Compiler API 按字段做最小改写，保留注释与原有格式，写入前后自动校验并备份。

图床服务（`img-bed-service/`）的生命周期由后端托管：后端启动时会探测它的 `/healthz`，没运行就自动执行 `img-bed-service/start.sh start`（`IMGBED_AUTOSTART` 可关）；后端退出时只停止由自己拉起的实例（`IMGBED_AUTOSTOP`）。管理后台「总览」有图床服务卡片，显示运行状态、地址、仓库/分支、上传代理配置，并提供启动 / 重启 / 停止 / 刷新按钮；侧栏也有状态指示灯。对应接口：`GET /api/imgbed/status`、`POST /api/imgbed/start|stop|restart`。

更多接口、DTO、备份和配置说明见 [backend/README.md](backend/README.md)。

## 项目结构

```text
.
├── src/
│   ├── components/         # Astro 和 Svelte 组件
│   ├── content/
│   │   ├── posts/         # Markdown/MDX 文章
│   │   ├── notes/         # 碎碎念（短笔记）
│   │   ├── projects/      # 项目介绍
│   │   ├── about/         # 关于页正文
│   │   └── assets/        # 内容资源
│   ├── layouts/            # 页面布局
│   ├── pages/              # Astro 路由
│   ├── plugins/            # Markdown 和构建插件
│   ├── styles/             # 全局样式
│   ├── utils/              # 通用工具
│   └── config.ts           # 站点配置
├── backend/
│   ├── src/admin/public/   # 管理后台静态资源（离线，无 CDN）
│   ├── src/articles/       # 文章模块
│   ├── src/notes/          # 碎碎念模块
│   ├── src/projects/       # 项目模块
│   ├── src/about/          # 关于页模块
│   ├── src/friends/        # 友链模块
│   ├── src/sponsors/       # 赞助模块
│   ├── src/site-config/    # src/config.ts 安全读写
│   ├── src/dashboard/      # 总览
│   ├── src/lint/           # 内容体检
│   ├── src/uploads/        # 图片上传代理
│   ├── src/categories/     # 分类模块
│   ├── src/tags/           # 标签模块
│   └── src/common/         # 文件、索引、日志等公共模块
├── cloud-functions/        # EdgeOne Makers 云函数（图片 OG、历史、音乐代理、串词语音）
│   ├── api/og/            # /api/og/* 文章与数据分享卡（satori + resvg）
│   └── api/music/          # /api/music/* 网易云 / QQ 音乐代理
├── scripts/                # 文章、相册和图片清理脚本
├── public/                 # 静态资源
├── astro.config.mjs        # Astro 构建配置
├── edgeone.json            # EdgeOne 重定向配置
└── docker-compose.yml      # EasyImage 可选服务
```

## 构建和部署

### 静态站点

```bash
pnpm build
```

将 `dist/` 部署到静态托管平台即可。`edgeone.json` 包含 EdgeOne 使用的重定向规则；`astro.config.mjs` 中也维护了开发构建时的重定向配置。

`pnpm build` 开头会跑 [scripts/build-env.js](scripts/build-env.js) 打一行构建机规格（Node 版本 / 核数 / 内存），结尾跑 [scripts/assert-dist.js](scripts/assert-dist.js) 核对产物：`dist` 不存在、缺 `index.html` / `404.html` / `rss.xml` / `sitemap-index.xml` / `_astro/`、或 HTML 页面数异常偏少时直接以非零码退出。这是为了防止「astro 中途被杀但退出码仍是 0」被平台当成构建成功——那样的结果是拿着不存在的 `dist` 去打包，最后只报一句 `ENOENT: lstat '.../dist'`（2026-11-19 的 EdgeOne 构建就是这么挂的）。

构建机出网受限时，可以用 `LINK_CARD=0 pnpm build` 跳过链接卡片的外链抓取，避免几十个 URL 各自超时 5s×2。

链接卡片插件在抓取期间会挂一个 ref 的 interval 撑住事件循环，并给每次请求叠一层硬截止。少了这两样，CI 上外链集体超时时 Node 会在 `beforeExit` 里提前退出（undici 的 socket 是 unref 的），rollup 于是报 `Unexpected early exit. This happens when Promises returned by plugins cannot resolve.` 并把整次构建判失败，而 Astro 一行日志都不会打。这个问题只在冷缓存的构建机上出现——本地有 `.link-card-cache/` 时一次都不抓，所以复现不了。

### 持续集成

CNB 仓库（<https://cnb.cool/meowyyds/blog>）的 `main` 分支推送后会由 [.cnb.yml](.cnb.yml) 自动构建并部署：

1. `node:20` 环境里安装 pnpm 9，然后执行 `edgeone makers deploy -n blog-learn`
2. CLI 按 [edgeone.json](edgeone.json) 的 `installCommand` / `buildCommand` 构建 `.edgeone` 并整体上传；它会一并打包 `cloud-functions/` 和 `agents/`，只传 `./dist` 会丢云函数

`EDGEONE_API_TOKEN` 不写在仓库里，而是通过 `imports` 从私有密钥仓库 `meowyyds/blog-envs` 的 `envs.yml` 注入。

需要注意：公开域名 `blog-edgeone.meowrain.cn` 绑定的是 GitHub 连线的另一个 EdgeOne 项目（`blog-meowrain`），由 GitHub `main` 推送自动部署；CNB 这条流水线只更新它自己的 upload 项目。

#### 查询 CNB NPC 可用模型

CNB 文档没有公布 NPC 模型白名单；当前最直接的来源是官方 CodeBuddy NPC 仓库：

- [`.cnb/settings.yml`](https://cnb.cool/npc/CodeBuddy/-/blob/main/.cnb/settings.yml)：`npc.roles[].name` 就是可选模型 ID，`defaultRole` 是默认角色；被 `#` 注释的条目未启用。
- [`.cnb.yml`](https://cnb.cool/npc/CodeBuddy/-/blob/main/.cnb.yml)：通过 `model: ${CNB_NPC_NAME}` 把角色名传给 `npc:go`，可验证角色名确实对应模型 ID。

已登录 CNB CLI 时，也可以只提取模型清单：

```bash
curl -fsS \
  -H "Authorization: Bearer $(jq -r '.auths["cnb.cool"].access_token' ~/.cnb/token)" \
  -H 'Accept: application/json' \
  'https://api.cnb.cool/npc/CodeBuddy/-/git/contents/.cnb%2Fsettings.yml?ref=main' \
  | jq -r '.content' \
  | base64 -d \
  | grep -E 'defaultRole:|^[[:space:]]*(#[[:space:]]*)?-[[:space:]]*name:'
```

模型清单随平台更新，以上链接固定读取 `main` 分支。修改本仓库 NPC 模型时，同步调整 [.cnb.yml](.cnb.yml) 中 `issue.comment@npc` 和 `pull_request.comment@npc` 两处 `options.model`。

### 管理后台

```bash
cd backend
pnpm run build
pnpm run start:prod
```

`pnpm run build` 会把 `src/admin/public` 一起复制到 `dist/admin/public`，生产启动后由后端直接提供 `/admin/`。管理后台需要能够读写内容目录，适合部署在可信网络或在前面套一层反向代理鉴权。

### 可选图片服务

仓库根目录的 `docker-compose.yml` 可以启动 EasyImage：

```bash
docker compose up -d
```

默认映射端口为 `8087`，相关数据挂载在 `public/config` 和 `public/api/i`。

## 许可证

- 项目代码使用 [MIT License](LICENSE)。
- 原创文章使用 [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)。
- 主题基础来自 [saicaca/fuwari](https://github.com/saicaca/fuwari)，并在其基础上进行了个人定制。
