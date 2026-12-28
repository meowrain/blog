/**
 * /assistant 历史的纯逻辑：前端 toolTrace 清洗、token 成本估算、按「user + assistant 一轮」原子裁剪。
 *
 * 本文件刻意不 import 任何东西（原因见 _model.ts 顶部：线上 agent 运行时裁剪外部依赖，
 * 且 agents/ 内部的无扩展名 import 在 node --test 里解析不了）。token 估算函数由调用方传入，
 * 单测可以直接 import 本文件。
 */

/** 一条历史工具轨迹（前端 mirror 的 assistant.toolTrace 元素，清洗后的形状） */
export interface HistoryToolTrace {
	name: string;
	args?: string;
	summary?: string;
	ok?: boolean;
	content?: string;
}

/** 防御上限：每轮最多保留多少条工具轨迹（超过时丢最旧的） */
export const MAX_TRACE_ENTRIES = 8;
/** name 字段长度上限（防止奇怪的长名字占满预算） */
export const TRACE_NAME_MAX = 80;
/** args 字段字符上限 */
export const TRACE_ARGS_MAX = 600;
/** summary 字段字符上限 */
export const TRACE_SUMMARY_MAX = 300;
/** content 字段字符上限 */
export const TRACE_CONTENT_MAX = 1_500;
/** 整轮 toolTrace 的字符总预算（超过时从最旧的开始丢） */
export const TRACE_TOTAL_MAX = 6_000;
/** 每条历史消息的基础 token 开销（role / 消息边界），与改造前循环里的 +8 对齐 */
export const TURN_OVERHEAD_TOKENS = 8;

/** 截断时附带的标记，也计入字段上限，保证返回长度不超过 max */
const TRUNCATION_MARK = '…（已截断）';

function clipText(text: string, max: number): string {
	if (text.length <= max) return text;
	const keep = Math.max(0, max - TRUNCATION_MARK.length);
	return text.slice(0, keep) + TRUNCATION_MARK;
}

/**
 * 把单个字段规整成受长度限制的字符串。
 *
 * 字符串原样保留；数字 / 布尔转成字符串；null、对象、数组等一律忽略（返回 undefined），
 * 不让畸形入参把整段 trace 变成 "[object Object]"。
 */
function textField(value: unknown, max: number): string | undefined {
	let text: string;
	if (typeof value === 'string') text = value;
	else if (typeof value === 'number' || typeof value === 'boolean')
		text = String(value);
	else return undefined;
	if (!text) return undefined;
	return clipText(text, max);
}

/** 单条轨迹的字符数（用于整轮总预算） */
export function traceChars(trace: HistoryToolTrace): number {
	return (
		trace.name.length +
		(trace.args?.length ?? 0) +
		(trace.summary?.length ?? 0) +
		(trace.content?.length ?? 0)
	);
}

/**
 * 清洗前端回灌的 toolTrace 字段。
 *
 * - 不是数组直接当没有（返回 []）；
 * - 每项必须是对象，name 必须是非空字符串（trim 后），否则丢弃该项；
 * - args / summary / content 转成字符串并按各自上限截断，非字符串基本类型做 String() 转换，
 *   对象 / 数组忽略该字段；
 * - ok 只接受布尔值；
 * - 超过 MAX_TRACE_ENTRIES 条时保留最新的（尾部）那几条；
 * - 整轮字符数超过 TRACE_TOTAL_MAX 时从最旧的开始丢，直到不超预算。
 *
 * 任何不合法输入都只会让结果变少，不影响正常对话。
 */
export function sanitizeToolTrace(raw: unknown): HistoryToolTrace[] {
	if (!Array.isArray(raw)) return [];
	const entries: HistoryToolTrace[] = [];
	for (const item of raw) {
		if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
		const record = item as Record<string, unknown>;
		if (typeof record.name !== 'string') continue;
		const name = record.name.trim();
		if (!name) continue;
		const trace: HistoryToolTrace = { name: clipText(name, TRACE_NAME_MAX) };
		const args = textField(record.args, TRACE_ARGS_MAX);
		if (args !== undefined) trace.args = args;
		const summary = textField(record.summary, TRACE_SUMMARY_MAX);
		if (summary !== undefined) trace.summary = summary;
		if (typeof record.ok === 'boolean') trace.ok = record.ok;
		const content = textField(record.content, TRACE_CONTENT_MAX);
		if (content !== undefined) trace.content = content;
		entries.push(trace);
	}
	// 只留最近 MAX_TRACE_ENTRIES 条（越新的工具结果对下一轮越有用）
	let kept =
		entries.length > MAX_TRACE_ENTRIES
			? entries.slice(entries.length - MAX_TRACE_ENTRIES)
			: entries;
	// 整轮字符预算：从最旧的开始丢，保留最新
	let total = kept.reduce((sum, trace) => sum + traceChars(trace), 0);
	let drop = 0;
	while (total > TRACE_TOTAL_MAX && drop < kept.length) {
		total -= traceChars(kept[drop]);
		drop += 1;
	}
	if (drop > 0) kept = kept.slice(drop);
	return kept;
}

/**
 * 一条历史消息的 token 成本：正文 + 固定开销 + toolTrace 的序列化估算。
 * toolTrace 之后会被 _agent-loop 展开成 assistant(tool_calls) + 多条 tool 消息，
 * 按 JSON 长度粗估即可（只用于预算判断）。
 */
export function estimateHistoryTurnTokens(
	content: string,
	toolTrace: readonly HistoryToolTrace[] | undefined,
	estimate: (text: string) => number,
): number {
	let tokens = estimate(content) + TURN_OVERHEAD_TOKENS;
	if (toolTrace?.length) tokens += estimate(JSON.stringify(toolTrace));
	return tokens;
}

export interface RoundLike {
	role: 'user' | 'assistant';
}

/**
 * 把消息数组按「一个 user + 紧跟它的 assistant」分成轮次。
 *
 * - 每遇到一条 user 就开新的一轮，随后的 assistant（通常一条）并入该轮；
 * - 开头没有 user 铺垫的 assistant 视为孤立消息，不进入任何一轮（裁剪时天然被丢掉）；
 * - 末尾只有 user 没有 assistant 时，这一轮就是单独的 user。
 */
export function groupHistoryRounds<T extends RoundLike>(
	turns: readonly T[],
): T[][] {
	const rounds: T[][] = [];
	let current: T[] | null = null;
	for (const turn of turns) {
		if (turn.role === 'user') {
			current = [turn];
			rounds.push(current);
		} else if (current) {
			current.push(turn);
		}
	}
	return rounds;
}

export interface HistoryBudgetOptions {
	/** 模型上下文总量（tokens） */
	contextTokens: number;
	/** 给回答 / 工具结果预留的历史之外预算（tokens） */
	maxHistoryTokens: number;
	/** 系统提示已占用的 tokens */
	systemTokens: number;
}

/**
 * 按预算从最新往回保留完整轮次，返回展开后的消息。
 *
 * - 以「轮」为原子：user 与其后的 assistant 要么都保留、要么都丢，不会留下半轮；
 * - 开头的孤立 assistant 不进入任何轮次，自然被丢弃；
 * - 至少保留最新一轮（即使它单独就超出预算，也与改造前「至少保留最新一条」语义一致）；
 * - 一旦某轮放不下就停在那里，不再尝试更早的轮次（保持时间连续）。
 */
export function selectHistoryWithinBudget<T extends RoundLike>(
	rounds: readonly (readonly T[])[],
	turnTokens: (turn: T) => number,
	opts: HistoryBudgetOptions,
): T[] {
	const limit = opts.contextTokens - opts.maxHistoryTokens;
	let used = opts.systemTokens;
	const kept: T[][] = [];
	for (let i = rounds.length - 1; i >= 0; i--) {
		const round = rounds[i];
		if (!round?.length) continue;
		let cost = 0;
		for (const turn of round) cost += turnTokens(turn);
		if (kept.length && used + cost > limit) break;
		used += cost;
		kept.unshift([...round]);
	}
	return kept.flat();
}

/** groupHistoryRounds + selectHistoryWithinBudget 的便捷组合 */
export function selectHistoryRounds<T extends RoundLike>(
	turns: readonly T[],
	turnTokens: (turn: T) => number,
	opts: HistoryBudgetOptions,
): T[] {
	return selectHistoryWithinBudget(groupHistoryRounds(turns), turnTokens, opts);
}

export interface TokenBudgetRange {
	min: number;
	max: number;
}

/**
 * 解析可被环境变量覆盖的 token 预算。
 *
 * - 支持数字或数字字符串（如 LLM_CONTEXT_TOKENS=128000）；
 * - 空值、非数字、Infinity、NaN 一律回落 fallback；
 * - 合法数字向下取整并 clamp 到 [min, max]，避免手滑配出 0 或天文数字把上下文打爆。
 */
export function resolveTokenBudget(
	raw: unknown,
	fallback: number,
	range: TokenBudgetRange,
): number {
	let value = Number.NaN;
	if (typeof raw === 'number') value = raw;
	else if (typeof raw === 'string' && raw.trim()) value = Number(raw.trim());
	if (!Number.isFinite(value)) return fallback;
	return Math.min(range.max, Math.max(range.min, Math.trunc(value)));
}
