/**
 * `/history` 的 truncate 决定「删到哪一条」（内部模块，不参与路由）。
 *
 * 放在 cloud-functions 根目录的原因和 `_stats-dimensions.js` 一样：云函数独立打包，
 * 不能跨目录 import。handler 只负责「发请求 → 删 → 再发请求」，判断逻辑在这里，
 * 这样它可以被单测直接跑（tests/history-truncate.test.ts），不用起模拟的 store。
 *
 * ## 语义
 *
 * 删掉**最后一轮**：从最新的消息往回删，删到（并含）最后那条 user 为止。
 * 为什么连那条 user 也删：`/assistant` 每答一轮都会 appendMessage 一条新的 user，
 * 重答 / 编辑重发都要用新推的那条顶上去。只删回答的话服务端会多出一条重复的 user。
 *
 * ## 为什么要带 `expect`
 *
 * 结构本身不足以判断「该删的是不是我以为的那一轮」。反例：上一轮在 HTTP 层就失败了
 * （网关 502、断流），`/assistant` 那条 user 根本没落库；但前端的气泡里有它。
 * 这时按结构删，会从尾巴上摸到**上上一轮**的 user，把一段好好的对话删掉。
 *
 * 所以调用方把「它认为服务端最后一条 user 的正文」传进来，对不上就一条都不删。
 * 正文比较做了归一：纯图那轮前端传空串、服务端存的是 `（图片）` 占位，要当成同一个。
 */

/** 一次取多少条。和读历史的上限一致（见 history/index.ts 的 limit 夹紧） */
export const TRUNCATE_PAGE = 100;

/**
 * 最多翻几页（= 最多回溯多少条）。
 *
 * 2000 条足够覆盖任何正常对话；到这个量级会话本身该清空了。撞上上限返回 `done:false`，
 * 让调用方如实报错，而不是假装删干净。
 */
export const TRUNCATE_MAX_PAGES = 20;

/** 纯图那轮的正文占位，与 agents/assistant/index.ts、utils/chat-core.ts 的同名常量一致 */
const IMAGE_PLACEHOLDER = "（图片）";

/** 比较用的正文归一：去空白；空串与图片占位视为同一件事 */
export function normalizeTurnText(text) {
	const flat = typeof text === "string" ? text.trim() : "";
	return flat === IMAGE_PLACEHOLDER ? "" : flat;
}

/** store 返回的一条消息里，能用来定位它的字段（不同版本不一样，两种都认） */
function idOf(msg) {
	const raw = msg?.id ?? msg?.messageId;
	if (typeof raw !== "string") return "";
	return raw.trim();
}

/**
 * 从一页（desc 排序，最新在前）里挑出这一轮该删的、并判断是否已经到边界。
 *
 * @param {unknown[]} batch desc 顺序的一页消息
 * @param {string} expect 调用方认为的「服务端最后一条 user」正文；空串表示已知它是纯图轮
 * @returns {{ ids: string[], done: boolean, broken: boolean, skipped: boolean }}
 *   - `ids`：这一页里要接着删的消息 id（顺序即删除顺序，从新到旧）
 *   - `done`：删完这批就够了吗（撞到 user 轮就是最后一轮删完了）
 *   - `broken`：这批里有消息拿不到 id，删不下去
 *   - `skipped`：尾巴上那条 user 不是调用方以为的那一轮，整轮跳过
 */
export function pickTruncateTargets(batch, expect) {
	const ids = [];
	if (!Array.isArray(batch) || !batch.length) {
		// 会话空了：该删的都删完了，这是正常的收尾，不是错误
		return { ids, done: true, broken: false, skipped: false };
	}

	const wanted = normalizeTurnText(expect);

	// 第一遍只「看」不删：先找出尾巴上第一条 user，核对它是不是调用方说的那一轮。
	// 万一核对不上，必须一条都还没删过 —— 所以收集 id 只在这一步之后做。
	let userAt = -1;
	for (let i = 0; i < batch.length; i++) {
		if (batch[i]?.role === "user") {
			userAt = i;
			break;
		}
	}

	if (userAt < 0) {
		// 这一页全是回答，那条 user 在更早的位置：先删掉这些回答，等下一批
		for (const msg of batch) {
			const id = idOf(msg);
			if (!id) return { ids, done: false, broken: true, skipped: false };
			ids.push(id);
		}
		return { ids, done: false, broken: false, skipped: false };
	}

	if (normalizeTurnText(batch[userAt]?.content) !== wanted) {
		// 服务端尾巴上那一轮不是我以为的那轮（上一轮在落库前就失败了）：整轮跳过
		return { ids, done: false, broken: false, skipped: true };
	}

	// 核对通过：删掉它之后的回答，再删它自己
	for (let i = 0; i <= userAt; i++) {
		const id = idOf(batch[i]);
		if (!id) return { ids, done: false, broken: true, skipped: false };
		ids.push(id);
	}
	return { ids, done: true, broken: false, skipped: false };
}

/**
 * 一整轮截断的决策框架：调用方提供「取一页」和「删一条」，这里负责翻页与收尾。
 *
 * 抽成这样是为了让「翻页 / 撞上限 / 半路删不动 / 对不上就跳过」这些分支都能被单测钉住，
 * 而这些恰恰是最容易写成死循环或者静默少删的部分。
 *
 * @param {{
 *   fetchPage: () => Promise<unknown[]>,
 *   deleteOne: (id: string) => Promise<void>,
 *   expect: string,
 *   maxPages?: number,
 * }} io
 * @returns {Promise<{ ok: boolean, deleted: number, skipped?: boolean, error?: string }>}
 */
export async function runTruncate({
	fetchPage,
	deleteOne,
	expect,
	maxPages = TRUNCATE_MAX_PAGES,
}) {
	let deleted = 0;
	const pages = Math.max(1, Math.floor(maxPages));

	for (let page = 0; page < pages; page++) {
		const batch = await fetchPage();
		const { ids, done, broken, skipped } = pickTruncateTargets(batch, expect);

		for (const id of ids) {
			await deleteOne(id);
			deleted++;
		}

		// 对不上：服务端根本没有那一轮（上一轮在落库前就失败了）。不删，如实说跳过了
		if (skipped) return { ok: true, deleted: 0, skipped: true };
		if (broken) return { ok: false, deleted, error: "message without id" };
		if (done) return { ok: true, deleted };
	}

	// 翻到上限还没摸到 user：如实说没截完，别让前端以为清干净了
	return { ok: false, deleted, error: "truncate hit page cap" };
}
