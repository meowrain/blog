/**
 * Anime Garden 的纯逻辑 —— 解析、去重、打分、参数收口。零 import。
 *
 * 为什么在 `src/utils` 而不是 `agents/`：这份逻辑**两边都要用** ——
 * AI 助手那边的 `anime_search` 工具（agents/_anime.ts）和追番页的搜索框
 * （src/components/anime/AnimeFinder.svelte）。`src/` 与 `agents/` 是两个互相
 * 不引用的世界（tsconfig 的 include 只覆盖 src，EdgeOne 的打包器另一套规则），
 * 所以共享的纯逻辑只能落在 src 这边，由 agents 单向 import。
 *
 * 条件：零 import、不碰 DOM、不碰 node 内置 —— 必须能被 `node --test`
 * 直接加载（tests/anime-core.test.ts）也要能进浏览器 bundle。
 */
/** `GET /resources` 的 `type` 参数只能取这些值 */
export const ANIME_TYPES = [
	"动画",
	"合集",
	"RAW",
	"日剧",
	"音乐",
	"漫画",
	"游戏",
	"特摄",
	"其他",
] as const;
export type AnimeType = (typeof ANIME_TYPES)[number];

/** 不做限定时的默认类型：只要番剧和合集，别混进音乐、游戏、日剧 */
export const DEFAULT_TYPES: readonly string[] = ["动画", "合集"];

export interface AnimeHit {
	title: string;
	magnet: string;
	/** 字节；上游没给时为 0 */
	size: number;
	type: string;
	fansub?: string;
	/** 资源在来源站的发布时间（ISO） */
	published?: string;
	/** 来源站详情页 */
	page?: string;
}

/**
 * 番剧条目（Bangumi）—— 卡片头部那块封面 + 评分 + 集数。
 *
 * 数据来自 Anime Garden 自建的 Bangumi 镜像 `bgm.animes.garden`，不是官方
 * `api.bgm.tv`：官方域名在线上（EdgeOne 边缘与国内访客）都连不通，见
 * `_anime.ts` 顶部说明。
 */
export interface AnimeSubject {
	/** Bangumi 条目 ID */
	id: number;
	/** 中文名（没有就退回原名） */
	name: string;
	/** 原名，通常日文 */
	original?: string;
	/** Bangumi 评分，0 表示没人打分 */
	score?: number;
	/** 总集数，0 表示未定 */
	eps?: number;
	/** 首播日期 YYYY-MM-DD */
	date?: string;
	/** TV / 剧场版 / OVA … */
	platform?: string;
}

/** 条目封面。走镜像的 jpeg 转码接口，size 是 bgm 的缩略档位 */
export function subjectPosterUrl(
	id: number,
	size: "small" | "common" | "medium" | "large" = "small",
): string {
	return `https://bgm.animes.garden/bangumi/subject/${id}/poster.jpeg?quality=${size}`;
}

/** 比较番名时抹掉标点、空格和全半角差异：`孤独摇滚！` 要能对上 `孤独摇滚` */
function normalizeName(text: string): string {
	return text
		.toLowerCase()
		.replace(
			/[\s！!。.，,：:；;·・\-–—_/／|｜～~「」『』【】[\]（）()《》<>"'`]+/g,
			"",
		);
}

/** 候选条目的所有名字：中文名、原名、别名（简繁日英都会在 alias 里） */
function namesOf(candidate: unknown): string[] {
	const record = candidate as Record<string, unknown> | null;
	const bangumi = (record?.bangumi ?? {}) as Record<string, unknown>;
	const alias = (record?.alias ?? {}) as Record<string, string[]>;
	const names = [
		String(bangumi.name_cn ?? ""),
		String(bangumi.name ?? ""),
		String(record?.title ?? ""),
		...(Array.isArray(alias.zh) ? alias.zh : []),
		...(Array.isArray(alias.ja) ? alias.ja : []),
		...(Array.isArray(alias.en) ? alias.en : []),
	];
	return names.map((name) => String(name ?? "").trim()).filter(Boolean);
}

/**
 * 一组候选里挑最像查询的那个条目。
 *
 * 为什么要打分而不是取第一条：镜像的搜索是字面匹配 + 相关性排序，实测
 * `你的名字` 第一条是「死神剧场版 消逝于黑暗中 呼唤着你的名字」，
 * 直接取第一条会把剧场版的封面贴到新海诚那部上。
 *
 * 打分只认名字本身（中文名 / 原名 / 别名），规则从强到弱：
 * 完全相等 100 → 一方是另一方的前缀 90 → 包含 60，长度差越大扣得越多。
 * 最高的都不到 55 就返回 undefined —— 宁可不出封面，也不贴错一部番。
 */
export function pickSubject(
	query: string,
	candidates: readonly Record<string, unknown>[] | unknown,
): Record<string, unknown> | undefined {
	if (!Array.isArray(candidates) || !candidates.length) return undefined;
	const wanted = normalizeName(query);
	if (!wanted) return undefined;

	let best: Record<string, unknown> | undefined;
	let bestScore = 0;
	for (const candidate of candidates as Record<string, unknown>[]) {
		let score = 0;
		for (const name of namesOf(candidate)) {
			const other = normalizeName(name);
			if (!other) continue;
			if (other === wanted) score = Math.max(score, 100);
			else if (other.startsWith(wanted) || wanted.startsWith(other)) {
				score = Math.max(score, 90 - Math.abs(other.length - wanted.length));
			} else if (other.includes(wanted)) {
				score = Math.max(score, 60 - Math.abs(other.length - wanted.length));
			}
		}
		if (score > bestScore) {
			bestScore = score;
			best = candidate;
		}
	}
	return bestScore >= 55 ? best : undefined;
}

/** 镜像返回的一条条目 → 领域模型；没有 id 的丢掉 */
export function toAnimeSubject(raw: unknown): AnimeSubject | undefined {
	const record = raw as Record<string, unknown> | null;
	const bangumi = (record?.bangumi ?? {}) as Record<string, unknown>;
	const id = Number(record?.id ?? bangumi.id);
	if (!Number.isFinite(id) || id <= 0) return undefined;

	const original = String(bangumi.name ?? record?.title ?? "").trim();
	const name = String(bangumi.name_cn ?? "").trim() || original;
	if (!name) return undefined;

	const rating = (bangumi.rating ?? {}) as Record<string, unknown>;
	const score = Number(rating.score);
	const eps = Number(bangumi.eps ?? bangumi.total_episodes);
	const date = String(bangumi.date ?? record?.onair_date ?? "").trim();
	const platform = String(bangumi.platform ?? "").trim();

	return {
		id,
		name,
		...(original && original !== name ? { original } : {}),
		...(Number.isFinite(score) && score > 0
			? { score: Math.round(score * 10) / 10 }
			: {}),
		...(Number.isFinite(eps) && eps > 0 ? { eps } : {}),
		...(date ? { date } : {}),
		...(platform ? { platform } : {}),
	};
}

/**
 * 资源标题 → 拿去查条目的番名。
 *
 * 字幕组的标题里全是噪声：`[喵萌奶茶屋] 葬送的芙莉莲 [29-38] [BDRip] [1080p]`。
 * 直接拿资源标题去查条目基本查不到（实测「葬送的芙莉莲 BDRip」返回空），
 * 所以先剥掉方括号段、规格词、集数尾，再用剩下的番名去查。
 *
 * 只在模型没给 `query` 之外的名字时兜底用 —— 正常路径是模型自己已经把番名说清楚了。
 */
export function cleanSubjectQuery(title: string): string {
	let text = title
		.replace(/\[[^\]]*\]|\([^)]*\)|【[^】]*】/g, " ")
		.replace(
			/\b(1080p|720p|2160p|4k|bdrip|bd|webrip|web-dl|hevc|x265|x264|h\.?265|h\.?264|10bit|8bit|aac|flac|opus)\b/gi,
			" ",
		)
		.replace(/[简繁][体體]?(日|繁)?(双|雙)?语?/g, " ")
		.replace(/\b(合集|全集|complete\s*batch|raw)\b/gi, " ")
		// 「 - 01」「 12」「 01-28」这类集数尾巴
		.replace(/\s*[-–]\s*\d{1,4}(v\d)?\b/g, " ")
		.replace(/\s+\d{1,3}(-\d{1,3})?\s*$/g, " ");
	// 番名里常带 `/`，字幕组写法是「中文名 / 罗马音」，取前半段更准
	const first = text.split(/[/／|｜]/)[0] ?? text;
	if (first.trim().length >= 2) text = first;
	return text
		.replace(/\s+/g, " ")
		.trim()
		.replace(/^[-–\s]+|[-–\s]+$/g, "");
}

export interface AnimeQuery {
	query: string;
	/** 字幕组名字，要精确（上游是等值匹配，不是包含） */
	fansub?: string;
	types: readonly string[];
	limit: number;
}

export const DEFAULT_LIMIT = 6;
export const MAX_LIMIT = 12;

/** 上游一条资源 → 领域模型；形状不对（没标题 / 没磁链）的返回 null */
export function toAnimeHit(raw: unknown): AnimeHit | null {
	if (!raw || typeof raw !== "object") return null;
	const record = raw as Record<string, unknown>;
	const title = typeof record.title === "string" ? record.title.trim() : "";
	const magnet = typeof record.magnet === "string" ? record.magnet.trim() : "";
	if (!title || !magnet.startsWith("magnet:")) return null;

	const size = Number(record.size);
	const fansub =
		record.fansub && typeof record.fansub === "object"
			? String((record.fansub as Record<string, unknown>).name ?? "").trim()
			: "";

	return {
		title,
		magnet,
		size: Number.isFinite(size) && size > 0 ? size : 0,
		type: typeof record.type === "string" ? record.type.trim() : "",
		...(fansub ? { fansub } : {}),
		...(typeof record.createdAt === "string" && record.createdAt
			? { published: record.createdAt }
			: {}),
		...(typeof record.href === "string" && record.href.startsWith("http")
			? { page: record.href }
			: {}),
	};
}

/** `magnet:?xt=urn:btih:HASH&…` → HASH（小写）；不是 btih 磁链就返回空串 */
export function infoHashOf(magnet: string): string {
	const match = /xt=urn:btih:([0-9a-z]+)/i.exec(magnet);
	return match ? match[1].toLowerCase() : "";
}

/**
 * 列表 → 干净的命中列表。
 *
 * 去重按 info hash：同一份种子在 dmhy 和 moe 两边都抓得到，标题和站内 id 都不一样，
 * 只有 hash 相同 —— 不按 hash 去重的话卡片里会出现两条一模一样的资源。
 * 没有 btih 的磁链照样留着（仍然能复制），只是不参与去重。
 */
export function normalizeHits(rawList: unknown): AnimeHit[] {
	if (!Array.isArray(rawList)) return [];
	const seen = new Set<string>();
	const hits: AnimeHit[] = [];
	for (const raw of rawList) {
		const item = toAnimeHit(raw);
		if (!item) continue;
		const hash = infoHashOf(item.magnet);
		if (hash) {
			if (seen.has(hash)) continue;
			seen.add(hash);
		}
		hits.push(item);
	}
	return hits;
}

/** 字节 → 人话。GB 以下取整，GB 以上留一位小数 */
export function humanSize(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes <= 0) return "未知";
	const units = ["B", "KB", "MB", "GB", "TB"];
	let value = bytes;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit += 1;
	}
	return unit >= 3
		? `${value.toFixed(1)} ${units[unit]}`
		: `${Math.round(value)} ${units[unit]}`;
}

/** 模型给的 `type`（单值或数组）→ 上游认的类型列表；一个都不认识就用默认值 */
export function readTypes(raw: unknown): readonly string[] {
	const list = Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : [];
	const picked = list
		.map((item) => (typeof item === "string" ? item.trim() : ""))
		.filter((item): item is string =>
			(ANIME_TYPES as readonly string[]).includes(item),
		);
	return picked.length ? Array.from(new Set(picked)) : DEFAULT_TYPES;
}

/**
 * 工具参数 → 查询条件。
 *
 * 返回 `error` 表示这条调用没法执行（缺 query），由工具层如实回灌给模型；
 * 其余字段都已经夹到安全范围内 —— 模型给 `limit: 1000` 也只放 12 条出去。
 */
/** 中文参数名（模型偶尔直接写 `字幕组`），单独提出来避免 lint 报字面量下标 */
const FANSUB_ALIAS_CN = "字幕组";

export function readAnimeQuery(
	args: Record<string, unknown>,
): AnimeQuery | { error: string } {
	const query =
		typeof args.query === "string"
			? args.query.replace(/\s+/g, " ").trim()
			: "";
	if (!query) return { error: "query 不能为空" };

	const rawLimit = Number(args.limit);
	const limit =
		Number.isFinite(rawLimit) && rawLimit > 0
			? Math.min(Math.trunc(rawLimit), MAX_LIMIT)
			: DEFAULT_LIMIT;

	// 正名是 fansub；模型有时会写成 fansub_name / team / 字幕组（后者只能下标取）
	const rawFansub =
		args.fansub ?? args.fansub_name ?? args.team ?? args[FANSUB_ALIAS_CN] ?? "";
	const fansub = typeof rawFansub === "string" ? rawFansub.trim() : "";

	return {
		query,
		...(fansub ? { fansub } : {}),
		types: readTypes(args.type ?? args.types),
		limit,
	};
}

/** 查询条件 → 上游的 query string（不含 base）。纯函数，方便对着实测结果做回归 */
export function buildSearchParams(input: AnimeQuery): string {
	const params = new URLSearchParams();
	params.set("search", input.query);
	params.set("pageSize", String(input.limit));
	// 不传 tracker：magnet 后面那串 tracker 极长，站内只需要「复制磁链」
	params.set("tracker", "false");
	for (const type of input.types) {
		if ((ANIME_TYPES as readonly string[]).includes(type))
			params.append("type", type);
	}
	if (input.fansub) params.set("fansub", input.fansub);
	return params.toString();
}
