/**
 * 会话列表的**渲染行**：分组 + 拍平。
 *
 * 零依赖、无 DOM，`now` 由调用方传进来，所以能在 Node 里直接跑单测
 * （见 tests/chat-history-rows.test.ts）。
 *
 * 为什么要拍平成一层：改造前是「外层按组、内层按条目」两层 keyed each，
 * 某组变空时 `filter` 会把整组从外层数组摘掉 —— 内层条目的 out 过渡被父节点
 * 一起带走，动画能不能播取决于它是不是这一组里最后一个；`animate:flip` 也只
 * 能在同一组内补位，删掉「今天」最后一条后「昨天」首条升上来的位置变化不动。
 */

import type { ConversationMeta } from "./chat-core";

export type HistoryGroup = { label: string; items: ConversationMeta[] };

export type HistoryRow =
	| { kind: "label"; key: string; label: string }
	| { kind: "item"; key: string; item: ConversationMeta };

const DAY_MS = 86_400_000;

/** 分组标题的顺序是固定的：今天 → 昨天 → 近 7 天 → 更早 */
const LABELS = ["今天", "昨天", "近 7 天", "更早"] as const;

/**
 * 按「今天 / 昨天 / 近 7 天 / 更早」分组，空组丢弃。
 *
 * 分桶用的是**本地零点**：`now` 那一刻所在自然日的 00:00，不是滚动 24 小时窗口，
 * 否则「今天」会在半夜里悄悄改口。`now` 由调用方传入，函数自己不读系统时钟。
 */
export function groupConversations(
	list: readonly ConversationMeta[],
	now: number,
): HistoryGroup[] {
	const start = new Date(now);
	start.setHours(0, 0, 0, 0);
	const today = start.getTime();
	const buckets: HistoryGroup[] = LABELS.map((label) => ({ label, items: [] }));
	for (const c of list) {
		if (c.updatedAt >= today) buckets[0].items.push(c);
		else if (c.updatedAt >= today - DAY_MS) buckets[1].items.push(c);
		else if (c.updatedAt >= today - 6 * DAY_MS) buckets[2].items.push(c);
		else buckets[3].items.push(c);
	}
	return buckets.filter((b) => b.items.length);
}

/**
 * 分组拍平成一层渲染行：label 一行，紧跟它下面的每条会话各一行。
 *
 * `key` 全局唯一且是字符串（`animate:flip` 要求稳定 key）：`label:` 与 `item:`
 * 两个前缀保证互不冲突 —— 会话 id 是 uuid，但分组标题是中文，不该指望它们不撞。
 */
export function flattenGroups(groups: readonly HistoryGroup[]): HistoryRow[] {
	const rows: HistoryRow[] = [];
	for (const group of groups) {
		rows.push({
			kind: "label",
			key: `label:${group.label}`,
			label: group.label,
		});
		for (const item of group.items) {
			rows.push({ kind: "item", key: `item:${item.id}`, item });
		}
	}
	return rows;
}
