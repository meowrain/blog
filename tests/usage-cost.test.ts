import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	EMPTY_USAGE,
	addUsage,
	estimateCost,
	formatCost,
	formatTokens,
	hasUsage,
	usageFromEvent,
} from "../src/utils/usage-cost.ts";

/**
 * 覆盖 `/chat/` 的用量展示逻辑。
 *
 * 语义基准是 agents/_agent-loop.ts：`usage.input += chunk.usage.prompt_tokens` 配合
 * `stream_options.include_usage`，一次问答里的每轮模型调用都会把当时整个上下文再算一遍，
 * 所以这里刻意**不**做任何「去重 / 折回单轮」的修正 —— 前端显示的必须和服务端日志
 * `loop done rounds=%d toolCalls=%d in=%d out=%d` 里那两个数一致。
 */

describe("usageFromEvent", () => {
	it("取 input / output，total 自己加起来", () => {
		assert.deepEqual(
			usageFromEvent({ type: "usage", input_tokens: 3060, output_tokens: 170 }),
			{ input: 3060, output: 170, total: 3230 },
		);
	});

	it("上游的 total_tokens 不采信，按 input + output 重算", () => {
		// 实测上游偶尔给出含缓存口径的 total，跟两项对不上
		assert.deepEqual(
			usageFromEvent({
				type: "usage",
				input_tokens: 1200,
				output_tokens: 30,
				total_tokens: 999,
			}),
			{ input: 1200, output: 30, total: 1230 },
		);
	});

	it("全 0 视为没有：上游没开 include_usage 时不显示「0 tokens」", () => {
		assert.equal(
			usageFromEvent({
				type: "usage",
				input_tokens: 0,
				output_tokens: 0,
				total_tokens: 0,
			}),
			null,
		);
	});

	it("负数 / NaN / null 一律洗成 0", () => {
		assert.deepEqual(
			usageFromEvent({ type: "usage", input_tokens: -5, output_tokens: 10 }),
			{ input: 0, output: 10, total: 10 },
		);
		assert.deepEqual(
			usageFromEvent({
				type: "usage",
				input_tokens: Number.NaN,
				output_tokens: Number.POSITIVE_INFINITY,
			}),
			null,
		);
		assert.deepEqual(
			usageFromEvent({ type: "usage", input_tokens: null, output_tokens: 7 }),
			{ input: 0, output: 7, total: 7 },
		);
	});

	it("小数向下取整", () => {
		assert.deepEqual(
			usageFromEvent({ type: "usage", input_tokens: 10.9, output_tokens: 0.4 }),
			{ input: 10, output: 0, total: 10 },
		);
	});

	it("超大值夹到安全整数，不变成 Infinity", () => {
		const huge = usageFromEvent({
			type: "usage",
			input_tokens: Number.MAX_SAFE_INTEGER * 4,
			output_tokens: Number.MAX_SAFE_INTEGER * 4,
		});
		assert.equal(huge?.input, Number.MAX_SAFE_INTEGER);
		assert.equal(huge?.output, Number.MAX_SAFE_INTEGER);
	});

	it("不是 usage 事件就返回 null", () => {
		assert.equal(usageFromEvent({ type: "ai_response", content: "hi" }), null);
		assert.equal(usageFromEvent(null), null);
		assert.equal(usageFromEvent(undefined), null);
		assert.equal(usageFromEvent("usage"), null);
		assert.equal(usageFromEvent(42), null);
	});
});

describe("addUsage", () => {
	it("两次累加", () => {
		assert.deepEqual(
			addUsage(
				{ input: 100, output: 10, total: 110 },
				{ input: 250, output: 40, total: 290 },
			),
			{ input: 350, output: 50, total: 400 },
		);
	});

	it("从空值开始累加就是原样", () => {
		assert.deepEqual(
			addUsage(EMPTY_USAGE, { input: 7, output: 3, total: 10 }),
			{ input: 7, output: 3, total: 10 },
		);
	});

	it("累加超上限时夹住，不会溢出成 Infinity", () => {
		const near = {
			input: Number.MAX_SAFE_INTEGER,
			output: Number.MAX_SAFE_INTEGER,
			total: Number.MAX_SAFE_INTEGER,
		};
		const sum = addUsage(near, near);
		assert.equal(sum.input, Number.MAX_SAFE_INTEGER);
		assert.equal(sum.output, Number.MAX_SAFE_INTEGER);
		assert.equal(sum.total, Number.MAX_SAFE_INTEGER);
	});

	it("脏数据当 0（负数不会把累计拉回去）", () => {
		assert.deepEqual(
			addUsage(
				{ input: 100, output: 20, total: 120 },
				{ input: -50, output: Number.NaN, total: -50 },
			),
			{ input: 100, output: 20, total: 120 },
		);
	});
});

describe("hasUsage", () => {
	it("全 0 算没有", () => {
		assert.equal(hasUsage(EMPTY_USAGE), false);
		assert.equal(hasUsage(null), false);
		assert.equal(hasUsage(undefined), false);
	});

	it("只有一边有也算有", () => {
		assert.equal(hasUsage({ input: 0, output: 12, total: 12 }), true);
		assert.equal(hasUsage({ input: 12, output: 0, total: 12 }), true);
	});
});

describe("formatTokens", () => {
	it("千以下原样", () => {
		assert.equal(formatTokens(0), "0");
		assert.equal(formatTokens(999), "999");
	});

	it("过千加千位分隔符，不做四舍五入（要能跟日志逐位对账）", () => {
		assert.equal(formatTokens(1000), "1,000");
		assert.equal(formatTokens(3020), "3,020");
		assert.equal(formatTokens(1234567), "1,234,567");
	});

	it("负数 / 脏数据当 0", () => {
		assert.equal(formatTokens(-1), "0");
		assert.equal(formatTokens(Number.NaN), "0");
	});
});

describe("estimateCost", () => {
	const pricing = { inputPerMillion: 0.14, outputPerMillion: 0.28 };

	it("按每百万 token 的单价折算", () => {
		const cost = estimateCost(
			{ input: 1_000_000, output: 1_000_000, total: 2_000_000 },
			pricing,
		);
		assert.ok(cost);
		assert.equal(cost.currency, "USD");
		assert.ok(Math.abs(cost.amount - 0.42) < 1e-9);
	});

	it("没配价格就返回 null（只显示 token）", () => {
		assert.equal(
			estimateCost({ input: 100, output: 10, total: 110 }, undefined),
			null,
		);
		assert.equal(
			estimateCost({ input: 100, output: 10, total: 110 }, null),
			null,
		);
		assert.equal(
			estimateCost({ input: 100, output: 10, total: 110 }, {}),
			null,
		);
	});

	it("只填了一档价格也算「没配」——半个价钱的成本是错的", () => {
		assert.equal(
			estimateCost(
				{ input: 100, output: 10, total: 110 },
				{ inputPerMillion: 1 },
			),
			null,
		);
		assert.equal(
			estimateCost(
				{ input: 100, output: 10, total: 110 },
				{ outputPerMillion: 1 },
			),
			null,
		);
	});

	it("用量全 0 不算钱", () => {
		assert.equal(estimateCost(EMPTY_USAGE, pricing), null);
		assert.equal(
			estimateCost(
				{ input: 0, output: 0, total: 0 },
				{ inputPerMillion: 0, outputPerMillion: 0 },
			),
			null,
		);
	});

	it("价格写 0 = 免费，返回 null 而不是 $0.00", () => {
		assert.equal(
			estimateCost(
				{ input: 500, output: 500, total: 1000 },
				{ inputPerMillion: 0, outputPerMillion: 0 },
			),
			null,
		);
	});

	it("负价 / NaN 价格当作没配", () => {
		assert.equal(
			estimateCost(
				{ input: 100, output: 10, total: 110 },
				{ inputPerMillion: -1, outputPerMillion: 1 },
			),
			null,
		);
		assert.equal(
			estimateCost(
				{ input: 100, output: 10, total: 110 },
				{ inputPerMillion: Number.NaN, outputPerMillion: 1 },
			),
			null,
		);
	});

	it("超大用量也能算出有限的成本", () => {
		const cost = estimateCost(
			{
				input: Number.MAX_SAFE_INTEGER,
				output: Number.MAX_SAFE_INTEGER,
				total: Number.MAX_SAFE_INTEGER,
			},
			pricing,
		);
		assert.ok(cost);
		assert.ok(Number.isFinite(cost.amount));
		assert.ok(cost.amount > 0);
	});

	it("货币代码默认 USD，可覆盖", () => {
		assert.equal(
			estimateCost({ input: 1e6, output: 0, total: 1e6 }, { ...pricing })
				?.currency,
			"USD",
		);
		assert.equal(
			estimateCost(
				{ input: 1e6, output: 0, total: 1e6 },
				{ ...pricing, currency: "cny" },
			)?.currency,
			"CNY",
		);
	});
});

describe("formatCost", () => {
	const usd = (amount: number) => ({ amount, currency: "USD" });

	it("按量级选位数，不会全显示成 0.00", () => {
		assert.equal(formatCost(usd(1.2345)), "$1.23");
		assert.equal(formatCost(usd(0.0123)), "$0.012");
		assert.equal(formatCost(usd(0.00042)), "$0.0004");
	});

	it("小到看不出就写「小于」", () => {
		assert.equal(formatCost(usd(0.00001)), "<$0.0001");
	});

	it("认得的货币换符号，认不得的原样跟在后面", () => {
		assert.equal(formatCost({ amount: 1.5, currency: "CNY" }), "¥1.5");
		assert.equal(formatCost({ amount: 1.5, currency: "EUR" }), "€1.5");
		assert.equal(formatCost({ amount: 1.5, currency: "XTS" }), "1.5 XTS");
	});

	it("空 / 0 / 脏数据返回空串，界面上不留孤零零的「≈」", () => {
		assert.equal(formatCost(null), "");
		assert.equal(formatCost(undefined), "");
		assert.equal(formatCost(usd(0)), "");
		assert.equal(formatCost(usd(Number.NaN)), "");
	});
});
