## Context

- Astro 5 静态站，文章来自 `src/content/posts` 内容集合，`getSortedPosts()` 已经处理了草稿过滤与置顶排序；碎碎念来自 `src/content/notes`，`getSortedNotes()` 同样按生产可见性过滤草稿。
- 站内已有两个「构建期聚合、不带 JS」的先例：`WritingHeatmap.astro`（写作热力图）和 `ArchivePanel.astro`（按年分组归档），两者都用 `published` 的本地时间取年/月/日。年报沿用同一口径，保证热力图、归档、年报三处的年份归属一致。
- 碎碎念的时间线页面 `/notes/` 按 UTC 取年月日与时分（frontmatter 里不带时区的时间按 UTC 解析与显示），年报的碎碎念部分沿用 UTC 口径，避免跨时区构建时与 `/notes/` 对不上。
- 字数与阅读时长通过 `await entry.render()` 拿到的 `remarkPluginFrontmatter.words / minutes`（`PostCard.astro` 就是这么用的），与文章卡片、详情页显示的数字完全同源；`astro.config.mjs` 注册的 `remark-reading-time` 同样作用于 notes 集合，因此碎碎念字数直接复用这份结果，不另写计数规则。
- 站点是纯静态输出，构建机时区不一定等于 Asia/Shanghai。Astro 把不带时区的 frontmatter 时间解析为 UTC 的 `Date`，文章侧沿用既有本地时间读写，在单次构建内自洽。这是现有代码就已经存在的取舍，本次不引入新的时区逻辑。

## Goals / Non-Goals

**Goals:**

- 任意一个有文章或碎碎念的年份都能通过 `/year/<year>/` 得到纯静态、可分享的年度报告
- 统计口径可解释，且与站内既有展示一致（字数、阅读时长、年份归属）
- 文章口径与碎碎念口径分开成组，互动节奏指标（月度、时段、周几、活跃天数、最长连续、单日最多、TOP 标签）合并呈现并区分来源
- 零客户端 JS：禁用 JS 也能读到全部数字，Swup 站内跳转后不需要额外初始化
- 统计逻辑集中在纯函数模块，页面与组件只负责展示

**Non-Goals:**

- 不接入 Umami 访客数据（「年度最受欢迎的文章」需要构建期快照，属于另一条链路，留给后续迭代）
- 不做交互式图表、不做逐屏滚动动画、不追求 Wrapped 式的仪式感
- 不改内容集合 schema，不要求作者补任何 frontmatter
- 不做按年 RSS、也不做年度专属 OG 分享图

## Decisions

### 1. 数据层放在 `src/utils/year-stats.ts` + `src/utils/year-core.ts`

`year-stats.ts` 负责读集合与渲染取字数，导出 `buildYearReports(posts, notes, now)`：输入 `CollectionEntry<posts>[]` 与 `CollectionEntry<notes>[]`，输出按年份倒序的 `YearReport[]`；纯聚合逻辑放在不依赖 `astro:content` 的 `year-core.ts`，方便 `node --test` 直接测试。

- 年份归属：文章取 `published.getFullYear()`（本地时间），碎碎念取 `published.getUTCFullYear()`（与 `/notes/` 一致）；两者都先换算成公历日序号再合并日期统计
- 字数/时长：`(await post.render()).remarkPluginFrontmatter`，碎碎念同理取 `.words`
- 文章口径：文章数、总字数、总阅读时长、平均字数、分类分布、年度之最、同比（只比较文章）
- 碎碎念口径：条数、总字数、记录天数、封存中的时间胶囊条数
- 互动口径（文章 + 碎碎念合并）：月度分布（12，按来源拆分）、时段分布（24，按来源拆分）、周几分布（7，按来源拆分）、活跃天数、最长连续天数、单日最多（按来源拆分）、TOP 标签（合并计数并给出文章 / 碎碎念拆分）
- 时间胶囊：`unlockAt` 未到期的碎碎念仍计入条数、字数和日期分布，但标题替换为 `sealedNoteHeading`，且不进入 TOP 标签，避免提前泄露正文与话题
- 同比：与上一年的文章数/字数差值；上一年没有文章时该字段为 `null`，页面隐藏对比块，避免出现失真的「+100%」

### 2. 路由：`/year/` 索引 + `/year/[year]/` 详情

`[year].astro` 用 `getStaticPaths()` 为每个有文章或碎碎念的年份生成一页；`index.astro` 列出全部年份与概览。年份页顶部放相邻年份跳转，方便横向浏览。

### 3. 展示拆成三个组件

`YearSummary`（年份标题 + 文章大数字卡 + 碎碎念指标组 + 同比）、`YearCharts`（月度堆叠柱状图 + 时段分布 + 周几分布）、`YearRankings`（TOP 标签 + 分类分布 + 年度之最 + 当年文章清单 + 碎碎念清单）。柱状图全部是纯 CSS 柱条 + 内联 CSS 变量，不引图表库、不加脚本；碎碎念用 `--year-note` 派生主题色区分，配有图例。

### 4. 复用站点视觉 token

沿用 `card-base`、`text-90/75/50/30`、`--primary`、`oklch(... var(--hue))` 等既有 token，让年报看起来是站内的一页，而不是外挂的落地页。

## Risks / Trade-offs

- **构建耗时**：取字数需要对文章与碎碎念调用 `render()`，年报生成会渲染当年全部条目。碎碎念数量很少，增量可忽略。
- **时区漂移**：文章沿用本地时间口径，构建机不是 Asia/Shanghai 时，跨零点的文章可能被算到相邻年份；与现有热力图/归档行为一致，不在本次修复范围内。碎碎念按 UTC 口径，与 `/notes/` 页面一致。
- **词数口径**：`reading-time` 对中文按字、对英文按词，所以「总字数」是混合口径的近似值。文章与碎碎念共用同一套口径，沿用站点既有文案（`N 字`），不额外发明第二套计数。
- **冷清年份**：2024 年只有 1 篇文章，报告页会很空。这是数据本身的样子，不做特殊处理。
