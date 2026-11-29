/**
 * 会话历史的过期清理 —— 纯逻辑（内部模块，不参与路由）。
 *
 * 为什么需要它：`context.store` 落在平台 Blob 上，**没有 TTL，按实际占用计费、
 * 周期切换也不清零**（见 reference/edgeone-makers/docs/billing-plan-comparison.md
 * 存储表下方的「释放空间需删除对应文件」）。前端会话列表只存在 localStorage，
 * 一旦访客清掉站点数据或换台设备，服务端那些会话就再也没人访问、也没人点得到
 * 「删除」，只能一直占着空间。所以由定时任务从服务端枚举、按空闲时间清掉。
 *
 * 拆成独立文件的两个理由：
 *   1. 云函数独立打包，不能跨目录 import，公共逻辑只能放 cloud-functions 根目录；
 *   2. 这里全是纯函数（外加一个收 store 入参的删除适配），`node --test` 能直接加载，
 *      不必模拟平台运行时。测试在 tests/chat-cleanup.test.ts。
 */

/** 默认保留天数：会话空闲超过这么久就清掉 */
export const RETENTION_DAYS = 15;
export const DAY_MS = 24 * 60 * 60 * 1000;
/** 上传限流计数键的滑动窗口（与 chat-image 保持一致） */
export const UPLOAD_RATE_WINDOW_MS = 60 * 60 * 1000;

/** 保留天数的兜底与钳制：环境变量配错了不该把库清空，也不该等于不清理 */
export function normalizeRetentionDays(raw, fallback = RETENTION_DAYS) {
	const n = Number(raw);
	if (!Number.isFinite(n) || n <= 0) return fallback;
	return Math.min(Math.max(Math.trunc(n), 1), 365);
}

/** 过期分界线（毫秒时间戳）：比它更早的会话算「空闲太久」 */
export function cutoffOf(now, retentionDays = RETENTION_DAYS) {
	return now - normalizeRetentionDays(retentionDays) * DAY_MS;
}

/**
 * 一条会话「最后一次活动」的时间。
 *
 * 优先 `lastMessageAt`，退化到 `createdAt`（空会话只有后者）。
 * 两个都不可用时返回 null —— 调用方据此跳过：时间不明就当它还有效，
 * **宁可留一条僵尸，也别误删别人正在聊的会话**。
 */
export function lastActiveAt(meta) {
	if (!meta || typeof meta !== "object") return null;
	for (const key of ["lastMessageAt", "createdAt"]) {
		const n = Number(meta[key]);
		if (Number.isFinite(n) && n > 0) return n;
	}
	return null;
}

/** 取会话 id，兼容 camelCase / snake_case 两种返回形态 */
export function conversationIdOf(meta) {
	if (!meta || typeof meta !== "object") return "";
	const id =
		typeof meta.conversationId === "string"
			? meta.conversationId
			: meta.conversation_id;
	return typeof id === "string" ? id.trim() : "";
}

/**
 * 从一页会话里挑出该删的。
 *
 * 前提：`items` 按 lastMessageAt **升序**（listConversations 的 order: 'asc'）。
 * 一旦遇到第一个「还没过期」的就能停，后面的只会更新，不用再翻。
 *
 * @returns {{ due: string[], hitFresh: boolean, unknown: number }}
 *   due       该删的会话 id（最多 limit 个）
 *   hitFresh  这页里碰到了未过期的会话，也就是已经追上了，可以结束翻页
 *   unknown   时间戳缺失/非法的条目数，只用于日志
 */
export function collectExpired(items, cutoff, limit) {
	const due = [];
	let hitFresh = false;
	let unknown = 0;
	const max = Number.isFinite(limit) && limit > 0 ? limit : 0;

	for (const item of Array.isArray(items) ? items : []) {
		const at = lastActiveAt(item);
		const id = conversationIdOf(item);
		if (at === null || !id) {
			unknown++;
			continue;
		}
		if (at >= cutoff) {
			hitFresh = true;
			break;
		}
		if (due.length >= max) break;
		due.push(id);
	}

	return { due, hitFresh, unknown };
}

/**
 * 删除会话（级联清消息、state、checkpoint），删掉返回 `{ dropped: true }`。
 *
 * 签名在两份文档里对不上：官方文档是单对象 `{ conversationId }`，本地 skill
 * 参考是位置参数 `deleteConversation(convId)`。先按单对象（和 clearMessages /
 * getMessages 的写法一致）调，抛错再退位置参数 —— 与 history 路由里那次
 * 兼容处理是同一套逻辑，现在收敛到这里。
 */
export async function deleteConversationCompat(store, conversationId) {
	if (!store || typeof store.deleteConversation !== "function") {
		return { dropped: false, error: "store.deleteConversation is unavailable" };
	}
	const del = store.deleteConversation.bind(store);
	let firstError;
	try {
		await del({ conversationId });
		return { dropped: true };
	} catch (e) {
		firstError = e;
	}
	try {
		await del(conversationId);
		return { dropped: true };
	} catch (e) {
		const err = e ?? firstError;
		return {
			dropped: false,
			error: err instanceof Error ? err.message : String(err),
		};
	}
}

/** 清空会话消息；运行时没有这个方法或调用失败都会抛错，由调用方决定怎么记 */
export async function clearMessagesCompat(store, conversationId) {
	if (!store || typeof store.clearMessages !== "function") {
		throw new Error("store.clearMessages is unavailable");
	}
	await store.clearMessages({ conversationId });
}

/**
 * 上传限流键是否已经没用了。
 *
 * `chat-upload/<sha1(ip)>` 只在滑动窗口内有用；窗口外的键占的空间极小，
 * 但一旦访客换了 IP 就再也不会被覆盖，属于只增不减的垃圾。
 * 空文档、时间戳坏掉的都当垃圾回收（限流是防刷，丢了只会更宽松，不会更严）。
 */
export function isStaleRateSlot(raw, now, windowMs = UPLOAD_RATE_WINDOW_MS) {
	const hits = Array.isArray(raw?.hits) ? raw.hits : [];
	if (!hits.length) return true;
	return hits.every((t) => {
		const n = Number(t);
		return !Number.isFinite(n) || now - n >= windowMs;
	});
}
