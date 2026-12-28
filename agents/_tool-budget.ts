/**
 * 工具结果进上下文前的预算裁剪 —— 纯逻辑、零 import。
 *
 * 两件事：
 * 1. 单条超过该工具的上限：不硬 slice（会切出半截 JSON，模型只看到语法错误），
 *    而是包成合法 JSON：{ truncated, originalLength, note, partial }，
 *    partial 按剩余配额截断，整体长度控制在 cap 附近；
 * 2. 累计超过 totalCap：沿用「丢最早」策略，但把整条替换成合法 JSON 省略提示，
 *    让模型知道可以重新调用工具取回来，而不是一段看不懂的裸文本。
 *
 * 只动「喂给模型」的 message —— tool_result 事件里给界面的始终是完整结果。
 */

export interface ToolBudgetEntry {
	/** 该工具消息在 messages 里的下标 */
	index: number;
	/** 单条回灌上限（字符） */
	cap: number;
}

export const TRUNCATED_TOOL_NOTE = '结果过长已截断；如需更多内容请缩小查询范围或分段读取';
export const OMITTED_TOOL_NOTE = '更早的检索结果因上下文预算被省略；如果还需要请重新调用相关工具';
export const OMITTED_TOOL_CONTENT = JSON.stringify({ omitted: true, note: OMITTED_TOOL_NOTE });

/** 把超长的工具结果截成合法 JSON，整体长度尽量贴近且不超过 cap */
export function truncateToolContent(content: string, cap: number): string {
	if (content.length <= cap) return content;
	const make = (partial: string) =>
		JSON.stringify({
			truncated: true,
			originalLength: content.length,
			note: TRUNCATED_TOOL_NOTE,
			partial,
		});
	const smallest = make('');
	if (smallest.length >= cap) return smallest;

	// JSON.stringify 会转义引号 / 换行 / 控制字符，不能直接按字符数切：
	// 二分找「序列化后仍放得进 cap」的最长前缀
	let low = 0;
	let high = Math.min(content.length, cap);
	while (low < high) {
		const mid = Math.ceil((low + high) / 2);
		if (make(content.slice(0, mid)).length <= cap) low = mid;
		else high = mid - 1;
	}
	return make(content.slice(0, low));
}

/** 对 messages 里所有登记过的工具消息执行单条截断 + 累计超限丢最早 */
export function applyToolBudget(
	messages: unknown[],
	toolMessages: ToolBudgetEntry[],
	totalCap: number,
): void {
	const entries: { role: string; content: string }[] = [];
	for (const { index, cap } of toolMessages) {
		const m = messages[index] as { role: string; content: string } | undefined;
		if (!m || typeof m.content !== 'string') continue;
		if (m.content.length > cap) m.content = truncateToolContent(m.content, cap);
		entries.push(m);
	}
	let total = entries.reduce((n, m) => n + m.content.length, 0);
	for (const m of entries) {
		if (total <= totalCap) break;
		if (m.content === OMITTED_TOOL_CONTENT) continue;
		total -= m.content.length - OMITTED_TOOL_CONTENT.length;
		m.content = OMITTED_TOOL_CONTENT;
	}
}
