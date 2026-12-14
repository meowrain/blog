---
title: LinguaFlow
description: 围绕真实英文材料搭的英语学习平台：读文章、查词入 SRS、练视频播客、开口说，把四件事串成一个闭环。
url: https://linguaflow.acetaffy.mom
repo: https://github.com/meowrain/LinguaFlow
cnb: https://cnb.cool/meowyyds/LinguaFlow
icon: material-symbols:translate-rounded
logo: /projects/linguaflow/logo.webp
image: /projects/linguaflow/cover.webp
tags: [Go, Next.js, PostgreSQL, Eino]
status: active
featured: true
order: 2
published: 2026-06-07
---

**LinguaFlow 是围绕真实英文材料搭的英语学习工作台**：你在外刊、视频、播客、小说或 AO3
作品里读和听，系统帮你查词、记词、复习，再用 AI 加深理解、用语音开口输出。

核心理念是 **Read · Review · Remember** —— 读过的内容要沉淀成可复习、可输出的能力，
而不是读完就忘。

一句话：**读到什么，就能学会什么，并且看得见进度。**

> 直接打开 [线上产品](https://linguaflow.acetaffy.mom)，
> 或先翻 [产品说明书](https://linguaflow.acetaffy.mom/docs)。

![LinguaFlow 首页：按来源、难度筛选的英文文章流](/projects/linguaflow/home.webp)

## 它解决什么问题

| 常见痛点 | LinguaFlow 的做法 |
| --- | --- |
| 读外刊查词打断节奏 | 页内划词翻译，释义不离开阅读流 |
| 查过的词第二天就忘 | 生词本 + FSRS 间隔重复，在遗忘临界点提醒 |
| 只会刷题背词表 | 词书系统与真实阅读并行，语境与系统学习兼得 |
| 长难句「每个词都认识却读不懂」 | AI 句法分析拆主干与修饰（会员） |
| 输入多、开口少 | 实时语音对话、TTS 听读、内容问答练输出 |
| 没人监督，坚持不下来 | 签到积分、365 天热力图、心情随行为变化的像素宠物 |
| 材料分散、没有闭环 | 读 / 记 / 复 / 用贯穿所有内容形态 |

## 功能全景

功能按学习链路组织，而不是一张平铺的功能清单。

### 输入 · 多模态语料

- **外刊与文章阅读**：进度追踪、阅读历史、好句摘录、每日一句，读完还能生成测验和笔记
- **视频精听**：自动转写时间轴字幕、双语对照、按句暂停跟读、AI 讲解与内容问答
- **播客深听**：RSS 订阅或单集链接导入，翻译任务可后台跑，支持精听进度与单句循环
- **小说与 AO3**：连载小说章节阅读，以及站内检索 AO3 公开作品，用兴趣维持输入量

### 记忆 · 词汇双轨

- **划词翻译与词典**：点词即译，带音标、释义、例句、词根、搭配、同义和词条 AI 对话
- **生词本与 SRS**：阅读中随手收集，FSRS 排程，四档评分（认识 / 简单 / 模糊 / 忘了），
  默认目标记忆保持率 90%
- **词书背词**：CET-4/6、考研、托福、GRE、雅思等词书按单元推进，
  五阶段流程（新学 → 再学 → 复习 → 错词巩固 → 拼写）

![生词本：待复习、薄弱词与熟悉度](/projects/linguaflow/vocabulary.webp)

![词书列表：CET、考研、托福、GRE、雅思](/projects/linguaflow/wordbook.webp)

### 深化 · AI 与规划

- **全文总结与思维导图**：一键生成中英摘要和可交互导图，结果缓存，支持导出 PNG / SVG / Markdown
- **AI 句法分析 / 文章助教**：长难句拆结构（会员硬门控），或带着当前文章上下文深度讨论
- **AI 学习助手**：统一对话入口，答疑、出题、总结、排计划，流式输出
- **学习规划与测验**：目标、每日计划、文章测验、学习笔记和进度统计

### 输出 · 听读与口语

- **实时语音对话**：流式 ASR 出字幕，AI 边听边回、可中途插嘴打断，每轮字幕保留回看
- AI 在对话里能调服务端工具：查词典、做语法分析、联网查资料，
  甚至读你的复习数据主动提醒「今天有 N 个词到期」
- TTS 朗读贯穿阅读、词典、词书，音频有缓存

![实时语音对话：流式字幕与语音回复](/projects/linguaflow/voice-chat.webp)

### 陪伴与坚持

- **伴学宠物**：像素桌宠悬浮在页面角落，可拖动可摸头。从 8 个物种里孵化，
  AI 生成专属形象；心情由学习行为自动推导 —— 30 分钟内学过就开心，
  打卡到里程碑会欢呼，连着 3 天没学就犯困
- 每日签到积分、连续打卡里程碑、积分兑换
- 365 天学习热力图与每日目标

![伴学宠物：从 8 个物种里孵化](/projects/linguaflow/pets.webp)

## 几个设计取舍

**内容源比词表重要。** 所有学习数据都挂在一篇文章、一集视频或一本小说上，
生词从阅读里捞出来，好句保留原上下文。离开材料单独背词表，复习时没有抓手。

**AI 是辅助不是主角。** 翻译、词典、精读、语音对话都调模型，但每条都有缓存和降级路径：
词典服务没配好就回退到 AI，AI 不可用还能查本地词典。缺 key 或断网时，阅读本身照常进行。

**免费先跑通闭环，再谈会员。** 阅读、划词、生词本、词书、视频播客精听、语音对话、
大部分 AI 能力免费都能用，只受每日 AI 配额限制（默认免费 50 次/天）。会员主要买三件事：
AI 句子精读的硬门控、更高配额（2000 次/天），以及对话 AI 免积分。

## 技术栈

- **后端**：Go 1.26 + Gin + GORM，PostgreSQL 存业务数据，Redis 做翻译缓存和限流计数
- **前端**：Next.js 16 App Router + React 19 + TypeScript + Tailwind CSS，多主题
- **AI**：CloudWeGo Eino 编排，接 OpenAI 兼容的 Chat / TTS / ASR，多模型 fallback，按 endpoint 熔断
- **异步**：进程内 Task Center，`background_jobs` 队列加定时任务，ASR 转写这类长任务不阻塞请求
- **契约**：`docs/api/openapi.yaml` 是权威 HTTP 契约，CI 双向校验路由与文档一致性
- **配置**：后端只读 `backend/config.toml`；大量设置存在数据库里，管理后台改了即时生效

前后端各一个 Dockerfile，`docker compose up -d --build` 一条命令起完整栈，
可选再挂一个 faster-whisper sidecar 做本地转写。

![文章阅读页：划词查词、全文朗读、阅读辅助](/projects/linguaflow/article.webp)

![今日学习：签到、学习规划、进度卡片](/projects/linguaflow/study.webp)

## 相关链接

| 去哪 | 地址 |
| --- | --- |
| 线上产品 | [linguaflow.acetaffy.mom](https://linguaflow.acetaffy.mom) |
| 产品说明书 | [/docs](https://linguaflow.acetaffy.mom/docs) |
| 免费注册 | [/register](https://linguaflow.acetaffy.mom/register) |
| 会员说明 | [/docs/membership](https://linguaflow.acetaffy.mom/docs/membership) |
| 常见问题 | [/docs/faq](https://linguaflow.acetaffy.mom/docs/faq) |
| 源码 · GitHub | [meowrain/LinguaFlow](https://github.com/meowrain/LinguaFlow) |
| 源码 · CNB | [meowyyds/LinguaFlow](https://cnb.cool/meowyyds/LinguaFlow) |

## 现状

2026 年 6 月起的项目，前后端加起来超过两千个文件，仍在高频迭代。
后端有完整的 RBAC 管理后台、任务中心、AI 用量追踪和审计日志，
移动端 Flutter 骨架和本地 ASR sidecar 也已经在仓库里。