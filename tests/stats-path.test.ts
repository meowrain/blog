import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	encodeStatsPathSegment,
	normalizeStatsPath,
} from "../cloud-functions/_stats-path.js";
import { encodeStatsPath } from "../src/utils/stats-path.ts";

// 线上已存在的存储 key 形态（summary 里 pages/*.json 的 path 字段）。
const ONLINE_CN_PATH =
	"/posts/%E7%94%9F%E6%B4%BB/%E5%8F%91%E4%BA%9B%E5%8E%BB%E5%B9%B4%E5%88%B0%E4%BB%8A%E5%B9%B4%E6%8B%8D%E7%9A%84%E5%9B%BE/";
const ONLINE_CN_SLUG = "/posts/生活/发些去年到今年拍的图/";
const ONLINE_CN_ENCODED_SLUG =
	"/posts/%E7%94%9F%E6%B4%BB/%E5%8F%91%E4%BA%9B%E5%8E%BB%E5%B9%B4%E5%88%B0%E4%BB%8A%E5%B9%B4%E6%8B%8D%E7%9A%84%E5%9B%BE/";

describe("normalizeStatsPath：中文路径归一化", () => {
	it("纯 ASCII 路径原样保留", () => {
		assert.equal(normalizeStatsPath("/posts/pin/"), "/posts/pin/");
	});

	it("未编码中文、已编码、大小写混用的百分号编码归一到同一形态", () => {
		const expected = ONLINE_CN_PATH;
		assert.equal(normalizeStatsPath(ONLINE_CN_SLUG), expected);
		assert.equal(normalizeStatsPath(ONLINE_CN_ENCODED_SLUG), expected);
		// 小写的 %e7%94%9f 与混合大小写也归一到大写
		assert.equal(
			normalizeStatsPath(ONLINE_CN_ENCODED_SLUG.toLowerCase()),
			expected,
		);
		// 与线上已存 path 形态一致（key = sha1(path)）
		assert.equal(expected, ONLINE_CN_PATH);
	});

	it("前端 encodeStatsPath 产出与服务端归一化一致", () => {
		assert.equal(
			encodeStatsPath("/posts/生活/发些去年到今年拍的图/"),
			ONLINE_CN_PATH,
		);
		// 已编码输入不会二次编码
		assert.equal(encodeStatsPath(ONLINE_CN_PATH), ONLINE_CN_PATH);
		// 服务端拿到的就是编码态串（不依赖 searchParams 解码回中文）
		const query = `?path=${encodeURIComponent(encodeStatsPath(ONLINE_CN_SLUG))}`;
		const sp = new URLSearchParams(query);
		assert.equal(normalizeStatsPath(sp.get("path")), ONLINE_CN_PATH);
	});

	it("归一化幂等", () => {
		assert.equal(normalizeStatsPath(ONLINE_CN_PATH), ONLINE_CN_PATH);
		assert.equal(
			normalizeStatsPath(normalizeStatsPath(ONLINE_CN_SLUG)),
			ONLINE_CN_PATH,
		);
	});
});

describe("normalizeStatsPath：非法编码与特殊字符", () => {
	it("非法百分号编码不抛错，按段容错并编码成 %25", () => {
		assert.equal(normalizeStatsPath("/posts/100%/"), "/posts/100%25/");
		assert.equal(normalizeStatsPath("/posts/%E7/"), "/posts/%25E7/");
		// 容错后仍幂等
		assert.equal(
			normalizeStatsPath(normalizeStatsPath("/posts/100%/")),
			"/posts/100%25/",
		);
	});

	it("段内合法中文解码后保留逗号、括号等 pathname 允许的字符", () => {
		assert.equal(
			normalizeStatsPath("/posts/中间件/MySQL/MySQLbinlog,redolog和undolog/"),
			"/posts/%E4%B8%AD%E9%97%B4%E4%BB%B6/MySQL/MySQLbinlog,redolog%E5%92%8Cundolog/",
		);
		assert.equal(
			normalizeStatsPath("/posts/Java/JUC/JUC-start()和run()的区别/"),
			"/posts/Java/JUC/JUC-start()%E5%92%8Crun()%E7%9A%84%E5%8C%BA%E5%88%AB/",
		);
		// 已是 %2C / %28 的编码态也归一到浏览器的 pathname 形态（逗号/括号原样）
		assert.equal(
			normalizeStatsPath(
				"/posts/Java/JUC/JUC-start()%E5%92%8Crun()%E7%9A%84%E5%8C%BA%E5%88%AB/",
			),
			"/posts/Java/JUC/JUC-start()%E5%92%8Crun()%E7%9A%84%E5%8C%BA%E5%88%AB/",
		);
	});

	it("合法编码与未编码混用、非法序列与合法序列混用都能容错", () => {
		// 同一段里编码态与原文混用
		assert.equal(
			normalizeStatsPath("/posts/%E7%94%9F活/x/"),
			"/posts/%E7%94%9F%E6%B4%BB/x/",
		);
		// 同一段里合法的 UTF-8 序列 + 孤立的 %
		assert.equal(
			normalizeStatsPath("/posts/%E7%94%9F%/"),
			"/posts/%E7%94%9F%25/",
		);
		// 非法的 UTF-8 字节序列不抛错
		assert.equal(normalizeStatsPath("/posts/%FF/"), "/posts/%25FF/");
	});

	it("段内 %2F 不会变成路径分隔符", () => {
		assert.equal(
			encodeStatsPathSegment("a%2Fb"),
			encodeStatsPathSegment("a%2fb"),
		);
	});

	it("去掉查询参数与 hash，保留尾斜杠差异", () => {
		assert.equal(
			normalizeStatsPath("/posts/pin/?ref=abc#comments"),
			"/posts/pin/",
		);
		assert.equal(
			normalizeStatsPath("/posts/生活/x/?utm=1#top"),
			"/posts/%E7%94%9F%E6%B4%BB/x/",
		);
		assert.equal(normalizeStatsPath("/gallery"), "/gallery");
	});
});

describe("normalizeStatsPath：非文章路径与过滤", () => {
	it("普通站内页面", () => {
		assert.equal(normalizeStatsPath("/"), "/");
		assert.equal(normalizeStatsPath("/tags/中文"), "/tags/%E4%B8%AD%E6%96%87");
		assert.equal(normalizeStatsPath("/gallery"), "/gallery");
		assert.equal(normalizeStatsPath("/gallery/"), "/gallery/");
	});

	it("接口、_astro 与静态资源不统计", () => {
		assert.equal(normalizeStatsPath("/api/stats/collect"), null);
		assert.equal(normalizeStatsPath("/api"), null);
		assert.equal(normalizeStatsPath("/_astro/app.js"), null);
		assert.equal(normalizeStatsPath("/images/cover.webp"), null);
		assert.equal(normalizeStatsPath("/posts/pin/data.json"), null);
	});

	it("空值与非路径输入", () => {
		assert.equal(normalizeStatsPath(null), null);
		assert.equal(normalizeStatsPath(undefined), null);
		assert.equal(normalizeStatsPath(""), null);
		assert.equal(normalizeStatsPath("/posts/pin").startsWith("/"), true);
	});

	it("完整 URL 也能归一化成 pathname", () => {
		assert.equal(
			normalizeStatsPath("https://blog.meowrain.cn/posts/中文/x/"),
			"/posts/%E4%B8%AD%E6%96%87/x/",
		);
	});
});
