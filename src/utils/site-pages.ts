/**
 * 站内功能 / 页面的可搜索目录。
 *
 * 这是搜索面板「功能直达」的静态数据源：不依赖 `/posts-index.json`，
 * 即使文章索引加载失败或还在加载，页面目录依然能搜。
 * 覆盖范围：`src/config.ts` 的 `navBarConfig.links` 全部导航页面
 * （首页、归档以及「内容 / 服务 / 关于」三个分组的子页面），
 * 外加归档页里链接过去的「年度报告」。
 *
 * 维护提示：
 * - 新增导航页面时记得在这里补一条（`tests/site-pages.test.ts` 会校验导航 URL 全覆盖）；
 * - `aliases` 是给搜索用的同义词 / 英文名 / 关键词，匹配时不区分大小写；
 * - `description` 只用于结果展示，不参与匹配，避免「文章」「站内」这类通用词把无关页面带出来；
 * - `icon` 使用 `material-symbols:` 图标名（测试会校验图标存在于本地图标集）。
 */

import type { SitePage } from "./search-core.ts";

export type { SitePage };

export const SITE_PAGES: readonly SitePage[] = [
	{
		id: "home",
		name: "首页",
		url: "/",
		description: "博客首页与最新内容",
		icon: "material-symbols:home-outline-rounded",
		group: "主导航",
		aliases: ["home", "index", "主页"],
	},
	{
		id: "archive",
		name: "归档",
		url: "/archive/",
		description: "按时间浏览全部文章",
		icon: "material-symbols:archive-outline-rounded",
		group: "主导航",
		aliases: ["archive", "archives", "时间轴"],
	},
	{
		id: "notes",
		name: "碎碎念",
		url: "/notes/",
		description: "短笔记、说说与生活记录",
		icon: "material-symbols:edit-note-rounded",
		group: "内容",
		aliases: ["notes", "note", "短笔记", "时间线", "说说", "动态"],
	},
	{
		id: "projects",
		name: "项目",
		url: "/projects/",
		description: "开源作品与项目展示",
		icon: "material-symbols:rocket-launch-outline-rounded",
		group: "关于",
		aliases: ["projects", "project", "作品", "开源"],
	},
	{
		id: "gallery",
		name: "相册",
		url: "/gallery/",
		description: "图库与图片展示",
		icon: "material-symbols:photo-library-outline-rounded",
		group: "内容",
		aliases: ["gallery", "photos", "图库", "图片", "照片"],
	},
	{
		id: "series",
		name: "系列",
		url: "/series/",
		description: "按专题连载阅读",
		icon: "material-symbols:auto-stories-outline-rounded",
		group: "内容",
		aliases: ["series", "专题", "连载", "合集"],
	},
	{
		id: "category",
		name: "分类",
		url: "/category/",
		description: "按主题分类浏览文章",
		icon: "material-symbols:category-outline-rounded",
		group: "内容",
		aliases: ["category", "categories"],
	},
	{
		id: "tags",
		name: "标签",
		url: "/tags/",
		description: "按标签浏览文章",
		icon: "material-symbols:label-outline-rounded",
		group: "内容",
		aliases: ["tags", "tag"],
	},
	{
		id: "bangumi",
		name: "追番",
		url: "/bangumi/",
		description: "追番记录与番剧列表",
		icon: "material-symbols:live-tv-outline-rounded",
		group: "内容",
		aliases: ["bangumi", "anime", "番剧", "动漫"],
	},
	{
		id: "music",
		name: "音乐",
		url: "/music/",
		description: "站内音乐播放器",
		icon: "material-symbols:music-note-rounded",
		group: "内容",
		aliases: ["music", "player", "播放器", "歌单"],
	},
	{
		id: "chat",
		name: "AI 助手",
		url: "/chat/",
		description: "与站内 AI 对话",
		icon: "material-symbols:chat-bubble-outline-rounded",
		group: "服务",
		aliases: ["chat", "ai", "assistant", "助手", "聊天", "对话", "问答"],
	},
	{
		id: "monitor",
		name: "监控",
		url: "/monitor/",
		description: "站点服务状态",
		icon: "material-symbols:monitor-heart-outline-rounded",
		group: "服务",
		aliases: ["monitor", "status", "状态", "服务状态"],
	},
	{
		id: "stats",
		name: "访问统计",
		url: "/stats/",
		description: "博客访问量与访问趋势",
		icon: "material-symbols:bar-chart-rounded",
		group: "服务",
		aliases: ["stats", "statistics", "统计", "访问量", "趋势"],
	},
	{
		id: "wallpaper",
		name: "TG 涂鸦壁纸生成器",
		url: "/wallpaper/",
		description: "在线生成 Telegram 风格线稿涂鸦壁纸",
		icon: "material-symbols:wallpaper-rounded",
		group: "服务",
		aliases: [
			"wallpaper",
			"cover",
			"tg",
			"telegram",
			"涂鸦",
			"壁纸生成器",
			"封面",
			"封面生成器",
			"壁纸",
			"海报",
			"生成器",
			"og",
			"hero",
		],
	},
	{
		id: "about",
		name: "关于我",
		url: "/about/",
		description: "站长介绍与联系方式",
		icon: "material-symbols:person-outline-rounded",
		group: "关于",
		aliases: ["about", "me", "关于", "介绍", "站长"],
	},
	{
		id: "friends",
		name: "友链",
		url: "/friends/",
		description: "友情链接与朋友博客",
		icon: "material-symbols:link-rounded",
		group: "关于",
		aliases: ["friends", "friend", "links", "友情链接", "朋友"],
	},
	{
		id: "sponsors",
		name: "赞助",
		url: "/sponsors/",
		description: "支持本站的方式",
		icon: "material-symbols:favorite-outline-rounded",
		group: "关于",
		aliases: ["sponsors", "sponsor", "donate", "打赏", "支持"],
	},
	{
		id: "year",
		name: "年度报告",
		url: "/year/",
		description: "按年份回顾写作与阅读",
		icon: "material-symbols:calendar-month-outline-rounded",
		group: "内容",
		aliases: ["year", "yearly", "年度", "报告", "回顾"],
	},
];
