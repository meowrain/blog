/**
 * 一轮工具调用的去留判定 —— 纯逻辑，零 import。
 *
 * 为什么要单独拆一个文件：`agents/` 下的模块互相用无扩展名 import（`./_shared`），
 * Node 的 ESM 解析器不认，整个 agents 目录在 `node --test` 里根本加载不了。
 * 这段判定要能被单测铺满全组合，就不能留在 `_agent-loop.ts` 里（同 `_collector.ts`）。
 *
 * 判定的是什么：模型这一轮回来了，**接下来该执行工具、该收工、该丢弃调用、还是该补问一次**。
 *
 * 背景（线上事故）：`maxIterations` 的语义是「含收尾轮的总请求数」，默认 4 只够调 3 轮工具。
 * 电台点歌要 4 次调用（web_search → radio_tracks → radio_ambience → radio_play），
 * 第 4 次正好落在收尾轮，原先一句 `if (!allowTools || !pending.length) break` 把它连同
 * 卡片一起丢了：没有 tool_result、没有提示、没有日志，访客只看到「这次没有回答」。
 * 现在收尾轮的调用改成**补执行一次**，补过了还想要工具才算真的超限（suppress）。
 */

/** 一轮模型应答的现状（都由 `_agent-loop.ts` 里数得出来的量） */
export interface ToolRoundState {
	/** 本轮请求有没有把工具带给模型（收尾轮、兜底轮不给） */
	allowTools: boolean;
	/** 本轮模型发起、尚未执行的调用数 */
	pending: number;
	/** 收尾轮的「补执行」机会是否已经用掉 —— 全局只有一次 */
	graceUsed: boolean;
	/** 本轮模型说没说话（去掉空白后非空） */
	said: boolean;
	/** 空转补问是否已经用掉 —— 全局只有一次 */
	emptyRetried: boolean;
}

/**
 * - `run`：执行本轮调用（只有这一步会发 tool_call / tool_result）
 * - `finish`：正常收工，这句话就是最终回答
 * - `suppress`：兜底已用尽，调用丢弃，但**必须**补一条 notice 并如实声明调用（见 _agent-loop）
 * - `retry`：空转（既没说也没调），补问一次，补问时要重新给工具
 */
export type ToolRoundAction = 'run' | 'finish' | 'suppress' | 'retry';

/**
 * 判定表（`-` 表示该字段不影响结果）：
 *
 * | allowTools | pending>0 | graceUsed | said | emptyRetried | 结果 |
 * |---|---|---|---|---|---|
 * | 是 | 是 | -  | -  | -  | run      |
 * | 是 | 否 | -  | 是 | -  | finish   |
 * | 是 | 否 | -  | 否 | 否 | retry    |
 * | 是 | 否 | -  | 否 | 是 | finish   |
 * | 否 | 是 | 否 | -  | -  | run（补执行这一次）|
 * | 否 | 是 | 是 | -  | -  | suppress |
 * | 否 | 否 | -  | 是 | -  | finish   |
 * | 否 | 否 | -  | 否 | 否 | retry（补问，且重新给工具）|
 * | 否 | 否 | -  | 否 | 是 | finish   |
 *
 * 两条为什么这么定：
 * - **有调用就优先执行**。文字可以晚一轮再说，卡片丢了就是丢了；收尾轮也照此办理，
 *   只是机会只有一次（graceUsed）。
 * - **空转优先补问**。模型「搜到歌就停住」不是它答完了，而是该做的事没做完 ——
 *   补问时把工具重新递回去，它才有机会出卡；真什么都憋不出来才收工。
 */
export function planToolRound(state: ToolRoundState): ToolRoundAction {
	if (state.pending > 0) {
		if (state.allowTools) return 'run';
		return state.graceUsed ? 'suppress' : 'run';
	}
	if (state.said) return 'finish';
	return state.emptyRetried ? 'finish' : 'retry';
}

/**
 * 剩余可调用工具的轮次（含本轮）。
 *
 * - 本轮不给工具：0
 * - 正常给工具的轮次：`maxIterations - 1 - round`（最后一格永远是收尾轮，不给工具），最少 1
 *   （空转补问把工具强行递回来的轮次可能落在收尾轮位置，那一次仍算 1 轮）
 */
export function remainingToolRounds(round: number, maxIterations: number, allowTools: boolean): number {
	if (!allowTools) return 0;
	return Math.max(1, maxIterations - 1 - round);
}

/**
 * 每轮追加在 system 末尾的轮次提示（round 从 0 开始，文案里写「第 N 轮」是 1 起）。
 *
 * 让模型知道自己处在第几轮、还剩几轮能调工具，避免「还有调用没做完就开始写答案」
 * 或者「最后一轮还在发工具调用」。收尾轮明确说明本轮及下一轮都不再提供工具。
 */
export function buildRoundHint(round: number, maxIterations: number, allowTools: boolean): string {
	const remaining = remainingToolRounds(round, maxIterations, allowTools);
	let hint = `\n\n[工具轮次：第 ${round + 1} 轮，剩余可调用工具的轮次：${remaining}]`;
	if (!allowTools) {
		hint += '\n本轮不提供工具，下一轮也不会再提供工具，请直接基于已有信息给出最终回答。';
	} else if (remaining === 1) {
		hint += '\n下一轮将不再提供工具，请尽量在本轮完成所有需要的调用。';
	}
	return hint;
}
