import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	DAY_MS,
	RETENTION_DAYS,
	collectExpired,
	conversationIdOf,
	cutoffOf,
	deleteConversationCompat,
	isStaleRateSlot,
	lastActiveAt,
	normalizeRetentionDays,
} from "../cloud-functions/_chat-cleanup.js";

/**
 * 定时清理的纯逻辑。
 *
 * 这段逻辑会**真删数据**，所以每条用例的重点不是「删对了」，而是
 * 「不该删的没删」：时间戳缺失、顺序被打乱、配置字段写成乱码，
 * 都必须退化成「留着」，绝不能变成「全清」。
 */

const NOW = Date.UTC(2026, 10, 22, 2, 0, 0); // 2026-11-22 02:00 UTC
const DAY = DAY_MS;

describe("normalizeRetentionDays", () => {
	it("不传时用默认 15 天", () => {
		assert.equal(normalizeRetentionDays(undefined), RETENTION_DAYS);
		assert.equal(RETENTION_DAYS, 15);
	});

	it("字符串数字照常解析（环境变量都是字符串）", () => {
		assert.equal(normalizeRetentionDays("30"), 30);
		assert.equal(normalizeRetentionDays(" 7 "), 7);
	});

	it("乱写成 0 / 负数 / 非数字时退回默认值，不当成「立刻清空」", () => {
		for (const bad of [
			0,
			-5,
			"",
			"abc",
			null,
			Number.NaN,
			Number.POSITIVE_INFINITY,
		]) {
			assert.equal(normalizeRetentionDays(bad), RETENTION_DAYS);
		}
	});

	it("过大时钳到 365 天", () => {
		assert.equal(normalizeRetentionDays(99999), 365);
	});

	it("小数向下取整", () => {
		assert.equal(normalizeRetentionDays(15.9), 15);
	});
});

describe("cutoffOf", () => {
	it("15 天前正好落在分界线上", () => {
		assert.equal(cutoffOf(NOW), NOW - 15 * DAY);
		assert.equal(cutoffOf(NOW, 1), NOW - DAY);
	});
});

describe("lastActiveAt", () => {
	it("优先 lastMessageAt", () => {
		assert.equal(lastActiveAt({ lastMessageAt: 100, createdAt: 50 }), 100);
	});

	it("没有 lastMessageAt 时退回 createdAt（空会话只有后者）", () => {
		assert.equal(lastActiveAt({ createdAt: 50 }), 50);
	});

	it("两种字段都没有 / 非法时返回 null", () => {
		assert.equal(lastActiveAt({}), null);
		assert.equal(lastActiveAt(null), null);
		assert.equal(lastActiveAt({ lastMessageAt: "abc", createdAt: 0 }), null);
	});
});

describe("conversationIdOf", () => {
	it("camelCase 与 snake_case 都认", () => {
		assert.equal(conversationIdOf({ conversationId: "a" }), "a");
		assert.equal(conversationIdOf({ conversation_id: " b " }), "b");
	});

	it("缺失时是空串", () => {
		assert.equal(conversationIdOf({}), "");
		assert.equal(conversationIdOf(null), "");
	});
});

describe("collectExpired", () => {
	const cutoff = NOW - 15 * DAY;
	const at = (days, id = `c${days}`) => ({
		conversationId: id,
		lastMessageAt: NOW - days * DAY,
	});

	it("只挑空闲超过保留期的", () => {
		const { due } = collectExpired([at(30), at(20), at(16), at(1)], cutoff, 10);
		assert.deepEqual(due, ["c30", "c20", "c16"]);
	});

	it("恰好 15 天不算过期（边界保留）", () => {
		const { due } = collectExpired([at(15)], cutoff, 10);
		assert.deepEqual(due, []);
	});

	it("遇到第一条未过期的就停（升序前提下的早停）", () => {
		const items = [at(30), at(20), at(3), at(40)];
		const { due, hitFresh } = collectExpired(items, cutoff, 10);
		assert.deepEqual(due, ["c30", "c20"]);
		assert.equal(hitFresh, true);
	});

	it("时间戳缺失的条目跳过并计数，绝不当成过期", () => {
		const items = [
			at(30),
			{ conversationId: "bad" },
			{ lastMessageAt: "oops", conversationId: "bad2" },
		];
		const { due, unknown } = collectExpired(items, cutoff, 10);
		assert.deepEqual(due, ["c30"]);
		assert.equal(unknown, 2);
	});

	it("limit 为 0 时不返回任何删除项", () => {
		assert.deepEqual(collectExpired([at(30)], cutoff, 0).due, []);
	});

	it("空输入 / 非数组不炸", () => {
		assert.deepEqual(collectExpired([], cutoff, 10).due, []);
		assert.deepEqual(collectExpired(null, cutoff, 10).due, []);
	});

	it("sort 顺序被打乱时最多少删，不会把新鲜的删掉", () => {
		const items = [at(1), at(30)];
		const { due } = collectExpired(items, cutoff, 10);
		assert.deepEqual(due, []);
	});
});

describe("deleteConversationCompat", () => {
	it("单对象签名先成功就不再退位置参数", async () => {
		const calls = [];
		const store = {
			deleteConversation: async (arg) => {
				calls.push(arg);
			},
		};
		const res = await deleteConversationCompat(store, "conv-1");
		assert.deepEqual(res, { dropped: true });
		assert.deepEqual(calls, [{ conversationId: "conv-1" }]);
	});

	it("单对象抛错时退回位置参数", async () => {
		const calls = [];
		const store = {
			deleteConversation: async (arg) => {
				calls.push(arg);
				if (typeof arg === "object") throw new Error("expects positional");
			},
		};
		const res = await deleteConversationCompat(store, "conv-1");
		assert.deepEqual(res, { dropped: true });
		assert.deepEqual(calls, [{ conversationId: "conv-1" }, "conv-1"]);
	});

	it("两种都失败时如实返回错误，不假装删掉了", async () => {
		const store = {
			deleteConversation: async () => {
				throw new Error("nope");
			},
		};
		const res = await deleteConversationCompat(store, "conv-1");
		assert.equal(res.dropped, false);
		assert.equal(res.error, "nope");
	});

	it("运行时没有这个 API 时不调用", async () => {
		const res = await deleteConversationCompat({}, "conv-1");
		assert.equal(res.dropped, false);
		assert.match(res.error, /unavailable/);
	});
});

describe("isStaleRateSlot", () => {
	const window = 60 * 60 * 1000;

	it("窗口内还有命中时保留", () => {
		assert.equal(isStaleRateSlot({ hits: [NOW - 1000] }, NOW, window), false);
	});

	it("全部滑出窗口就是垃圾", () => {
		assert.equal(
			isStaleRateSlot({ hits: [NOW - 2 * window] }, NOW, window),
			true,
		);
	});

	it("空文档 / 坏时间戳都回收", () => {
		assert.equal(isStaleRateSlot({ hits: [] }, NOW, window), true);
		assert.equal(isStaleRateSlot(null, NOW, window), true);
		assert.equal(isStaleRateSlot({ hits: ["abc"] }, NOW, window), true);
	});
});
