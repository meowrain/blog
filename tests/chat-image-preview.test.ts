import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	isExternalImage,
	isPreviewable,
	previewLabel,
	stepPreviewIndex,
} from "../src/utils/chat-image-preview.ts";

const DATA = "data:image/jpeg;base64,AAAA";
const BLOB = "blob:https://blog.meowrain.cn/9a1c";
const HTTP = "http://img.example.com/a.png";
const HTTPS = "https://img.example.com/a.png";

describe("isPreviewable", () => {
	it("非空字符串才算：data / blob / http 都放行", () => {
		assert.equal(isPreviewable(DATA), true);
		assert.equal(isPreviewable(BLOB), true);
		assert.equal(isPreviewable(HTTPS), true);
		assert.equal(isPreviewable("/images/a.png"), true);
	});

	it("空串、空白以外的非字符串一律不算", () => {
		assert.equal(isPreviewable(""), false);
		assert.equal(isPreviewable(undefined), false);
		assert.equal(isPreviewable(null), false);
		assert.equal(isPreviewable(0), false);
		assert.equal(isPreviewable({}), false);
		assert.equal(isPreviewable(["data:image/jpeg;base64,AA"]), false);
	});
});

describe("isExternalImage", () => {
	it("http / https 才算外链（大小写不敏感）", () => {
		assert.equal(isExternalImage(HTTP), true);
		assert.equal(isExternalImage(HTTPS), true);
		assert.equal(isExternalImage("HTTP://IMG.EXAMPLE.COM/A.PNG"), true);
		assert.equal(isExternalImage("HtTpS://img.example.com/a.png"), true);
	});

	it("data / blob / 相对路径 / 协议相对地址都不算", () => {
		assert.equal(isExternalImage(DATA), false);
		assert.equal(isExternalImage(BLOB), false);
		assert.equal(isExternalImage("/images/a.png"), false);
		assert.equal(isExternalImage("images/a.png"), false);
		assert.equal(isExternalImage("//img.example.com/a.png"), false);
		assert.equal(isExternalImage("ftp://img.example.com/a.png"), false);
		assert.equal(isExternalImage(""), false);
	});
});

describe("stepPreviewIndex", () => {
	it("常规加减", () => {
		assert.equal(stepPreviewIndex(0, 1, 3), 1);
		assert.equal(stepPreviewIndex(2, -1, 3), 1);
	});

	it("到头就停：钳制在 [0, total-1]，不循环", () => {
		assert.equal(stepPreviewIndex(0, -1, 3), 0);
		assert.equal(stepPreviewIndex(2, 1, 3), 2);
		assert.equal(stepPreviewIndex(1, -9, 3), 0);
		assert.equal(stepPreviewIndex(1, 9, 3), 2);
	});

	it("单张原地不动", () => {
		assert.equal(stepPreviewIndex(0, 1, 1), 0);
		assert.equal(stepPreviewIndex(0, -1, 1), 0);
	});

	it("total <= 0 或非有限值一律回 0", () => {
		assert.equal(stepPreviewIndex(0, 1, 0), 0);
		assert.equal(stepPreviewIndex(2, 1, -3), 0);
		assert.equal(stepPreviewIndex(0, 1, Number.NaN), 0);
		assert.equal(stepPreviewIndex(0, 1, Number.POSITIVE_INFINITY), 0);
	});

	it("NaN 下标 / NaN 步长回 0 而不是 NaN", () => {
		assert.equal(stepPreviewIndex(Number.NaN, 1, 3), 0);
		assert.equal(stepPreviewIndex(0, Number.NaN, 3), 0);
		assert.equal(stepPreviewIndex(Number.NaN, Number.NaN, 3), 0);
	});

	it("越界下标算完照样落在区间内", () => {
		assert.equal(stepPreviewIndex(9, 1, 3), 2);
		assert.equal(stepPreviewIndex(-9, 1, 3), 0);
		assert.equal(stepPreviewIndex(9, -1, 3), 2);
	});
});

describe("previewLabel", () => {
	it("多张写 `1 / 3`", () => {
		assert.equal(previewLabel(0, 3), "1 / 3");
		assert.equal(previewLabel(2, 3), "3 / 3");
	});

	it("单张 / 空组返回空串（不渲染计数器）", () => {
		assert.equal(previewLabel(0, 1), "");
		assert.equal(previewLabel(0, 0), "");
		assert.equal(previewLabel(0, -2), "");
	});

	it("坏输入返回空串，越界下标钳制后再写", () => {
		assert.equal(previewLabel(Number.NaN, 3), "");
		assert.equal(previewLabel(0, Number.NaN), "");
		assert.equal(previewLabel(7, 3), "3 / 3");
		assert.equal(previewLabel(-7, 3), "1 / 3");
	});
});
