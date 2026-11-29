/**
 * Anime Garden 客户端 —— 動漫花園 / 蜜柑计划 / 萌番组 / ANi 的聚合资源搜索。
 *
 * 只用公开的 REST 接口（`GET /resources`），不需要 key。官方那个 MCP 端点
 * （https://api.animes.garden/mcp）在这儿没有用武之地：`_agent-loop.ts` 是手写的
 * OpenAI tool loop，没有 MCP 客户端，为了一个工具引入整套会话握手 + 依赖不值当。
 *
 * 这个文件只管网络与缓存；解析、去重、参数收口都在 `src/utils/anime-core.ts`（零 import，
 * 能被 `node --test` 直接加载）。
 *
 * ## 上游的脾气（都是实测出来的）
 *
 * - `pageSize` 默认 100，必须显式传小值，否则一次工具调用就是几百 KB 的 JSON；
 * - `search` 是**多词 AND**，不是模糊相关度；结果按发布时间倒序，没有「最相关」排序；
 * - 返回的 `magnet` 只有 info hash，不带 `dn` 和 tracker；
 * - `fansub` 是等值匹配，拿不准就别传 —— 传错了会把结果筛空。
 */

// ⚠️ 无扩展名的相对 import：`agents/` 下统一这么写，由 EdgeOne 的打包器解析。
// 代价是 `node --test` 加载不了本文件 —— 所以能被单测覆盖的纯逻辑都在
// `src/utils/anime-core.ts`（零 import），这里的网络部分靠联调脚本验证。
import {
	type AnimeHit,
	type AnimeQuery,
	type AnimeSubject,
	buildSearchParams,
	cleanSubjectQuery,
	normalizeHits,
	pickSubject,
	toAnimeSubject,
} from '../src/utils/anime-core';
import { createLogger } from './_shared';

const logger = createLogger('anime');

const API_BASE = 'https://api.animes.garden';
/**
 * Anime Garden 自建的 Bangumi 镜像 —— 官方 api.bgm.tv / lain.bgm.tv 在线上
 * （EdgeOne 边缘与国内访客）都连不通，追番页为此整页改用构建期快照。
 * 这个镜像是同一套数据的 CORS 开放副本，实测直连 0.8–1.4s。
 */
const BGM_BASE = 'https://bgm.animes.garden';
/** 上游实测 0.7s 左右；给到 6 秒，卡住宁可让模型如实说搜不到 */
const TIMEOUT_MS = 6_000;
/** 同一请求里模型会换关键词来回搜，5 分钟缓存足够挡住重复打上游 */
const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX = 32;
/** 条目几乎不会变，缓存久一点；容量小，反正一个会话里也就几部番 */
const SUBJECT_TTL_MS = 60 * 60 * 1000;

export interface AnimeSearchResult {
	hits: AnimeHit[];
	/** 上游还有没有下一页（拿不到总数，只能告诉模型「可能还有更多」） */
	hasMore: boolean;
	/** 匹配到的番剧条目（封面 / 评分 / 集数）；配不上就不出，卡片只画资源列表 */
	subject?: AnimeSubject;
}

const cache = new Map<string, { at: number; value: AnimeSearchResult }>();
const subjectCache = new Map<string, { at: number; value: AnimeSubject | undefined }>();

async function fetchJson(url: string, signal?: AbortSignal): Promise<unknown> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
	const onAbort = () => controller.abort();
	// 已经断掉的 signal 不会再触发事件，得先看一眼
	if (signal?.aborted) throw new Error('请求已取消');
	signal?.addEventListener('abort', onAbort, { once: true });
	try {
		const response = await fetch(url, {
			headers: {
				accept: 'application/json',
				// Cloudflare 后面挂着，带个像样点的 UA 免得被当成爬虫挑战
				'user-agent': 'Mozilla/5.0 (compatible; blog-anime/1.0)',
			},
			signal: controller.signal,
		});
		if (!response.ok) throw new Error(`Anime Garden 返回 ${response.status}`);
		return await response.json();
	} catch (e) {
		if (controller.signal.aborted && !signal?.aborted) {
			throw new Error('Anime Garden 超时（6 秒）');
		}
		throw e;
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener('abort', onAbort);
	}
}

/** 进程活得很久时别让 Map 无限长：先清过期的，还超就按插入顺序丢最老的 */
function trimCache<T>(map: Map<string, { at: number; value: T }>, max: number, ttl: number): void {
	if (map.size <= max) return;
	for (const [key, entry] of map) {
		if (Date.now() - entry.at >= ttl) map.delete(key);
	}
	while (map.size > max) {
		const oldest = map.keys().next().value;
		if (oldest === undefined) break;
		map.delete(oldest);
	}
}

/** 查一次镜像的条目搜索，打分后取最像的一条 */
async function querySubject(
	query: string,
	signal?: AbortSignal,
): Promise<AnimeSubject | undefined> {
	const params = new URLSearchParams({ q: query, limit: '8', cursor: '0' });
	const data = (await fetchJson(`${BGM_BASE}/subjects?${params}`, signal)) as Record<
		string,
		unknown
	>;
	// 镜像的搜索是字面匹配 + 相关性排序，第一条经常不是要的那部
	// （「你的名字」第一条是死神剧场版），所以打分挑最像的
	return toAnimeSubject(pickSubject(query, data?.data));
}

/**
 * 按番名查 Bangumi 条目（封面那一半）。查不到返回 undefined —— 卡片退化成纯资源列表。
 *
 * **不抛异常**：封面是加分项，镜像挂了也不该让整次找番失败。调用方拿到
 * undefined 就照常出卡片，只是没有头图。
 */
export async function findSubject(
	query: string,
	signal?: AbortSignal,
): Promise<AnimeSubject | undefined> {
	const key = query.trim();
	if (!key) return undefined;
	const cached = subjectCache.get(key);
	if (cached && Date.now() - cached.at < SUBJECT_TTL_MS) return cached.value;

	let value: AnimeSubject | undefined;
	try {
		value = await querySubject(key, signal);
		// 原样的串查不到（「葬送的芙莉莲 BDRip」这种），剥掉规格词再试一次。
		// 正常路径上模型给的已经是干净的番名，这里是兜底。
		if (!value) {
			const cleaned = cleanSubjectQuery(key);
			if (cleaned && cleaned !== key) value = await querySubject(cleaned, signal);
		}
	} catch (e) {
		// 超时 / 镜像 5xx 都只记一笔，不影响资源列表。
		// ⚠️ 这里**不写缓存**：失败不是「这部番没有条目」，缓存了会把一次网络抖动
		// 记成一小时内的定论（同一进程里后续每次找这部番都拿不到封面）。
		logger.log('subject lookup %s failed: %s', key, (e as Error).message);
		return undefined;
	}

	// 查得到、或者确定查不到（关键词本身就是错的）才缓存
	subjectCache.set(key, { at: Date.now(), value });
	trimCache(subjectCache, CACHE_MAX, SUBJECT_TTL_MS);
	return value;
}

/**
 * 搜资源 + 顺手配一个条目。任何**资源搜索**失败都抛异常，由工具层转成带 hint 的工具结果；
 * 条目查询失败不算失败（见 findSubject）。
 *
 * 两边并发：资源接口和镜像互不依赖，并起来总耗时约等于慢的那个（~1s）。
 */
export async function searchAnime(
	input: AnimeQuery,
	signal?: AbortSignal,
): Promise<AnimeSearchResult> {
	const url = `${API_BASE}/resources?${buildSearchParams(input)}`;
	const cached = cache.get(url);
	if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.value;

	const [data, subject] = await Promise.all([
		fetchJson(url, signal) as Promise<Record<string, unknown>>,
		findSubject(input.query, signal),
	]);
	const hits = normalizeHits(data?.resources);
	const pagination = data?.pagination as Record<string, unknown> | undefined;
	const value: AnimeSearchResult = {
		hits,
		hasMore: pagination?.complete === false,
		...(subject ? { subject } : {}),
	};

	cache.set(url, { at: Date.now(), value });
	trimCache(cache, CACHE_MAX, CACHE_TTL_MS);

	logger.log(
		'search %s -> %d hit(s)%s%s',
		input.query,
		hits.length,
		value.hasMore ? ' (more)' : '',
		subject ? ` subject=${subject.id}` : ' (no subject)',
	);
	return value;
}
