---
title: 站内 AI 助手
description: 跑在 EdgeOne 云函数上的站内助手：翻文章、讲解当前文章、联网查资料、点歌找番。
url: https://blog.meowrain.cn/chat/
icon: material-symbols:smart-toy-outline-rounded
image: /projects/edge-agents/cover.webp
tags: [边缘计算, Agent, TypeScript]
status: wip
featured: true
order: 3
published: 2026-10-10
---

`/chat/` 页面和博客右下角那个悬浮面板，背后是**同一个**聊天组件（`ChatPanel.svelte`）、
同一个接口（`POST /assistant`）和同一份会话索引，部署在 EdgeOne Pages 的 Node 云函数里，
没有单独的服务器。

## 一个入口，两处形态

悬浮面板只是 `ChatPanel` 的外壳：入口按钮、浮层尺寸和「收起」。面板里的会话列表、图片、
语音、导出、朗读、追问、工具卡片都由同一份组件渲染 —— 新功能写一遍，两处同时出现。

在文章页打开时，面板会从页面 DOM 抽出当前正文随请求递上去，于是它同时还是这篇文章的
学习助手：讲解、出题、批改都基于正文，而不是凭标题猜。

## 路由名字

路由名字和页面路径刻意错开：EdgeOne 的 `routes.json` 先匹配静态文件，
`POST /chat` 会被 `/chat/index.html` 整个接走，接口只能放 `/assistant`。

## 能力

- 站内检索：`search`（关键词 / 分类 / 最新）、`read_post`、`read_notes`、系列
- 当前文章：`read_article`（讲解 / 出题 / 批改）
- 联网：腾讯云元宝搜索 `web_search` + 网页正文 `read_page`
- 电台：`radio_tracks` 找歌、`radio_play` 出播放卡
- 找番：`anime_search` 出磁链卡片

## 还在改的地方

- 索引里只有标题、小节标题和首段，长尾关键词召回还不够
- 工具调用的过程已经能如实显示，但多轮任务的成功率还依赖模型的规划