import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	type HighlightPart,
	type SearchHit,
	type SitePage,
	buildSearchResultEntries,
	entryTarget,
	formatSearchStatus,
	searchSitePages,
} from "../src/utils/search-core.ts";
import { SITE_PAGES } from "../src/utils/site-pages.ts";

function page(overrides: Partial<SitePage> & { name: string }): SitePage {
	return {
		id: overrides.name,
		url: `/${overrides.name}/`,
		description: "",
		icon: "material-symbols:home-outline-rounded",
		group: "测试",
		aliases: [],
		...overrides,
	};
}

const samplePages: SitePage[] = [
	page({ id: "home", name: "首页", url: "/", aliases: ["home", "主页"] }),
	page({
		id: "notes",
		name: "碎碎念",
		url: "/notes/",
		aliases: ["notes", "note", "短笔记", "时间线", "说说"],
	}),
	page({
		id: "projects",
		name: "项目",
		url: "/projects/",
		aliases: ["projects", "project", "开源"],
	}),
	page({
		id: "gallery",
		name: "相册",
		url: "/gallery/",
		aliases: ["gallery", "图库"],
	}),
	page({
		id: "chat",
		name: "AI 助手",
		url: "/chat/",
		aliases: ["chat", "ai", "助手", "聊天"],
	}),
	page({
		id: "about",
		name: "关于我",
		url: "/about/",
		aliases: ["about", "me", "关于"],
	}),
];

function hit(slug: string): SearchHit {
	return {
		doc: {
			id: 0,
			title: slug,
			slug,
			url: `/posts/${slug}/`,
			category: "",
			tags: [],
			published: "2026-01-01",
			headings: [],
			excerpt: "",
		},
		score: 1,
		titleParts: [{ text: slug, match: false }],
		snippet: [],
	};
}

describe("searchSitePages", () => {
	it("按完整名称命中，且排第一", () => {
		const { hits, total } = searchSitePages(samplePages, "碎碎念");
		assert.equal(total, 1);
		assert.equal(hits[0].page.url, "/notes/");
	});

	it("英文别名不区分大小写", () => {
		for (const query of ["notes", "Notes", "NOTES", "note"]) {
			const { hits } = searchSitePages(samplePages, query);
			assert.equal(hits[0]?.page.url, "/notes/", `查询 ${query}`);
		}
	});

	it("中文别名命中，并标出命中的别名", () => {
		const { hits } = searchSitePages(samplePages, "说说");
		assert.equal(hits[0].page.url, "/notes/");
		assert.equal(hits[0].matchedAlias, "说说");
		// 名称没命中、仅别名命中 → 高亮片段不标红
		assert.ok(hits[0].titleParts.every((part) => !part.match));
	});

	it("部分词命中：碎碎 → 碎碎念，关于 → 关于我", () => {
		assert.equal(
			searchSitePages(samplePages, "碎碎").hits[0]?.page.url,
			"/notes/",
		);
		assert.equal(
			searchSitePages(samplePages, "关于").hits[0]?.page.url,
			"/about/",
		);
	});

	it("名称命中时高亮保留原文并按关键词切分", () => {
		const { hits } = searchSitePages(samplePages, "碎碎念");
		assert.deepEqual(hits[0].titleParts, [
			{ text: "碎碎念", match: true },
		]);
		const partial = searchSitePages(samplePages, "碎碎").hits[0];
		assert.equal(
			partial.titleParts.map((part) => part.text).join(""),
			"碎碎念",
		);
		assert.ok(partial.titleParts.some((part) => part.match));
	});

	it("多词查询按 AND 组合", () => {
		assert.equal(searchSitePages(samplePages, "notes 说说").total, 1);
		assert.equal(searchSitePages(samplePages, "notes 相册").total, 0);
	});

	it("无结果不返回页面", () => {
		assert.deepEqual(searchSitePages(samplePages, "不存在的东西"), {
			hits: [],
			total: 0,
		});
		assert.deepEqual(searchSitePages(samplePages, "   "), {
			hits: [],
			total: 0,
		});
		assert.deepEqual(searchSitePages(samplePages, "！？。"), {
			hits: [],
			total: 0,
		});
	});

	it("空目录或无别名时不报错", () => {
		assert.equal(searchSitePages([], "notes").total, 0);
		const bare = [page({ name: "纯页面", url: "/plain/" })];
		assert.equal(searchSitePages(bare, "纯页面").total, 1);
		assert.equal(searchSitePages(bare, "plain").total, 1);
	});

	it("名称命中排在别名命中的前面", () => {
		const pages = [
			page({ id: "a", name: "别名A", url: "/a/", aliases: ["music"] }),
			page({ id: "b", name: "音乐", url: "/music/", aliases: ["player"] }),
		];
		const { hits } = searchSitePages(pages, "music");
		assert.equal(hits[0].page.url, "/a/");
		const { hits: byName } = searchSitePages(pages, "音乐");
		assert.equal(byName[0].page.url, "/music/");
	});

	it("同分时保持目录顺序", () => {
		const pages = [
			page({ id: "a", name: "笔记一", url: "/a/" }),
			page({ id: "b", name: "笔记二", url: "/b/" }),
		];
		const { hits } = searchSitePages(pages, "笔记");
		assert.deepEqual(
			hits.map((item) => item.page.url),
			["/a/", "/b/"],
		);
	});

	it("limit 截断返回条目但 total 是命中总数", () => {
		const pages = [
			page({ id: "a", name: "笔记一", url: "/a/" }),
			page({ id: "b", name: "笔记二", url: "/b/" }),
		];
		const { hits, total } = searchSitePages(pages, "笔记", { limit: 1 });
		assert.equal(total, 2);
		assert.equal(hits.length, 1);
	});
});

describe("SITE_PAGES 目录覆盖", () => {
	const urls = new Set(SITE_PAGES.map((item) => item.url));

	it("覆盖导航里的全部页面", () => {
		for (const url of [
			"/",
			"/archive/",
			"/series/",
			"/category/",
			"/tags/",
			"/notes/",
			"/gallery/",
			"/bangumi/",
			"/music/",
			"/chat/",
			"/monitor/",
			"/stats/",
			"/wallpaper/",
			"/about/",
			"/projects/",
			"/friends/",
			"/sponsors/",
		]) {
			assert.ok(urls.has(url), `缺少页面 ${url}`);
		}
	});

	it("典型搜索词能直达对应页面", () => {
		const cases: Array<[string, string]> = [
			["碎碎念", "/notes/"],
			["碎碎", "/notes/"],
			["notes", "/notes/"],
			["Notes", "/notes/"],
			["短笔记", "/notes/"],
			["项目", "/projects/"],
			["projects", "/projects/"],
			["相册", "/gallery/"],
			["gallery", "/gallery/"],
			["音乐", "/music/"],
			["追番", "/bangumi/"],
			["番剧", "/bangumi/"],
			["归档", "/archive/"],
			["archive", "/archive/"],
			["分类", "/category/"],
			["标签", "/tags/"],
			["系列", "/series/"],
			["关于", "/about/"],
			["about", "/about/"],
			["友链", "/friends/"],
			["friends", "/friends/"],
			["赞助", "/sponsors/"],
			["AI 助手", "/chat/"],
			["chat", "/chat/"],
			["助手", "/chat/"],
			["监控", "/monitor/"],
			["访问统计", "/stats/"],
			["统计", "/stats/"],
			["涂鸦壁纸生成器", "/wallpaper/"],
			["TG 涂鸦壁纸生成器", "/wallpaper/"],
			["壁纸生成器", "/wallpaper/"],
			["涂鸦", "/wallpaper/"],
			["TG", "/wallpaper/"],
			["封面生成器", "/wallpaper/"],
			["封面", "/wallpaper/"],
			["壁纸", "/wallpaper/"],
			["wallpaper", "/wallpaper/"],
			["首页", "/"],
		];
		for (const [query, url] of cases) {
			const { hits } = searchSitePages(SITE_PAGES, query);
			assert.equal(hits[0]?.page.url, url, `查询「${query}」应命中 ${url}`);
		}
	});

	it("无关查询不会带出页面", () => {
		assert.equal(searchSitePages(SITE_PAGES, "Redis 缓存过期").total, 0);
		assert.equal(searchSitePages(SITE_PAGES, "线程池").total, 0);
	});
});

describe("统一可选列表与状态文案", () => {
	it("页面结果在前、文章结果在后，Enter 能拿到正确目标", () => {
		const pageHits = searchSitePages(samplePages, "碎碎念").hits;
		const postHits = [hit("redis"), hit("mysql")];
		const entries = buildSearchResultEntries(pageHits, postHits);
		assert.equal(entries.length, 3);
		assert.equal(entries[0].kind, "page");
		assert.equal(entryTarget(entries[0]), "/notes/");
		assert.equal(entries[1].kind, "post");
		assert.equal(entryTarget(entries[1]), "/posts/redis/");
		assert.equal(entries[2].kind, "post");
		assert.equal(entryTarget(entries[2]), "/posts/mysql/");
		assert.equal(entryTarget(undefined), "");
	});

	it("只有页面命中时状态行不再提示没有文章", () => {
		const status = formatSearchStatus(1, 0, 0);
		assert.equal(status.text, "找到 1 个功能页面");
		assert.equal(status.total, 1);
	});

	it("页面和文章同时命中时给出分别计数", () => {
		assert.equal(formatSearchStatus(1, 3, 3).text, "页面 1 · 文章 3");
		assert.equal(
			formatSearchStatus(2, 30, 20).text,
			"页面 2 · 文章 30，显示前 20 篇文章",
		);
	});

	it("只有文章命中时保持原有文案", () => {
		assert.equal(formatSearchStatus(0, 2, 2).text, "共 2 篇");
		assert.equal(formatSearchStatus(0, 30, 20).text, "共 30 篇，显示前 20 篇");
	});

	it("都没有命中时提示文章或页面均无结果", () => {
		assert.equal(formatSearchStatus(0, 0, 0).text, "没有找到匹配的文章或页面");
	});
});
