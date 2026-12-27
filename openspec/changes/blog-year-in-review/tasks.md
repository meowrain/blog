## 1. 统计模块

- [x] 1.1 新增 `src/utils/year-stats.ts`，定义报告与指标类型
- [x] 1.2 实现按年份分组并倒序产出报告数组
- [x] 1.3 实现字数、阅读时长、平均字数聚合（用 `render()` 的 `remarkPluginFrontmatter`）
- [x] 1.4 实现月度、时段、周几分布统计
- [x] 1.5 实现最长连续发文天数与单日最多发文
- [x] 1.6 实现 TOP 标签与分类分布
- [x] 1.7 实现年度之最与同比（上一年无数据时为 `null`）
- [x] 1.8 新增 `src/utils/year-core.ts` 纯聚合模块（不依赖 `astro:content`），支持按年归并文章与碎碎念并补充单测
- [x] 1.9 碎碎念单独成组：条数、总字数、记录天数；文章口径（文章数 / 总字数 / 阅读时长 / 平均每篇）保持不变
- [x] 1.10 碎碎念纳入月度、时段、周几、活跃天数、最长连续、单日最多与 TOP 标签，计数按文章 / 碎碎念拆分
- [x] 1.11 碎碎念字数复用 `remark-reading-time` 写入的 `remarkPluginFrontmatter.words`；年份与日期按 UTC 取（与 `/notes/` 一致）
- [x] 1.12 时间胶囊（未到 `unlockAt`）照常计入条数、字数、日期分布，不展示原标题、正文和标签，并用封存标题与时间胶囊标记区分

## 2. 展示组件

- [x] 2.1 `src/components/year/YearSummary.astro`：年份标题、数字卡、同比、碎碎念指标组与时间胶囊提示
- [x] 2.2 `src/components/year/YearCharts.astro`：月度堆叠柱状图、时段分布、周几分布，带图例区分文章与碎碎念
- [x] 2.3 `src/components/year/YearRankings.astro`：TOP 标签（分来源计数）、分类分布、年度之最、文章清单、碎碎念清单
- [x] 2.4 组件复用 `card-base` 与站点颜色 token，且不引入客户端 JS

## 3. 页面

- [x] 3.1 `src/pages/year/[year].astro`：用 `getStaticPaths()` 生成每年一页；分享卡副标题补充碎碎念条数
- [x] 3.2 `src/pages/year/index.astro`：年份索引页，展示文章与碎碎念概览
- [x] 3.3 年份页提供相邻年份跳转
- [x] 3.4 `src/pages/archive/index.astro` 加入 `/year/` 入口

## 4. 验证

- [x] 4.1 `pnpm type-check` 通过（本次新增代码无报错）
- [x] 4.2 `pnpm test` 通过（含 `tests/year-core.test.ts`）
- [x] 4.3 `pnpm build` 通过，`dist/year/<year>/index.html` 正常生成；2026 年报告出现 10 条碎碎念、字数 721 字与区分后的图表，2025 年不受影响
- [x] 4.4 确认草稿不泄漏（仓库当前无 `draft: true` 文章/碎碎念）、无空年份页
