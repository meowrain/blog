import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	MAX_DATA_URL_CHARS,
	OMITTED_IMAGE_NOTE,
	buildImageNote,
	buildUserContent,
	fetchImageAsDataUrl,
	isDataImageUrl,
	isVisionRejection,
	normalizeIncomingImages,
	stripImagesFromText,
} from "../agents/_multimodal.ts";

const IMG = "data:image/png;base64,AAAA";
const IMG2 = "data:image/png;base64,BBBB";

describe("buildUserContent", () => {
	it("无图时严格返回入参字符串（字节级不变）", () => {
		const text = "  解释一下 CAP\n定理 ";
		const out = buildUserContent({ text });
		assert.equal(out, text);
		assert.equal(typeof out, "string");
	});

	it("images 传空数组也走无图分支", () => {
		assert.equal(buildUserContent({ text: "hi", images: [] }), "hi");
	});

	it("有图时顺序正确：text 在前，图片按传入顺序", () => {
		const out = buildUserContent({ text: "看图", images: [IMG, IMG2] });
		assert.ok(Array.isArray(out));
		assert.deepEqual(out, [
			{ type: "text", text: "看图" },
			{ type: "image_url", image_url: { url: IMG } },
			{ type: "image_url", image_url: { url: IMG2 } },
		]);
	});

	it("没视觉能力时退成纯文本，带链接与说明", () => {
		const out = buildUserContent({
			text: "看图",
			images: ["https://img/a.jpg"],
			visionOk: false,
		});
		assert.equal(typeof out, "string");
		assert.ok((out as string).includes("https://img/a.jpg"));
		assert.ok((out as string).includes("不能读图"));
	});

	it("纯图（无文字）在能读图时不塞空 text part", () => {
		const out = buildUserContent({ text: "  ", images: [IMG] });
		assert.deepEqual(out, [{ type: "image_url", image_url: { url: IMG } }]);
	});
});

describe("buildImageNote", () => {
	it("逐条编号列出链接", () => {
		const note = buildImageNote(["https://a.jpg", "https://b.jpg"]);
		assert.ok(note.includes("1. https://a.jpg"));
		assert.ok(note.includes("2. https://b.jpg"));
	});

	it("空输入返回空串", () => {
		assert.equal(buildImageNote([]), "");
	});
});

describe("stripImagesFromText", () => {
	it("历史轮次的图片替换成占位文本", () => {
		const out = stripImagesFromText(
			"看图\n![图片](https://img/a.jpg)\n![图片](https://img/b.jpg)",
		);
		assert.equal(out, `看图\n${OMITTED_IMAGE_NOTE}\n${OMITTED_IMAGE_NOTE}`);
	});

	it("无图原文返回", () => {
		assert.equal(stripImagesFromText("plain"), "plain");
	});
});

describe("isVisionRejection", () => {
	it("认得图片相关的 400", () => {
		assert.equal(
			isVisionRejection(400, "invalid content: image_url is not supported"),
			true,
		);
		assert.equal(
			isVisionRejection(400, "multimodal is not enabled for this model"),
			true,
		);
		assert.equal(isVisionRejection(422, "unsupported vision input"), true);
	});

	it("别的不相关 400 不当视觉问题", () => {
		assert.equal(isVisionRejection(400, "temperature must be <= 2"), false);
		assert.equal(isVisionRejection(400, "context length exceeded"), false);
		assert.equal(isVisionRejection(402, "insufficient_balance"), false);
	});

	it("400/422 没给原因时按视觉不支持处理（聚合网关拒图只回通用壳子）", () => {
		assert.equal(isVisionRejection(400, ""), true);
		assert.equal(
			isVisionRejection(
				400,
				'{"error":{"message":"[code=upstream_error] The request could not be completed.","type":"upstream_error"}}',
			),
			true,
		);
		// 404 之类即便 body 是空的，也不是 content array 的锅
		assert.equal(isVisionRejection(404, ""), false);
	});

	it("5xx / 429 不触发降级（那是暂时性错误）", () => {
		assert.equal(isVisionRejection(500, "image_url boom"), false);
		assert.equal(isVisionRejection(429, "image_url rate limit"), false);
	});
});

describe("fetchImageAsDataUrl", () => {
	const realFetch = globalThis.fetch;

	it("正常图片转成 data URL", async () => {
		globalThis.fetch = (async () =>
			new Response(new Uint8Array([1, 2, 3]), {
				status: 200,
				headers: { "content-type": "image/png" },
			})) as typeof fetch;
		const url = await fetchImageAsDataUrl("https://img/a.png");
		assert.equal(
			url,
			`data:image/png;base64,${Buffer.from([1, 2, 3]).toString("base64")}`,
		);
		globalThis.fetch = realFetch;
	});

	it("非 2xx / 非 http 协议 / 超体积都返回 null", async () => {
		globalThis.fetch = (async () =>
			new Response("nope", { status: 404 })) as typeof fetch;
		assert.equal(await fetchImageAsDataUrl("https://img/a.png"), null);
		assert.equal(await fetchImageAsDataUrl("data:image/png;base64,AA"), null);

		globalThis.fetch = (async () =>
			new Response(new Uint8Array(16), {
				status: 200,
				headers: { "content-type": "image/png", "content-length": "16" },
			})) as typeof fetch;
		assert.equal(
			await fetchImageAsDataUrl("https://img/a.png", { maxBytes: 8 }),
			null,
		);
		globalThis.fetch = realFetch;
	});

	it("网络异常不抛，返回 null", async () => {
		globalThis.fetch = (async () => {
			throw new Error("network down");
		}) as typeof fetch;
		assert.equal(await fetchImageAsDataUrl("https://img/a.png"), null);
		globalThis.fetch = realFetch;
	});
});

describe("isDataImageUrl", () => {
	it("认前端直传的 data URL", () => {
		assert.equal(isDataImageUrl(IMG), true);
		assert.equal(isDataImageUrl("  data:image/gif;base64,R0lG  "), true);
	});

	it("外链、空值、非图片 data URL 都不算", () => {
		assert.equal(isDataImageUrl("https://img/a.jpg"), false);
		assert.equal(isDataImageUrl("data:text/plain;base64,QQ=="), false);
		assert.equal(isDataImageUrl(""), false);
		assert.equal(isDataImageUrl(null), false);
	});
});

describe("normalizeIncomingImages", () => {
	it("外链与 data URL 都收（老会话兼容）", () => {
		const out = normalizeIncomingImages([
			"https://img/a.jpg",
			"data:image/png;base64,AAAA",
		]);
		assert.deepEqual(out, {
			images: ["https://img/a.jpg", "data:image/png;base64,AAAA"],
			dropped: 0,
		});
	});

	it("非法来源被过滤，不算 dropped（那是请求本身脏了）", () => {
		const out = normalizeIncomingImages([
			"javascript:alert(1)",
			"data:text/html;base64,QQ==",
			"  ",
			42,
			null,
		]);
		assert.deepEqual(out, { images: [], dropped: 0 });
	});

	it("超大 data URL 丢掉并计数（data URL 没法先看 Content-Length）", () => {
		const small = "data:image/jpeg;base64,AAAA";
		const big = `data:image/jpeg;base64,${"A".repeat(MAX_DATA_URL_CHARS)}`;
		const out = normalizeIncomingImages([small, big, small]);
		assert.deepEqual(out.images, [small, small]);
		assert.equal(out.dropped, 1);
	});

	it("外链不受体积闸门限制（大小要看抓回来才知道，那边另有 maxBytes）", () => {
		const long = `https://img/${"a".repeat(MAX_DATA_URL_CHARS)}`;
		const out = normalizeIncomingImages([long]);
		assert.deepEqual(out.images, [long]);
		assert.equal(out.dropped, 0);
	});

	it("按张数上限截断（服务端兜底，前端也限 3 张）", () => {
		const out = normalizeIncomingImages(
			[
				"data:image/png;base64,A",
				"data:image/png;base64,B",
				"data:image/png;base64,C",
				"data:image/png;base64,D",
			],
			{ maxPerTurn: 3 },
		);
		assert.equal(out.images.length, 3);
	});

	it("非数组不炸", () => {
		for (const raw of [undefined, null, "nope", {}, 1]) {
			assert.deepEqual(normalizeIncomingImages(raw), {
				images: [],
				dropped: 0,
			});
		}
	});
});
