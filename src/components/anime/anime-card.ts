/**
 * `anime_search` 的工具结果 → 磁链卡数据。
 *
 * 返回体（见 agents/assistant/_anime.ts）：
 * {
 *   query: "葬送的芙莉莲",
 *   count: 2,
 *   fansub?: "喵萌奶茶屋",
 *   results: [{ title, magnet, size, sizeText?, fansub?, type?, published?, page? }],
 *   ...
 * }
 *
 * 这里只做两件事：把形状不对的条目丢掉（没磁链就没什么可复制的），
 * 再从标题里抠出「规格」和「集数」—— 这两样标题里写着，但模型不该为了
 * 卡片再去读一遍；纯字符串处理，可以直接 node --test。
 *
 * 解析失败返回 null，不出卡片 —— 原始内容还在「查看返回内容」里。
 */

export interface AnimeItem {
	title: string;
	magnet: string;
	/** 字节；0 表示上游没给 */
	size: number;
	fansub?: string;
	/** 资源类型：动画 / 合集 / RAW … */
	type?: string;
	/** 集数范围，如 "29-38"、"01-28+SP"；认不出来为空 */
	episodes?: string;
	/** 从标题里认出的规格标签：1080p / BDRip / HEVC / 简日双语 … */
	specs: string[];
	/** 来源站详情页 */
	page?: string;
	/** 发布时间（ISO） */
	published?: string;
}

/** 卡片头部那个番剧条目 —— 封面、评分、集数、首播 */
export interface AnimeSubjectInfo {
	/** Bangumi 条目 ID */
	id: number;
	name: string;
	/** 原名（通常日文），与中文名不同才有 */
	original?: string;
	/** 封面；空串表示没有，头部就不画图 */
	cover: string;
	eps?: number;
	/** 首播日期 YYYY-MM-DD */
	date?: string;
	platform?: string;
	/** Bangumi 评分，0/缺省不显示 */
	score?: number;
	/** Bangumi 条目页 */
	page?: string;
}

export interface AnimeCard {
	/** 卡片标题，一般就是搜索的番名 */
	title: string;
	/** 匹配到的番剧条目；配不上就是 undefined，卡片只画资源列表 */
	subject?: AnimeSubjectInfo;
	items: AnimeItem[];
}

function str(value: unknown): string {
	return typeof value === "string" ? value.trim() : "";
}

/** 字节 → 人话；前端和工具层用同一套口径（见 agents/_anime-core.ts） */
export function formatAnimeSize(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes <= 0) return "";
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

/**
 * 从标题里认集数。
 *
 * 实测的标题形态：
 *   [葬送的芙莉莲 / Sousou no Frieren][29-38][BDRip][1080p][简日双语]
 *   [7³ACG] 葬送的芙莉莲/Sousou no Frieren S01 | 01-28+SPx11
 *   [LoliHouse] 孤独摇滚！ - 01 [WebRip 1080p HEVC-10bit AAC]
 * 先认 `[..]` 里那种纯集数段（最常见），再退回 ` - 01` / `S02E03` / `第X话`。
 * 认不出来就留空，宁可不显示，也不要把分辨率当成集数。
 */
export function readEpisodes(title: string): string {
	const bracketed =
		/\[(\d{1,4}(?:\s*[-~]\s*\d{1,4})?(?:\s*[+&]\s*(?:SP|OVA|OAD)\d{0,4})?)\]/i.exec(
			title,
		);
	if (bracketed) return bracketed[1].replace(/\s+/g, "");

	// `S01 | 01-28+SPx11` 这种：竖线后面是集数段，+SP 表示附带特典
	const afterPipe =
		/\|\s*(\d{1,4}(?:\s*[-~]\s*\d{1,4})?(?:\s*\+\s*(?:SP|OVA|OAD))?)/i.exec(
			title,
		);
	if (afterPipe) return afterPipe[1].replace(/\s+/g, "");

	const seasonEp = /\bS\d{1,2}E(\d{1,4})\b/i.exec(title);
	if (seasonEp) return `E${seasonEp[1]}`;

	const dashEp = /\s-\s(\d{1,4})(?:v\d)?(?:\s|$|\[)/.exec(title);
	if (dashEp) return dashEp[1];

	const cnEp = /第\s*(\d{1,4})\s*[话話集]/.exec(title);
	if (cnEp) return cnEp[1];

	return "";
}

/** 分辨率 / 片源 / 编码 / 字幕语言 —— 只认标题里明确写了的，不猜 */
const SPEC_RULES: { label: string; re: RegExp }[] = [
	{ label: "4K", re: /\b(2160p|4K)\b/i },
	{ label: "1080p", re: /\b1080p?\b/i },
	{ label: "720p", re: /\b720p?\b/i },
	{ label: "BDRip", re: /\bBD(?:Rip|Box|MV)?\b/i },
	{ label: "WebRip", re: /\bWeb(?:Rip|DL)?\b/i },
	{ label: "HEVC", re: /\b(?:HEVC|x265|H\.?265)\b/i },
	{ label: "AVC", re: /\b(?:AVC|x264|H\.?264)\b/i },
	{ label: "10bit", re: /\b10-?bit\b/i },
	// 「简日双语」是个组合词：先单独标出来，别被下面的「简体」规则吃掉
	{ label: "简繁", re: /简繁|繁简/ },
	{ label: "简日", re: /简日双语|简日雙語|简日字幕|CHS&JPN/i },
	{ label: "繁日", re: /繁日雙語|繁日双语/ },
	{ label: "简体", re: /简体|簡體|简中|CHS/i },
	{ label: "繁體", re: /繁体|繁體|繁中|CHT/i },
	{ label: "合集", re: /合集|全集|Complete\s*Batch|全\d+[话話]/i },
];

export function readSpecs(title: string): string[] {
	const specs: string[] = [];
	for (const rule of SPEC_RULES) {
		if (specs.includes(rule.label)) continue;
		if (rule.re.test(title)) specs.push(rule.label);
	}
	return specs;
}

/**
 * 从**正文**里捞回一张磁链卡。
 *
 * 跟 `strayRadioCard` 同一个来由：模型偶尔把工具参数写成正文（或老会话里
 * 漏出过一段结果 JSON），落进正文就是一坨没人看得懂的数组。判定刻意保守 ——
 * 必须是整段只有一个数组、每项都有标题与 `magnet:` 磁链，普通回答撞不上。
 * 这种漏出来的数组没有 query 字段，卡片标题退回「找番结果」。
 */
export function strayAnimeCard(content?: string): AnimeCard | null {
	const text = (content ?? "").trim();
	if (!text.startsWith("[") || !text.endsWith("]")) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return null;
	}
	if (!Array.isArray(parsed) || !parsed.length) return null;
	return readCard({ results: parsed });
}

/** 卡片头部能画的最小要求：有名字、有封面 */
function readSubject(raw: unknown): AnimeSubjectInfo | undefined {
	const record = raw as Record<string, unknown> | null;
	if (!record) return undefined;
	const id = Number(record.id);
	const name = str(record.name);
	const cover = str(record.cover);
	if (!name || !cover.startsWith("http")) return undefined;

	const eps = Number(record.eps);
	const score = Number(record.score);
	const original = str(record.original);
	const date = str(record.date);
	const platform = str(record.platform);
	const page = str(record.page);

	return {
		id: Number.isFinite(id) ? id : 0,
		name,
		cover,
		...(original && original !== name ? { original } : {}),
		...(Number.isFinite(eps) && eps > 0 ? { eps } : {}),
		...(Number.isFinite(score) && score > 0 ? { score } : {}),
		...(date ? { date } : {}),
		...(platform ? { platform } : {}),
		...(page.startsWith("http") ? { page } : {}),
	};
}

/**
 * 搜索结果直接转卡片（追番页的搜索框用，不经过工具结果那层 JSON）。
 *
 * 跟 `readCard` 共用同一套清洗，只是数据是现成的领域模型，不用再 parse。
 * 空列表返回 null —— 「没搜到」由调用方自己画提示，不出空卡片。
 */
export function hitsToCard(
	query: string,
	hits: {
		title: string;
		magnet: string;
		size: number;
		fansub?: string;
		type?: string;
		page?: string;
		published?: string;
	}[],
	subject?: {
		id: number;
		name: string;
		original?: string;
		eps?: number;
		date?: string;
		platform?: string;
		score?: number;
	},
): AnimeCard | null {
	if (!hits.length) return null;
	const items: AnimeItem[] = [];
	const seen = new Set<string>();
	for (const hit of hits) {
		if (!hit.title || !hit.magnet.startsWith("magnet:")) continue;
		if (seen.has(hit.magnet)) continue;
		seen.add(hit.magnet);
		items.push({
			title: hit.title,
			magnet: hit.magnet,
			size: Number.isFinite(hit.size) && hit.size > 0 ? hit.size : 0,
			...(hit.fansub ? { fansub: hit.fansub } : {}),
			...(hit.type ? { type: hit.type } : {}),
			...(hit.page?.startsWith("http") ? { page: hit.page } : {}),
			...(hit.published ? { published: hit.published } : {}),
			...episodesFor(hit.title),
			specs: readSpecs(hit.title),
		});
	}
	if (!items.length) return null;

	const info = subject
		? readSubject({
				...subject,
				cover: `https://bgm.animes.garden/bangumi/subject/${subject.id}/poster.jpeg?quality=small`,
				page: `https://bgm.tv/subject/${subject.id}`,
			})
		: undefined;

	return {
		title: query || info?.name || "找番结果",
		...(info ? { subject: info } : {}),
		items,
	};
}

export function toolAnimeCard(content?: string): AnimeCard | null {
	if (!content) return null;
	let parsed: Record<string, unknown> | null;
	try {
		parsed = JSON.parse(content) as Record<string, unknown> | null;
	} catch {
		// 解析不了就不出卡片，原始内容在「查看返回内容」里
		return null;
	}
	return readCard(parsed);
}

/** 集数有才放字段（`episodes?: string` 在 exactOptionalPropertyTypes 下不能显式给 undefined） */
function episodesFor(title: string): { episodes?: string } {
	const episodes = readEpisodes(title);
	return episodes ? { episodes } : {};
}

/** toolAnimeCard 与 strayAnimeCard 共用的解析：从 `{ query, results }` 里取卡片 */
function readCard(parsed: Record<string, unknown> | null): AnimeCard | null {
	const rawList = parsed?.results;
	if (!Array.isArray(rawList)) return null;

	const seen = new Set<string>();
	const items: AnimeItem[] = [];
	for (const entry of rawList) {
		const raw = entry as Record<string, unknown> | null;
		const title = str(raw?.title);
		const magnet = str(raw?.magnet);
		// 没有标题或磁链的条目复制不了、也没法展示，直接丢
		if (!title || !magnet.startsWith("magnet:")) continue;
		if (seen.has(magnet)) continue;
		seen.add(magnet);

		const fansub = str(raw?.fansub);
		const type = str(raw?.type);
		const page = str(raw?.page);
		const published = str(raw?.published);
		const size = Number(raw?.size);
		items.push({
			title,
			magnet,
			size: Number.isFinite(size) && size > 0 ? size : 0,
			...(fansub ? { fansub } : {}),
			...(type ? { type } : {}),
			...(page.startsWith("http") ? { page } : {}),
			...(published ? { published } : {}),
			...episodesFor(title),
			specs: readSpecs(title),
		});
	}
	if (!items.length) return null;

	const subject = readSubject(parsed?.subject);
	return {
		title: str(parsed?.query) || subject?.name || "找番结果",
		...(subject ? { subject } : {}),
		items,
	};
}

/** 发布时间 → `MM-DD`（卡片上只够放这么多） */
export function formatAnimeDate(iso?: string): string {
	if (!iso) return "";
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return "";
	const month = String(date.getMonth() + 1).padStart(2, "0");
	const day = String(date.getDate()).padStart(2, "0");
	return `${month}-${day}`;
}
