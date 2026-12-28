/**
 * 重复工具调用检测（loop guard）—— 纯逻辑、零 import。
 *
 * 模型经常在同一条请求里原样重发同一个工具调用（或换一轮再来一次）：
 * 第一次已经执行过，后面纯属浪费轮次和上下文。这里按「工具名 + 规范化参数」
 * 精确匹配：JSON 键排序后比对，不要求语义等价。
 *
 * 为什么单独成文件：要用 node:test 直接铺单测，零 import 才能被原生剥类型加载。
 */

export const DUPLICATE_CALL_SUMMARY = '重复调用已跳过';
export const DUPLICATE_CALL_HINT =
	'这条调用与之前完全相同，已经执行过。请直接使用之前的结果、换关键词或换工具，不要原样重复。';

/** 键排序后的稳定序列化：对象键按字典序，数组保持原顺序 */
function stableStringify(value: unknown): string {
	if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
	if (Array.isArray(value)) {
		return `[${value.map((item) => (item === undefined ? 'null' : stableStringify(item))).join(',')}]`;
	}
	const obj = value as Record<string, unknown>;
	const keys = Object.keys(obj)
		.filter((key) => obj[key] !== undefined)
		.sort();
	return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(obj[key])}`).join(',')}}`;
}

/** 把一条调用的原始 JSON 参数规范化成可比较的字符串；不是合法 JSON 时退回原文 */
export function normalizeToolArgs(args: string): string {
	const raw = String(args ?? '').trim();
	if (!raw) return '{}';
	try {
		return stableStringify(JSON.parse(raw));
	} catch {
		return raw;
	}
}

/** 工具调用的指纹：工具名 + 规范化参数 */
export function toolCallKey(name: string, args: string): string {
	return JSON.stringify([name, normalizeToolArgs(args)]);
}

export interface ToolCallClaim {
	/** 规范化后的调用指纹 */
	key: string;
	/** 之前是否已经出现过完全相同的调用 */
	duplicate: boolean;
}

export interface ToolCallGuard {
	/**
	 * 占位并判定：第一次出现返回 duplicate=false 并登记；之后相同指纹返回 true。
	 * 同步执行，所以同一批并发调用里也按调用顺序「先到先执行」。
	 */
	claim(name: string, args: string): ToolCallClaim;
	/** 记下第一次调用的结果摘要，供后续重复调用引用 */
	remember(key: string, summary: string): void;
	/** 取已记下的摘要（第一次调用还没结束时为空串） */
	summaryOf(key: string): string;
}

export function createToolCallGuard(): ToolCallGuard {
	const seen = new Map<string, string>();
	return {
		claim(name, args) {
			const key = toolCallKey(name, args);
			if (seen.has(key)) return { key, duplicate: true };
			seen.set(key, '');
			return { key, duplicate: false };
		},
		remember(key, summary) {
			if (seen.has(key)) seen.set(key, summary);
		},
		summaryOf(key) {
			return seen.get(key) ?? '';
		},
	};
}

export interface DuplicateCallResult {
	ok: false;
	summary: string;
	content: string;
}

/** 重复调用的回灌结果：合法 JSON，告诉模型不要原样重发 */
export function duplicateCallResult(previousSummary: string): DuplicateCallResult {
	return {
		ok: false,
		summary: DUPLICATE_CALL_SUMMARY,
		content: JSON.stringify({
			error: 'duplicate_call',
			hint: DUPLICATE_CALL_HINT,
			previousSummary,
		}),
	};
}
