/**
 * /chat/ 的 token 用量与成本估算 —— 纯函数，不碰 DOM、不碰 svelte，方便 node --test 直接跑。
 *
 * 数字从哪来：agents/_agent-loop.ts 的 tool loop 每跑完一轮问答，末尾发一个 `usage` 事件。
 * 它的含义**不是**「最后那句回答有多贵」：`_agent-loop.ts:324` 是 `usage.input += prompt_tokens`，
 * 配合 `stream_options.include_usage`，每次模型调用都会把当时整个上下文的 prompt 再计一遍。
 * 一次工具调用就是两次模型调用，于是「问一句 + 搜一次」的 input 大约是单轮的两倍多。
 * 所以文案一律写「累计（含工具调用）」，别写成「这条回答的用量」。
 *
 * 这里只做三件事：把事件里的脏数据洗干净、累加、按配置的单价折算。价格来自
 * src/config.ts（`siteConfig.chat.usage.pricing`），不在代码里硬编码 —— 模型可以被
 * `LLM_MODEL` 覆盖（agents/_model.ts:15），写死的价签迟早是错的。
 */

/** 一份用量：input / output 是 token 数，total 是两者之和（上游的 total_tokens 不采信，见 usageFromEvent） */
export interface UsageTotals {
	input: number;
	output: number;
	total: number;
}

/** 全 0 的用量：没数据时的初值，界面据此决定显示不显示 */
export const EMPTY_USAGE: UsageTotals = Object.freeze({
	input: 0,
	output: 0,
	total: 0,
});

/** 成本单价：每百万 token 多少钱。两档都填了才算得出成本 */
export interface UsagePricing {
	inputPerMillion?: number;
	outputPerMillion?: number;
	/** 货币代码，默认 USD；认得的会换成符号（$ / ¥ / €），其余原样跟在数字后面 */
	currency?: string;
}

export interface UsageCost {
	amount: number;
	currency: string;
}

const MAX_SAFE = Number.MAX_SAFE_INTEGER;

/**
 * 洗一个 token 数：只接受「有限的非负数」，小数向下取整，超大的夹到安全整数。
 *
 * 上游返回 null / 负数 / NaN / Infinity 时一律当 0 —— 脏数据不该让界面上蹦出 NaN 或 -1。
 */
function count(value: unknown): number {
	const n = typeof value === "number" ? value : Number(value);
	if (!Number.isFinite(n) || n <= 0) return 0;
	return Math.min(Math.floor(n), MAX_SAFE);
}

/**
 * 从 `usage` 事件里取出这一轮的用量；不是用量事件 / 全 0 都返回 null。
 *
 * 全 0 直接当没有：上游没开 `include_usage` 时事件里就是三个 0，
 * 那种时候宁可不显示，也不要写一句「0 tokens」。
 *
 * total 用 input + output 重算，不采信事件的 `total_tokens`：上游偶尔给出
 * 含缓存命中口径的 total，跟 input/output 对不上，界面两个数自洽更重要。
 */
export function usageFromEvent(event: unknown): UsageTotals | null {
	if (!event || typeof event !== "object") return null;
	const e = event as Record<string, unknown>;
	if (e.type !== undefined && e.type !== "usage") return null;
	const input = count(e.input_tokens);
	const output = count(e.output_tokens);
	if (!input && !output) return null;
	return { input, output, total: input + output };
}

/** 累加两次用量（会话级常驻条就是一路 addUsage 上去的），溢出处夹到安全整数 */
export function addUsage(a: UsageTotals, b: UsageTotals): UsageTotals {
	const input = Math.min(count(a.input) + count(b.input), MAX_SAFE);
	const output = Math.min(count(a.output) + count(b.output), MAX_SAFE);
	return { input, output, total: Math.min(input + output, MAX_SAFE) };
}

/** 有没有可显示的量：全 0 视为没有 */
export function hasUsage(usage: UsageTotals | null | undefined): boolean {
	if (!usage) return false;
	return usage.input > 0 || usage.output > 0;
}

/**
 * token 数的显示：加千位分隔符，`3020` → `3,020`。
 *
 * 刻意**不**缩写成 `3k`：这几个数要能跟服务端日志 `loop done … in=%d out=%d`
 * 逐位对上，四舍五入过的数字对不了账。一行小字放得下，就不为紧凑牺牲精度。
 */
export function formatTokens(value: number): string {
	const n = count(value);
	return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** 单价：未填 / 非有限 / 负数都算「没配」，返回 null（0 是合法的「免费」） */
function price(value: unknown): number | null {
	if (value === undefined || value === null) return null;
	const n = typeof value === "number" ? value : Number(value);
	if (!Number.isFinite(n) || n < 0) return null;
	return n;
}

const CURRENCY_SYMBOLS: Record<string, string> = {
	USD: "$",
	CNY: "¥",
	RMB: "¥",
	EUR: "€",
	JPY: "¥",
};

/**
 * 按配置的单价估算成本；没配价格就返回 null（调用方只显示 token）。
 *
 * 单价按「每百万 token」算，跟各家价目表的口径一致，省得来回换算 0.0000x。
 * 用量全 0、两个价都没配、或算出来是 0（免费额度）时同样返回 null。
 */
export function estimateCost(
	usage: UsageTotals | null | undefined,
	pricing?: UsagePricing | null,
): UsageCost | null {
	if (!pricing || !hasUsage(usage)) return null;
	const inputPrice = price(pricing.inputPerMillion);
	const outputPrice = price(pricing.outputPerMillion);
	if (inputPrice === null || outputPrice === null) return null;
	const u = usage as UsageTotals;
	const amount =
		(count(u.input) / 1e6) * inputPrice + (count(u.output) / 1e6) * outputPrice;
	if (!Number.isFinite(amount) || amount <= 0) return null;
	const currency = (pricing.currency ?? "USD").trim().toUpperCase() || "USD";
	return { amount, currency };
}

/**
 * 成本的小字：`$0.001`、`$1.23`，小于万分之一美元时写 `< $0.0001`。
 *
 * 一次带工具调用的问答通常也就几厘钱，位数按量级自适应 —— 固定两位小数会把它们
 * 全显示成 `$0.00`，看起来像没在花钱。
 */
export function formatCost(cost: UsageCost | null | undefined): string {
	if (!cost || !Number.isFinite(cost.amount) || cost.amount <= 0) return "";
	const currency = (cost.currency ?? "USD").trim().toUpperCase() || "USD";
	const symbol = CURRENCY_SYMBOLS[currency];
	const wrap = (text: string): string =>
		symbol ? `${symbol}${text}` : `${text} ${currency}`;
	if (cost.amount < 0.0001) return `<${wrap("0.0001")}`;
	const digits = cost.amount >= 1 ? 2 : cost.amount >= 0.01 ? 3 : 4;
	const fixed = cost.amount.toFixed(digits);
	// 去掉小数尾巴：`1.50` → `1.5`，`1.00` → `1`
	return wrap(fixed.includes(".") ? fixed.replace(/\.?0+$/, "") : fixed);
}
