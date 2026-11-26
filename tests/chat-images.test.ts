import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { MirrorTurn } from "../src/utils/chat-core.ts";
import {
	COMPRESS_LADDER,
	MAX_DATA_URL_BYTES,
	MAX_IMAGE_EDGE,
	MAX_TURN_IMAGE_BYTES,
	checkImageBudget,
	dataUrlBytes,
	isDataImageUrl,
	mirrorForRequest,
	totalImageBytes,
} from "../src/utils/chat-images.ts";

const IMG = "data:image/jpeg;base64,AAAA";
const IMG2 = "data:image/jpeg;base64,BBBB";

/** 造一个刚好这么多字符的 data URL（闸门看的是字符数） */
function fakeDataUrl(bytes: number): string {
	const head = "data:image/jpeg;base64,";
	return head + "A".repeat(Math.max(0, bytes - head.length));
}

describe("compressLadder", () => {
	it("第一档就是正常路径：最长边 1024", () => {
		assert.equal(COMPRESS_LADDER[0].edge, MAX_IMAGE_EDGE);
	});

	it("越往后越小：边长和质量都单调不增", () => {
		for (let i = 1; i < COMPRESS_LADDER.length; i++) {
			assert.ok(
				COMPRESS_LADDER[i].edge <= COMPRESS_LADDER[i - 1].edge,
				`第 ${i} 档边长没变小`,
			);
			assert.ok(
				COMPRESS_LADDER[i].quality <= COMPRESS_LADDER[i - 1].quality,
				`第 ${i} 档质量没降低`,
			);
		}
	});

	it("档位数量有限（最多 2-3 次重压），且质量在合法区间", () => {
		assert.ok(COMPRESS_LADDER.length >= 2 && COMPRESS_LADDER.length <= 4);
		for (const step of COMPRESS_LADDER) {
			assert.ok(step.quality > 0 && step.quality <= 1);
			assert.ok(step.edge >= 320);
		}
	});
});

describe("isDataImageUrl", () => {
	it("认 data:image/*;base64,", () => {
		assert.equal(isDataImageUrl(IMG), true);
		assert.equal(isDataImageUrl("data:image/png;base64,QQ=="), true);
		assert.equal(isDataImageUrl("  data:image/webp;base64,QQ==  "), true);
	});

	it("图床外链不是 data URL", () => {
		assert.equal(isDataImageUrl("https://img/a.jpg"), false);
		assert.equal(isDataImageUrl("data:text/plain;base64,QQ=="), false);
		assert.equal(isDataImageUrl(""), false);
		assert.equal(isDataImageUrl(null), false);
		assert.equal(isDataImageUrl(123), false);
	});
});

describe("dataUrlBytes / totalImageBytes", () => {
	it("按字符数算（过网的就是这串 base64）", () => {
		assert.equal(dataUrlBytes(IMG), IMG.length);
		assert.equal(dataUrlBytes(""), 0);
	});

	it("合计求和，空数组为 0", () => {
		assert.equal(totalImageBytes([]), 0);
		assert.equal(totalImageBytes([IMG, IMG2]), IMG.length + IMG2.length);
	});
});

describe("checkImageBudget", () => {
	it("小图放行", () => {
		assert.deepEqual(checkImageBudget([], IMG), { ok: true });
	});

	it("单张超限：scope=image，提示带实际体积", () => {
		const big = fakeDataUrl(MAX_DATA_URL_BYTES + 1);
		const verdict = checkImageBudget([], big);
		assert.equal(verdict.ok, false);
		if (!verdict.ok) {
			assert.equal(verdict.scope, "image");
			assert.match(verdict.message, /1\.5MB/);
		}
	});

	it("单张刚好到上限时放行（边界不算超）", () => {
		assert.equal(
			checkImageBudget([], fakeDataUrl(MAX_DATA_URL_BYTES)).ok,
			true,
		);
	});

	it("整轮合计超预算：scope=turn，不是这一张自己的问题", () => {
		// 每张都在 1.5MB 的单张上限之内，但三张加起来超了 3MB 的整轮预算
		const one = fakeDataUrl(1_200_000);
		const verdict = checkImageBudget([one, one], one);
		assert.equal(verdict.ok, false);
		if (!verdict.ok) {
			assert.equal(verdict.scope, "turn");
			assert.match(verdict.message, /少选一张/);
		}
	});

	it("已经发过的大图不重复占预算（传进来的是已有集合）", () => {
		const a = fakeDataUrl(1024);
		const b = fakeDataUrl(1024);
		assert.equal(checkImageBudget([a], b).ok, true);
		assert.equal(totalImageBytes([a, b]), 2048);
	});

	it("可自定义上限", () => {
		assert.equal(
			checkImageBudget([], fakeDataUrl(200), { perImage: 100 }).ok,
			false,
		);
		assert.equal(
			checkImageBudget([fakeDataUrl(80)], fakeDataUrl(80), {
				perImage: 100,
				perTurn: 100,
			}).ok,
			false,
		);
	});
});

describe("mirrorForRequest", () => {
	it("只有最后一条 user 消息带 images，旧的都摘掉", () => {
		const mirror: MirrorTurn[] = [
			{ role: "user", content: "第一轮", images: [IMG] },
			{ role: "assistant", content: "答一" },
			{ role: "user", content: "第二轮", images: [IMG2] },
		];
		const out = mirrorForRequest(mirror);
		assert.deepEqual(out, [
			{ role: "user", content: "第一轮" },
			{ role: "assistant", content: "答一" },
			{ role: "user", content: "第二轮", images: [IMG2] },
		]);
	});

	it("多轮带图时请求体不增长（第 n 轮也只有一份 base64）", () => {
		let mirror: MirrorTurn[] = [];
		for (let i = 0; i < 5; i++) {
			mirror = [
				...mirror,
				{ role: "user", content: `第${i}轮`, images: [fakeDataUrl(1000)] },
				{ role: "assistant", content: `答${i}` },
			];
		}
		const out = mirrorForRequest(mirror);
		const total = out.reduce((sum, t) => sum + (t.images?.length ?? 0), 0);
		assert.equal(total, 1);
	});

	it("纯文本会话原样通过（不带 images 字段）", () => {
		const mirror: MirrorTurn[] = [
			{ role: "user", content: "q1" },
			{ role: "assistant", content: "a1" },
			{ role: "user", content: "q2" },
		];
		assert.deepEqual(mirrorForRequest(mirror), mirror);
	});

	it("末尾是 assistant（流中的旧镜像）时，仍然只给最后一条 user 带图", () => {
		const mirror: MirrorTurn[] = [
			{ role: "user", content: "q1", images: [IMG] },
			{ role: "assistant", content: "a1" },
		];
		const out = mirrorForRequest(mirror);
		assert.deepEqual(out[0], { role: "user", content: "q1", images: [IMG] });
		assert.deepEqual(out[1], { role: "assistant", content: "a1" });
	});

	it("返回新数组、不改原对象（$state 代理不能被就地改）", () => {
		const turn: MirrorTurn = { role: "user", content: "q", images: [IMG] };
		const mirror = [turn];
		const out = mirrorForRequest(mirror);
		assert.notEqual(out, mirror);
		assert.equal(mirror[0].images?.length, 1);
		// 最后一轮的 images 也要是副本，别和运行时共用同一个数组
		assert.notEqual(out[0].images, turn.images);
		assert.deepEqual(out[0].images, [IMG]);
	});

	it("空数组不炸", () => {
		assert.deepEqual(mirrorForRequest([]), []);
	});
});
