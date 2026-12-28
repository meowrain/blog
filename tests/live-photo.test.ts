import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	createLivePhoto,
	deriveLiveVideoUrl,
	matchLiveImage,
	parseLiveTitle,
	transformLivePhotos,
} from "../src/plugins/rehype-live-photo.mjs";

const img = (properties: Record<string, unknown> = {}) => ({
	type: "element" as const,
	tagName: "img",
	properties,
	children: [],
});

const root = (...children: unknown[]) => ({
	type: "root",
	children,
});

describe("parseLiveTitle", () => {
	it("识别 title=live 与 live:<url>", () => {
		assert.deepEqual(parseLiveTitle("live"), { video: null });
		assert.deepEqual(parseLiveTitle("  LIVE  "), { video: null });
		assert.deepEqual(parseLiveTitle("live:https://x/a.mov"), {
			video: "https://x/a.mov",
		});
		assert.deepEqual(parseLiveTitle("live: /api/i/a.mov"), {
			video: "/api/i/a.mov",
		});
	});

	it("普通 title 不当成实况标记", () => {
		assert.equal(parseLiveTitle("风景"), null);
		assert.equal(parseLiveTitle("lively"), null);
		assert.equal(parseLiveTitle(undefined), null);
		assert.equal(parseLiveTitle(123), null);
	});
});

describe("deriveLiveVideoUrl", () => {
	it("同目录同名换成 .mov，保留绝对/相对地址与编码", () => {
		assert.equal(
			deriveLiveVideoUrl("https://blog.meowrain.cn/api/i/2026/12/28/abc-1.jpg"),
			"https://blog.meowrain.cn/api/i/2026/12/28/abc-1.mov",
		);
		assert.equal(
			deriveLiveVideoUrl("/api/i/2026/12/28/abc.webp?x=1#frag"),
			"/api/i/2026/12/28/abc.mov",
		);
		assert.equal(
			deriveLiveVideoUrl("/api/i/2026/12/28/%E4%B8%AD%E6%96%87.heic"),
			"/api/i/2026/12/28/%E4%B8%AD%E6%96%87.mov",
		);
	});

	it("非图片扩展名或空值返回 null", () => {
		assert.equal(deriveLiveVideoUrl("/api/i/a.svg"), null);
		assert.equal(deriveLiveVideoUrl("/api/i/a.mov"), null);
		assert.equal(deriveLiveVideoUrl(""), null);
		assert.equal(deriveLiveVideoUrl(null), null);
	});
});

describe("matchLiveImage 与 transformLivePhotos", () => {
	it("title=live 的图片按约定推导 MOV 并包成 live-photo", () => {
		const tree = root(
			img({
				src: "/api/i/2026/12/28/abc.jpg",
				alt: "海边",
				title: "live",
			}),
		);
		transformLivePhotos(tree);
		assert.equal(tree.children.length, 1);
		const span = tree.children[0] as any;
		assert.equal(span.tagName, "span");
		assert.deepEqual(span.properties.className, ["live-photo"]);
		assert.equal(
			span.properties["data-live-video"],
			"/api/i/2026/12/28/abc.mov",
		);

		const still = span.children[0];
		assert.equal(still.tagName, "img");
		assert.equal(still.properties.src, "/api/i/2026/12/28/abc.jpg");
		// title 只是实况标记，不留在图片上
		assert.equal(still.properties.title, undefined);
		assert.ok(still.properties.className.includes("live-photo-still"));

		const video = span.children[1];
		assert.equal(video.tagName, "video");
		assert.equal(video.properties.src, "/api/i/2026/12/28/abc.mov");
		assert.equal(video.properties.muted, true);
		assert.equal(video.properties.loop, true);
		assert.equal(video.properties.playsinline, true);
		assert.equal(video.properties.preload, "metadata");
		assert.ok(video.properties.className.includes("live-photo-video"));

		const badge = span.children[2];
		assert.equal(badge.tagName, "span");
		assert.equal(badge.children[0].value, "LIVE");
	});

	it("title=live:<url> 用显式视频地址", () => {
		const tree = root(
			img({
				src: "/api/i/2026/12/28/abc.jpg",
				title: "live: https://cdn.example/x.mov",
			}),
		);
		transformLivePhotos(tree);
		const span = tree.children[0] as any;
		assert.equal(span.properties["data-live-video"], "https://cdn.example/x.mov");
	});

	it("原始 HTML 的 data-live + data-live-video 也支持", () => {
		const tree = root(
			img({
				src: "/api/i/a.jpg",
				"data-live": "",
				"data-live-video": "/api/i/custom.mov",
			}),
		);
		transformLivePhotos(tree);
		const span = tree.children[0] as any;
		assert.equal(span.properties["data-live-video"], "/api/i/custom.mov");
	});

	it("普通图片、非 live title、不支持推导的扩展名保持原样", () => {
		const plain = img({ src: "/api/i/a.jpg", title: "普通标题" });
		const svg = img({ src: "/api/i/a.svg", title: "live" });
		const tree = root(plain, svg);
		transformLivePhotos(tree);
		assert.equal(tree.children[0], plain);
		assert.equal(tree.children[1], svg);
	});

	it("重复处理幂等（已包过的 live-photo 不再匹配）", () => {
		const tree = root(img({ src: "/api/i/a.jpg", title: "live" }));
		transformLivePhotos(tree);
		const once = JSON.stringify(tree);
		transformLivePhotos(tree);
		assert.equal(JSON.stringify(tree), once);
	});

	it("createLivePhoto 保留原有 class 数组", () => {
		const node = createLivePhoto(
			img({ src: "/a.jpg", className: ["wide"] }) as any,
			"/a.mov",
		) as any;
		const still = node.children[0];
		assert.deepEqual(still.properties.className, ["wide", "live-photo-still"]);
	});

	it("matchLiveImage 对已处理的节点返回 null", () => {
		assert.equal(
			matchLiveImage(
				img({ src: "/a.jpg", title: "live", className: "live-photo-still" }),
			),
			null,
		);
	});
});
