/**
 * 会话历史的过期清理 —— EdgeOne Makers Cloud Function（Node.js 运行时）
 *
 * 由 edgeone.json 的 schedules 每天凌晨触发一次：
 *
 *   POST /api/cron/cleanup     清掉空闲超过 N 天的会话（默认 15，见 CHAT_RETENTION_DAYS）
 *
 * 为什么要有这个任务：`context.agent.store` 落在平台 Blob 上，**没有 TTL**，
 * 按实际占用统计、周期切换也不清零（release 空间只能靠删除）。而前端会话列表
 * 只存在 localStorage —— 访客清了站点数据、换台设备，服务端那些会话就再没人
 * 访问、也没人点得到「删除」，成了永久占位的孤儿。这里从服务端枚举，按空闲
 * 时间清掉，这恰好用上了 `listConversations` 的「账号级、无 userId 维度」。
 *
 * 安全边界：
 *   - 只删 lastMessageAt / createdAt 早于保留期的会话，正在聊的永远碰不到；
 *   - 时间戳缺失或非法的条目一律跳过（宁可留一条僵尸，不误删）；
 *   - 单次运行有页数与时间预算，超了就停，剩下的下一次接着清（从最旧的开始，
 *     已删掉的不会再出现，所以不需要游标持久化）。
 *
 * 纯逻辑在 cloud-functions/_chat-cleanup.js，测试在 tests/chat-cleanup.test.ts。
 */

import { getStore } from "@edgeone/pages-blob";
import {
	clearMessagesCompat,
	collectExpired,
	cutoffOf,
	deleteConversationCompat,
	isStaleRateSlot,
	normalizeRetentionDays,
} from "../../_chat-cleanup.js";

/** 带限流计数键的命名空间，和 /api/stats、/api/chat-image 共用一个 */
const STATS_STORE = "blog-stats";
const RATE_PREFIX = "chat-upload/";
const LAST_RUN_KEY = "cleanup/last-run.json";
/** 两次实际扫描的最小间隔：定时任务是每天一次，这个只用来挡手动乱点 */
const MIN_RUN_GAP_MS = 60 * 60 * 1000;
/** 单次最多翻几页会话（每页 100 条） */
const MAX_PAGES = 5;
/** 云函数默认 30s 上限，留 10s 余量给响应与冷启动 */
const TIME_BUDGET_MS = 20_000;
/** 单次最多回收多少个限流计数键 */
const MAX_RATE_KEYS = 200;

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };

function json(body, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { ...JSON_HEADERS, "cache-control": "no-store" },
	});
}

/**
 * `listConversations` 的返回形态在文档里是 { items, nextCursor }，
 * 但不同运行时会给出裸数组或 { conversations }，这里都认。
 */
function pageOf(result) {
	if (Array.isArray(result)) return { items: result, cursor: undefined };
	const items = Array.isArray(result?.items)
		? result.items
		: Array.isArray(result?.conversations)
			? result.conversations
			: [];
	return {
		items,
		cursor: result?.nextCursor ?? result?.next_cursor ?? undefined,
	};
}

async function listPage(store, cursor) {
	const arg = { limit: 100, order: "asc" };
	if (cursor) arg.after = cursor;
	return pageOf(await store.listConversations(arg));
}

/** 清掉超出滑动窗口的限流计数键；它们是只增不减的垃圾，但没有会话历史那么重要 */
async function sweepRateSlots(now) {
	let store;
	try {
		store = getStore({ name: STATS_STORE, consistency: "strong" });
	} catch {
		return { scanned: 0, deleted: 0 };
	}
	let blobs = [];
	try {
		const res = await store.list({ prefix: RATE_PREFIX });
		blobs = Array.isArray(res?.blobs) ? res.blobs : [];
	} catch (e) {
		console.warn("[cron-cleanup] list rate slots failed:", e?.message ?? e);
		return { scanned: 0, deleted: 0 };
	}

	let deleted = 0;
	for (const blob of blobs) {
		if (deleted >= MAX_RATE_KEYS) break;
		const key = blob?.key;
		if (typeof key !== "string") continue;
		try {
			const raw = await store.get(key, { type: "json" }).catch(() => null);
			if (!isStaleRateSlot(raw, now)) continue;
			await store.delete(key);
			deleted++;
		} catch (e) {
			console.warn(
				"[cron-cleanup] rate slot delete failed:",
				key,
				e?.message ?? e,
			);
		}
	}
	return { scanned: blobs.length, deleted };
}

/** 手动触发闸门：定时任务每天一次，别让人反复点着扫 */
async function shouldSkip(force) {
	if (force) return false;
	let store;
	try {
		store = getStore({ name: STATS_STORE, consistency: "strong" });
		const last = await store
			.get(LAST_RUN_KEY, { type: "json" })
			.catch(() => null);
		const ts = Number(last?.ts);
		return Number.isFinite(ts) && Date.now() - ts < MIN_RUN_GAP_MS;
	} catch {
		return false; // Blob 出问题时放行：清理不是业务路径，失败也无所谓
	}
}

async function markRun() {
	try {
		const store = getStore({ name: STATS_STORE, consistency: "strong" });
		await store.setJSON(LAST_RUN_KEY, { ts: Date.now() }).catch(() => {});
	} catch {
		/* 忽略 */
	}
}

export async function onRequest(context) {
	const { request, env } = context;
	if ((request?.method ?? "POST").toUpperCase() !== "POST") {
		return json({ error: "only POST" }, 405);
	}

	const body = (request?.body ?? {}) || {};
	// 手动强制运行（跳过一小时的频率闸门）
	const force = body.force === true;

	if (await shouldSkip(force)) {
		return json({ ok: true, skipped: "ran within the last hour" });
	}

	// cloud-function 侧的 store 是 context.agent.store（见 history 路由顶部注释）
	const store = context.agent?.store;
	if (!store?.listConversations) {
		return json(
			{
				ok: false,
				error: "store.listConversations is unavailable in this runtime",
			},
			501,
		);
	}

	const retentionDays = normalizeRetentionDays(env?.CHAT_RETENTION_DAYS);
	const now = Date.now();
	const cutoff = cutoffOf(now, retentionDays);
	const startedAt = now;

	let pages = 0;
	let scanned = 0;
	let unknown = 0;
	const deleted = [];
	const failures = [];
	let cursor;

	while (pages < MAX_PAGES && Date.now() - startedAt < TIME_BUDGET_MS) {
		let page;
		try {
			page = await listPage(store, cursor);
		} catch (e) {
			console.error(
				"[cron-cleanup] listConversations failed:",
				e?.message ?? e,
			);
			failures.push({
				stage: "listConversations",
				error: e?.message ?? String(e),
			});
			break;
		}
		pages++;
		scanned += page.items.length;

		// limit 给整页大小：一页里该删的都要删，collectExpired 自己会在
		// 遇到第一个未过期条目时停下（升序之下后面的只会更年轻）
		const {
			due,
			hitFresh,
			unknown: badTs,
		} = collectExpired(page.items, cutoff, page.items.length);
		unknown += badTs;
		// 整页都还没过期（或时间戳全都缺失）：按 ascending 的顺序后面只会更年轻，
		// 可以收工。顺序万一没被遵守，最多是少删一次，不会误删。
		if (!due.length && hitFresh) break;

		for (const id of due) {
			if (Date.now() - startedAt >= TIME_BUDGET_MS) break;
			try {
				// 先清消息再删会话：老运行时的 deleteConversation 不一定级联干净，
				// 而「历史为空」这个结果靠 clearMessages 就能达成（与 /history 一致）
				await clearMessagesCompat(store, id);
				const res = await deleteConversationCompat(store, id);
				deleted.push(id);
				if (!res.dropped) {
					failures.push({ id, stage: "deleteConversation", error: res.error });
				}
			} catch (e) {
				failures.push({
					id,
					stage: "clearMessages",
					error: e?.message ?? String(e),
				});
			}
		}

		// 这页已经追上了未过期的会话，后面的只会更年轻，不必再翻
		if (hitFresh) break;
		if (!page.cursor || page.cursor === cursor) break;
		cursor = page.cursor;
	}

	const rates = await sweepRateSlots(now);
	await markRun();

	const summary = {
		ok: true,
		retentionDays,
		pages,
		scanned,
		unknownTimestamp: unknown,
		deleted: deleted.length,
		rateSlots: rates,
		failures: failures.slice(0, 20),
		truncated: pages >= MAX_PAGES || Date.now() - startedAt >= TIME_BUDGET_MS,
	};
	if (deleted.length || failures.length || rates.deleted) {
		console.log("[cron-cleanup]", JSON.stringify(summary));
	}
	return json(summary);
}
