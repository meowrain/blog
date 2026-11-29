import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ConversationMeta } from "../src/utils/chat-core.ts";
import {
	type HistoryGroup,
	flattenGroups,
	groupConversations,
} from "../src/utils/chat-history-rows.ts";

const DAY = 86_400_000;

/** 某一天的本地零点（分组用的锚点就是它） */
function todayStart(now: number): number {
	const d = new Date(now);
	d.setHours(0, 0, 0, 0);
	return d.getTime();
}

/** 固定一个「现在」：2024-05-20 12:34:56 本地时间，避免跨零点跑测试时抖 */
const NOW = (() => {
	const d = new Date(2024, 4, 20, 12, 34, 56, 789);
	return d.getTime();
})();
const TODAY = todayStart(NOW);

function meta(id: string, updatedAt: number, title = id): ConversationMeta {
	return { id, title, updatedAt };
}

function labels(groups: HistoryGroup[]): string[] {
	return groups.map((g) => g.label);
}

describe("groupConversations", () => {
	it("四个分组的边界：恰好在今天零点、today-1d、today-7d、更早", () => {
		const groups = groupConversations(
			[
				meta("today", TODAY),
				meta("today-late", TODAY + 11 * 3600_000),
				meta("yesterday", TODAY - DAY),
				meta("week-edge-in", TODAY - 6 * DAY),
				meta("week-edge-out", TODAY - 7 * DAY),
				meta("older", TODAY - 30 * DAY),
			],
			NOW,
		);

		assert.deepEqual(labels(groups), ["今天", "昨天", "近 7 天", "更早"]);
		assert.deepEqual(
			groups[0].items.map((c) => c.id),
			["today", "today-late"],
		);
		// `today - 1d` 正好是昨天零点：算「昨天」，不是「近 7 天」
		assert.deepEqual(
			groups[1].items.map((c) => c.id),
			["yesterday"],
		);
		// 近 7 天含 today-6d，不含 today-7d
		assert.deepEqual(
			groups[2].items.map((c) => c.id),
			["week-edge-in"],
		);
		assert.deepEqual(
			groups[3].items.map((c) => c.id),
			["week-edge-out", "older"],
		);
	});

	it("updatedAt 落在零点前一毫秒归「昨天」，正好零点归「今天」", () => {
		const groups = groupConversations(
			[meta("floor", TODAY), meta("before", TODAY - 1)],
			NOW,
		);
		assert.deepEqual(labels(groups), ["今天", "昨天"]);
		assert.deepEqual(
			groups[0].items.map((c) => c.id),
			["floor"],
		);
		assert.deepEqual(
			groups[1].items.map((c) => c.id),
			["before"],
		);
	});

	it("updatedAt 相等时也都落进同一个桶", () => {
		const groups = groupConversations(
			[meta("a", TODAY + 1), meta("b", TODAY + 1), meta("c", TODAY + 1)],
			NOW,
		);
		assert.deepEqual(labels(groups), ["今天"]);
		assert.equal(groups[0].items.length, 3);
	});

	it("空组被丢弃：只有「更早」时只剩一个组", () => {
		const groups = groupConversations([meta("old", TODAY - 40 * DAY)], NOW);
		assert.deepEqual(labels(groups), ["更早"]);
		assert.equal(groups.length, 1);
	});

	it("空输入得到空数组", () => {
		assert.deepEqual(groupConversations([], NOW), []);
	});

	it("分组顺序固定，不随输入顺序变", () => {
		const groups = groupConversations(
			[
				meta("old", TODAY - 40 * DAY),
				meta("week", TODAY - 2 * DAY),
				meta("yesterday", TODAY - DAY),
				meta("today", TODAY),
			],
			NOW,
		);
		assert.deepEqual(labels(groups), ["今天", "昨天", "近 7 天", "更早"]);
	});

	it("组内保持传入顺序（排序由 upsertConversation 负责，这里不重排）", () => {
		const groups = groupConversations(
			[meta("b", TODAY - 2), meta("a", TODAY - 1)],
			NOW,
		);
		assert.deepEqual(
			groups[0].items.map((c) => c.id),
			["b", "a"],
		);
	});

	it("now 变了同一条数据会换组（证明没偷读系统时钟）", () => {
		const item = meta("x", TODAY - DAY);
		assert.deepEqual(labels(groupConversations([item], NOW)), ["昨天"]);
		// 把 now 往前推一天：同一个时间戳变成「今天」
		assert.deepEqual(labels(groupConversations([item], NOW - DAY)), ["今天"]);
		// 再往后推 30 天：掉进「更早」
		assert.deepEqual(labels(groupConversations([item], NOW + 30 * DAY)), [
			"更早",
		]);
	});

	it("跨零点按本地自然日算，不是滚动 24 小时窗口", () => {
		// 今天 00:30 那一刻，「昨天 23:50」只差 40 分钟，仍算昨天
		const justAfterMidnight = TODAY + 30 * 60_000;
		const groups = groupConversations(
			[meta("late", TODAY - 10 * 60_000), meta("now", justAfterMidnight)],
			justAfterMidnight,
		);
		assert.deepEqual(labels(groups), ["今天", "昨天"]);
	});
});

describe("flattenGroups", () => {
	it("label / item 交替出现", () => {
		const rows = flattenGroups(
			groupConversations([meta("a", TODAY), meta("b", TODAY - DAY)], NOW),
		);
		assert.deepEqual(
			rows.map((r) => r.kind),
			["label", "item", "label", "item"],
		);
		assert.deepEqual(
			rows.map((r) => r.key),
			["label:今天", "item:a", "label:昨天", "item:b"],
		);
	});

	it("空输入返回 []", () => {
		assert.deepEqual(flattenGroups([]), []);
	});

	it("单组单条时的形状", () => {
		const rows = flattenGroups([
			{ label: "今天", items: [meta("only", TODAY)] },
		]);
		assert.equal(rows.length, 2);
		assert.equal(rows[0].kind, "label");
		assert.equal(rows[1].kind, "item");
		if (rows[0].kind === "label") assert.equal(rows[0].label, "今天");
		if (rows[1].kind === "item") assert.equal(rows[1].item.id, "only");
	});

	it("key 全局唯一（标题与 id 撞名也不会重复）", () => {
		// 故意让会话 id 等于分组标题：靠 `label:` / `item:` 前缀区分
		const rows = flattenGroups([
			{ label: "今天", items: [meta("今天", TODAY), meta("x", TODAY)] },
			{ label: "昨天", items: [meta("昨天", TODAY - DAY)] },
		]);
		const keys = rows.map((r) => r.key);
		assert.equal(new Set(keys).size, keys.length);
		assert.deepEqual(keys, [
			"label:今天",
			"item:今天",
			"item:x",
			"label:昨天",
			"item:昨天",
		]);
	});

	it("每个 item 行都带着完整的会话数据", () => {
		const rows = flattenGroups([
			{ label: "今天", items: [meta("a", TODAY, "标题 A")] },
		]);
		const item = rows.find((r) => r.kind === "item");
		assert.ok(item && item.kind === "item");
		assert.deepEqual(item.item, { id: "a", title: "标题 A", updatedAt: TODAY });
	});
});
