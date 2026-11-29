/**
 * 追番页的「找资源」搜索 —— 在浏览器里直接请求 Anime Garden 的两个公开接口。
 *
 * 为什么不走后端：`api.animes.garden` 和 `bgm.animes.garden` 都带
 * `access-control-allow-origin: *`，浏览器直连就行，不用加云函数、不用加代理，
 * 也不会多一跳延迟。坏处是上游挂掉时前台没有兜底，所以超时和失败都如实说出来。
 *
 * 复用哪份逻辑：解析、去重、按 info hash 去重、条目打分全在
 * `src/utils/anime-core.ts` —— 和 AI 助手那边（agents/_anime.ts）是同一份，
 * 两边对「什么算同一个种子」「哪条条目才像这部番」的判定不会分叉。
 *
 * 与 agents/_anime.ts 的区别：那边多一层进程内缓存（服务端同一个实例会反复被问
 * 同一部番），这里是单次请求，浏览器缓存交给 HTTP 头（上游 `max-age` 已经给了）。
 * 所以这里不重复实现缓存，只做超时 + 错误翻译。
 */

import {
	type AnimeHit,
	type AnimeSubject,
	DEFAULT_TYPES,
	cleanSubjectQuery,
	normalizeHits,
	pickSubject,
	toAnimeSubject,
} from "@utils/anime-core";

const RESOURCE_API = "https://api.animes.garden/resources";
/** Bangumi 镜像 —— 官方 api.bgm.tv 在国内打不开，见 src/utils/anime-core.ts 的说明 */
const SUBJECT_API = "https://bgm.animes.garden/subjects";

/** 上游实测 0.7–1.5s；超时宁可报错，也不要让按钮一直转 */
const TIMEOUT_MS = 8000;
/** 一次最多搜这么多（上游 pageSize 默认 100，必须显式压小） */
export const PAGE_LIMIT = 12;

export interface AnimeSearchOutcome {
	hits: AnimeHit[];
	subject?: AnimeSubject;
	/** 上游还有更多没取（卡片底部提示「只取了最新的 N 条」） */
	hasMore: boolean;
}

/** 带超时的 fetch；非 2xx 直接抛，由调用方翻译成人话 */
async function getJson(url: string, signal?: AbortSignal): Promise<unknown> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
	const onAbort = () => controller.abort();
	// 已经断掉的 signal 不会再触发事件，得先看一眼
	if (signal?.aborted) throw new DOMException("已取消", "AbortError");
	signal?.addEventListener("abort", onAbort, { once: true });
	try {
		const response = await fetch(url, {
			signal: controller.signal,
			headers: { accept: "application/json" },
		});
		if (!response.ok) throw new Error(`接口返回 ${response.status}`);
		return await response.json();
	} catch (e) {
		// 区分「超时」和「用户取消」：前者要提示，后者静默
		if (signal?.aborted) throw new DOMException("已取消", "AbortError");
		if (controller.signal.aborted) throw new Error("搜索超时，稍后重试");
		throw e;
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener("abort", onAbort);
	}
}

/** 查一次条目，返回最像的一条；查不到就是 undefined */
async function findSubject(
	query: string,
	signal?: AbortSignal,
): Promise<AnimeSubject | undefined> {
	const params = new URLSearchParams({ q: query, limit: "8", cursor: "0" });
	const data = (await getJson(`${SUBJECT_API}?${params}`, signal)) as {
		data?: unknown;
	};
	return toAnimeSubject(pickSubject(query, data?.data));
}

/**
 * 搜资源 + 配条目。
 *
 * 条目查询是**加分项**：它挂了也照样出资源列表，所以单独 catch 吞掉。
 * 只有资源接口失败才算整次搜索失败。
 */
export async function searchAnime(
	query: string,
	options: { signal?: AbortSignal; limit?: number; fansub?: string } = {},
): Promise<AnimeSearchOutcome> {
	const keyword = query.replace(/\s+/g, " ").trim();
	if (!keyword) return { hits: [], hasMore: false };

	const limit = Math.min(
		Math.max(1, Math.trunc(options.limit ?? PAGE_LIMIT)),
		PAGE_LIMIT,
	);
	const params = new URLSearchParams();
	params.set("search", keyword);
	params.set("pageSize", String(limit));
	// 不传 tracker：magnet 后面那串 tracker 极长，卡片只需要「复制磁链」
	params.set("tracker", "false");
	for (const type of DEFAULT_TYPES) params.append("type", type);
	if (options.fansub?.trim()) params.set("fansub", options.fansub.trim());

	// 并发：两个接口互不依赖，总耗时约等于慢的那个
	const [resources, subject] = await Promise.all([
		getJson(`${RESOURCE_API}?${params}`, options.signal),
		findSubject(keyword, options.signal).catch(() => undefined),
	]);

	const data = resources as {
		resources?: unknown;
		pagination?: { complete?: boolean };
	};
	const hits = normalizeHits(data?.resources);
	return {
		hits,
		hasMore: data?.pagination?.complete === false,
		...(subject ? { subject } : {}),
	};
}

/**
 * 搜资源失败时，再拿关键词去条目那边碰一次：至少能告诉访客「这部番存在，
 * 但资源暂时查不到」，而不是干巴巴一句「失败」。复用 cleanSubjectQuery 兜一层脏词。
 */
export async function fallbackSubject(
	query: string,
	signal?: AbortSignal,
): Promise<AnimeSubject | undefined> {
	const keyword = query.trim();
	if (!keyword) return undefined;
	const direct = await findSubject(keyword, signal).catch(() => undefined);
	if (direct) return direct;
	const cleaned = cleanSubjectQuery(keyword);
	if (!cleaned || cleaned === keyword) return undefined;
	return findSubject(cleaned, signal).catch(() => undefined);
}
