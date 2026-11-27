import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type ToolRoundState, planToolRound } from "../agents/_rounds.ts";

/**
 * 回归：#44 轮次预算用光时工具调用被静默丢弃，播放卡出不来。
 *
 * `maxIterations` 是「含收尾轮的总请求数」，默认 4 只够调 3 轮工具；电台点歌要 4 次调用，
 * 第 4 次落在收尾轮，原先一句 break 把它连卡片一起丢了。判定抽到 agents/_rounds.ts
 * （零 import），这里把 9 种组合全铺一遍。
 */
const base: ToolRoundState = {
	allowTools: true,
	pending: 0,
	graceUsed: false,
	said: true,
	emptyRetried: false,
};

describe("planToolRound", () => {
	it("允许工具 + 有调用 → 执行", () => {
		assert.equal(planToolRound({ ...base, pending: 2 }), "run");
	});

	it("允许工具 + 有调用 → 执行（说没说话都不影响）", () => {
		assert.equal(planToolRound({ ...base, pending: 1, said: false }), "run");
	});

	it("允许工具 + 没调用 + 说了 → 收工", () => {
		assert.equal(planToolRound(base), "finish");
	});

	it("允许工具 + 没调用 + 没说 + 没补问过 → 补问", () => {
		assert.equal(planToolRound({ ...base, said: false }), "retry");
	});

	it("允许工具 + 没调用 + 没说 + 已补问过 → 收工", () => {
		assert.equal(
			planToolRound({ ...base, said: false, emptyRetried: true }),
			"finish",
		);
	});

	it("收尾轮 + 有调用 + 没补执行过 → 补执行这一次", () => {
		assert.equal(
			planToolRound({ ...base, allowTools: false, pending: 1 }),
			"run",
		);
	});

	it("收尾轮 + 有调用 + 已补执行过 → 丢弃（suppress）", () => {
		assert.equal(
			planToolRound({
				...base,
				allowTools: false,
				pending: 3,
				graceUsed: true,
			}),
			"suppress",
		);
	});

	it("收尾轮 + 没调用 + 说了 → 收工", () => {
		assert.equal(planToolRound({ ...base, allowTools: false }), "finish");
	});

	it("收尾轮 + 没调用 + 没说 + 没补问过 → 补问", () => {
		assert.equal(
			planToolRound({ ...base, allowTools: false, said: false }),
			"retry",
		);
	});

	it("收尾轮 + 没调用 + 没说 + 已补问过 → 收工", () => {
		assert.equal(
			planToolRound({
				...base,
				allowTools: false,
				said: false,
				emptyRetried: true,
			}),
			"finish",
		);
	});

	it("空白文字不算「说了」（制表/换行也走补问）", () => {
		// said 由调用方按 trim 后长度算，这里固定「空」这一侧的行为
		assert.equal(planToolRound({ ...base, said: false }), "retry");
	});

	it("兜底只补一次：graceUsed / emptyRetried 各自独立，各用各的", () => {
		// 补问过 ≠ 补执行过：空转补问之后，收尾轮的调用仍可补执行一次
		assert.equal(
			planToolRound({
				...base,
				allowTools: false,
				pending: 1,
				emptyRetried: true,
			}),
			"run",
		);
		// 反过来：补执行过 ≠ 补问过，收尾轮仍可补问一次
		assert.equal(
			planToolRound({
				...base,
				allowTools: false,
				said: false,
				graceUsed: true,
			}),
			"retry",
		);
	});

	it("超上限的单轮调用只影响执行条数，判定仍是 run", () => {
		// MAX_TOOL_CALLS_PER_TURN 的截断在 _agent-loop 里，判定层不看条数
		assert.equal(planToolRound({ ...base, pending: 9 }), "run");
	});
});
