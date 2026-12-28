import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildGalleryIndex } from "../scripts/generate-gallery-index.js";

describe("gallery 索引的实况照片配对", () => {
	it("MOV 不单独成条目，按同目录同 basename 配到静帧 live.video", () => {
		const images = buildGalleryIndex([
			"2026/12/28/clip.jpg",
			"2026/12/28/clip.mov",
			"2026/12/28/plain.png",
			"2026/12/28/orphan.mov",
		]);
		assert.equal(images.length, 2);
		const byName = Object.fromEntries(images.map((x: any) => [x.filename, x]));
		assert.deepEqual(byName["clip.jpg"].live, {
			video: "/api/i/2026/12/28/clip.mov",
		});
		assert.equal(byName["plain.png"].live, undefined);
		assert.equal(byName["orphan.mov"], undefined);
	});

	it("支持 .heic 静帧与 .mp4 伴生视频，忽略大小写", () => {
		const images = buildGalleryIndex([
			"2026/12/28/IMG.heic",
			"2026/12/28/img.MOV",
		]);
		assert.equal(images.length, 1);
		assert.deepEqual(images[0].live, {
			video: "/api/i/2026/12/28/img.MOV",
		});
	});

	it("原图不存在时有 live 字段才保留，没有则保持旧字段结构", () => {
		const images = buildGalleryIndex(["2026/12/28/a.png"]);
		assert.deepEqual(images, [
			{
				url: "/api/i/2026/12/28/a.png",
				filename: "a.png",
				year: "2026",
				month: "12",
				day: "28",
				date: "2026-12-28",
			},
		]);
	});
});
