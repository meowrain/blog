/**
 * 站内搜索核心：纯函数、零依赖，方便在 Node 里直接跑单元测试。
 *
 * 分两层：
 * - 元信息检索：`/posts-index.json`（标题、分类、标签、小节标题、首段），
 *   只覆盖短字段，但一次请求就能拿到全部文章；
 * - 全文检索：正文切词后按哈希分片，客户端只拉查询词命中的那几片倒排表，
 *   再按命中结果取正文块生成摘要。不再拉整份 `/rss.xml`，
 *   也不用把 1MB 正文一次性交给浏览器。
 *
 * 两层共用同一套切词规则：
 * - 中文按 bigram 切分，避免 `includes` 只能匹配连续子串；
 * - 建索引时额外收录单字，保证「锁」这类单字查询也能命中；
 * - 多个关键词按 AND 组合，标题/标签/分类/小节/正文分层加权；
 * - 输出结构化的高亮片段，组件端不再用 `{@html}` 拼字符串。
 */

import type { QueryPostings } from "./search-index";

/** 站内文档。`id` 与 `/posts-index.json` 的数组下标、倒排表里的文档号一致。 */
export interface SearchDoc {
	id: number;
	title: string;
	slug: string;
	url: string;
	category: string;
	tags: string[];
	published: string;
	headings: string[];
	excerpt: string;
}

export interface SearchFilters {
	category?: string;
	tag?: string;
}

export interface SearchOptions extends SearchFilters {
	/** 最多返回多少条，默认 30；`total` 仍是过滤后的总数。 */
	limit?: number;
}

export interface HighlightPart {
	text: string;
	match: boolean;
}

export interface SearchHit {
	doc: SearchDoc;
	score: number;
	titleParts: HighlightPart[];
	snippet: HighlightPart[];
	/**
	 * 正文命中的块号，按「同时命中的关键词数」降序。
	 * 组件据此按需拉正文块生成摘要；只命中标题/标签时为空数组。
	 */
	chunks?: number[];
}

export interface SearchResponse {
	hits: SearchHit[];
	total: number;
}

export interface FilterOption {
	value: string;
	count: number;
}

export interface FilterOptions {
	categories: FilterOption[];
	tags: FilterOption[];
}

interface MappedText {
	text: string;
	/** 归一化后的每个字符对应原文的下标，用于把匹配位置映射回原串。 */
	map: number[];
}

interface PreparedDoc {
	doc: SearchDoc;
	title: string;
	tags: string;
	category: string;
	headings: string;
	slug: string;
	excerpt: string;
}

const CJK_RE = /[㐀-䶿一-鿿豈-﫿]/;
const SEPARATOR_RE = /[\s,，、;；:：|/\\。！？!?"'“”‘’]+/u;
const HAN_RUN_RE = /[\p{Script=Han}]+|[^\p{Script=Han}]+/gu;

/**
 * 分类层级分隔符，与 `category-utils.ts` 保持一致（如 "Java > JUC"）。
 * 这里复制常量而不 import：`search-core` 是零依赖纯函数模块，
 * 要能在 Node 里被单测直接加载。
 */
const CATEGORY_SEPARATOR = " > ";

const WEIGHT_TITLE = 12;
const WEIGHT_TAGS = 10;
const WEIGHT_CATEGORY = 8;
const WEIGHT_HEADINGS = 6;
const WEIGHT_SLUG = 5;
const WEIGHT_EXCERPT = 4;
/** 正文命中：只要命中了就比摘要高，避免正文里的词排到只有摘要命中的文章后面。 */
const WEIGHT_BODY = 5;

const SNIPPET_BEFORE = 50;
const SNIPPET_AFTER = 110;
const FALLBACK_SNIPPET_LENGTH = 150;

const preparedCache = new WeakMap<SearchDoc, PreparedDoc>();

/** NFKC + 小写：全角字母数字、大小写都归一到同一种写法。 */
export function normalizeText(value: string): string {
	return value.normalize("NFKC").toLowerCase();
}

function mapNormalized(value: string): MappedText {
	let text = "";
	const map: number[] = [];
	for (let i = 0; i < value.length; i++) {
		const normalized = value[i].normalize("NFKC").toLowerCase();
		for (let j = 0; j < normalized.length; j++) {
			text += normalized[j];
			map.push(i);
		}
	}
	return { text, map };
}

function cleanToken(run: string): string {
	return run
		.replace(/^[^\p{L}\p{N}+#]+/gu, "")
		.replace(/[^\p{L}\p{N}+#]+$/gu, "");
}

/**
 * 查询切词：
 * - 英文/数字保持整词，忽略大小写；
 * - 中文长度 >= 3 时切成 bigram（"缓存过期" → 缓存/存过/过期），
 *   这样不用词典也能匹配到连续中文的一部分，比整串 `includes` 稳；
 * - 中英混排按书写系统拆开（"redis缓存" → redis + 缓存）。
 */
export function tokenize(query: string): string[] {
	const normalized = normalizeText(query).trim();
	if (!normalized) return [];

	const tokens: string[] = [];
	for (const part of normalized.split(SEPARATOR_RE)) {
		if (!part) continue;
		const runs = part.match(HAN_RUN_RE) ?? [part];
		for (const run of runs) {
			if (!run) continue;
			if (CJK_RE.test(run)) {
				if (run.length <= 2) {
					tokens.push(run);
				} else {
					for (let i = 0; i < run.length - 1; i++) {
						tokens.push(run.slice(i, i + 2));
					}
				}
			} else {
				const cleaned = cleanToken(run);
				if (cleaned) tokens.push(cleaned);
			}
		}
	}

	return [...new Set(tokens)];
}

/** 整段查询词（按空白/标点切开）用于精确短语加权。 */
export function extractPhrases(query: string): string[] {
	const normalized = normalizeText(query).trim();
	if (!normalized) return [];
	return [...new Set(normalized.split(SEPARATOR_RE).filter(Boolean))];
}

/**
 * 高亮用的词：先放完整短语，再放 bigram。
 * 搜「线程池」时切词结果是 线程 / 程池，只按 token 高亮会把「线程池」标成「线程」，
 * 把原短语加进来后区间会合并成完整的一段。
 */
export function highlightTokens(query: string): string[] {
	const phrases = extractPhrases(query).filter((phrase) => phrase.length > 1);
	return [...new Set([...phrases, ...tokenize(query)])].sort(
		(a, b) => b.length - a.length,
	);
}

function prepare(doc: SearchDoc): PreparedDoc {
	const cached = preparedCache.get(doc);
	if (cached) return cached;

	const prepared: PreparedDoc = {
		doc,
		title: normalizeText(doc.title ?? ""),
		tags: normalizeText((doc.tags ?? []).join(" ")),
		category: normalizeText(doc.category ?? ""),
		headings: normalizeText((doc.headings ?? []).join(" ")),
		slug: normalizeText(doc.slug ?? ""),
		excerpt: normalizeText(doc.excerpt ?? ""),
	};
	preparedCache.set(doc, prepared);
	return prepared;
}

function scoreDoc(
	prepared: PreparedDoc,
	tokens: string[],
	phrases: string[],
): number | null {
	let score = 0;

	for (const token of tokens) {
		let weight = 0;
		if (prepared.title.includes(token)) {
			weight = WEIGHT_TITLE;
			if (prepared.title.startsWith(token)) weight += 3;
		} else if (prepared.tags.includes(token)) {
			weight = WEIGHT_TAGS;
		} else if (prepared.category.includes(token)) {
			weight = WEIGHT_CATEGORY;
		} else if (prepared.headings.includes(token)) {
			weight = WEIGHT_HEADINGS;
		} else if (prepared.slug.includes(token)) {
			weight = WEIGHT_SLUG;
		} else if (prepared.excerpt.includes(token)) {
			weight = WEIGHT_EXCERPT;
		} else {
			// 所有关键词都要命中（AND），避免长查询越搜越宽。
			return null;
		}
		score += weight;
	}

	for (const phrase of phrases) {
		if (prepared.title === phrase) score += 30;
		else if (prepared.title.includes(phrase)) score += 16;
		else if (prepared.tags.includes(phrase)) score += 12;
		else if (prepared.category.includes(phrase)) score += 8;
		else if (prepared.headings.includes(phrase)) score += 6;
		else if (prepared.excerpt.includes(phrase)) score += 3;
	}

	return score;
}

/**
 * 分类是否命中筛选值。
 *
 * 与 `/category/<slug>/` 页保持一致：选中父分类时要把子分类一起算进来
 * （选中 "Java" 应命中 "Java > JUC"、"Java > Spring" 等）。
 * 旧实现用整串严格相等，导致搜索筛 "Java" 只剩扁平值恰好为 "Java" 的几篇，
 * 与分类页几十篇的口径对不上。
 */
function matchesCategory(docCategory: string, filter: string): boolean {
	if (!filter) return true;
	return (
		docCategory === filter ||
		docCategory.startsWith(filter + CATEGORY_SEPARATOR)
	);
}

/**
 * 标签归并键：NFKC + 小写 + 去首尾空白，与 `tag-utils.ts` 的 `tagKey` 一致。
 * 这里复制实现而不 import：`search-core` 要能在 Node 里被单测直接加载。
 * frontmatter 里 Java / JAVA、MySQL / MYSQL 的写法差异都归到同一个键。
 */
export function tagKey(tag: string): string {
	return tag.trim().normalize("NFKC").toLowerCase();
}

function matchesTag(docTags: readonly string[], filter: string): boolean {
	const key = tagKey(filter);
	return docTags.some((tag) => tagKey(tag) === key);
}

function matchesFilters(doc: SearchDoc, filters: SearchFilters): boolean {
	if (filters.category && !matchesCategory(doc.category, filters.category))
		return false;
	if (filters.tag && !matchesTag(doc.tags ?? [], filters.tag)) return false;
	return true;
}

function mergeRanges(ranges: Array<[number, number]>): Array<[number, number]> {
	if (ranges.length === 0) return [];
	ranges.sort((a, b) => a[0] - b[0]);
	const merged: Array<[number, number]> = [ranges[0]];
	for (let i = 1; i < ranges.length; i++) {
		const current = ranges[i];
		const last = merged[merged.length - 1];
		if (current[0] <= last[1]) {
			last[1] = Math.max(last[1], current[1]);
		} else {
			merged.push([current[0], current[1]]);
		}
	}
	return merged;
}

/**
 * 在原文中找出所有 token 出现的位置并切成交替的片段。
 * 返回纯文本片段 + match 标记，调用方按片段渲染 `<mark>`，不经过 innerHTML。
 */
export function highlightParts(
	source: string,
	tokens: readonly string[],
): HighlightPart[] {
	if (!source) return [];
	const mapped = mapNormalized(source);
	const ranges: Array<[number, number]> = [];

	for (const token of tokens) {
		if (!token) continue;
		let from = 0;
		while (from <= mapped.text.length - token.length) {
			const index = mapped.text.indexOf(token, from);
			if (index < 0) break;
			const start = mapped.map[index];
			const end = mapped.map[index + token.length - 1] + 1;
			ranges.push([start, end]);
			from = index + token.length;
		}
	}

	if (ranges.length === 0) return [{ text: source, match: false }];

	const parts: HighlightPart[] = [];
	let cursor = 0;
	for (const [start, end] of mergeRanges(ranges)) {
		if (start > cursor) {
			parts.push({ text: source.slice(cursor, start), match: false });
		}
		parts.push({ text: source.slice(start, end), match: true });
		cursor = end;
	}
	if (cursor < source.length) {
		parts.push({ text: source.slice(cursor), match: false });
	}
	return parts;
}

function firstMatchIndex(
	mapped: MappedText,
	tokens: readonly string[],
): number {
	let best = -1;
	for (const token of tokens) {
		if (!token) continue;
		const index = mapped.text.indexOf(token);
		if (index >= 0 && (best < 0 || index < best)) best = index;
	}
	return best;
}

function snippetAround(
	source: string,
	tokens: readonly string[],
	matchIndex: number,
	prefix: string,
): HighlightPart[] {
	const mapped = mapNormalized(source);
	const originalIndex = mapped.map[matchIndex] ?? 0;
	let start = Math.max(0, originalIndex - SNIPPET_BEFORE);
	let end = Math.min(source.length, originalIndex + SNIPPET_AFTER);

	// 不要把代理对从中间切开
	if (start > 0 && /[\uDC00-\uDFFF]/.test(source[start])) start--;
	if (end < source.length && /[\uDC00-\uDFFF]/.test(source[end])) end++;

	const text = source.slice(start, end).replace(/\s+/g, " ").trim();
	const parts: HighlightPart[] = [];

	if (prefix) parts.push({ text: prefix, match: false });
	if (start > 0) parts.push({ text: "…", match: false });
	if (text) parts.push(...highlightParts(text, tokens));
	if (end < source.length) parts.push({ text: "…", match: false });

	return parts;
}

function buildSnippet(
	doc: SearchDoc,
	tokens: readonly string[],
): HighlightPart[] {
	if (tokens.length === 0) return [];

	const candidates: Array<{ text: string; prefix: string }> = [];
	if (doc.excerpt) candidates.push({ text: doc.excerpt, prefix: "" });
	if (doc.headings && doc.headings.length > 0) {
		candidates.push({ text: doc.headings.join(" · "), prefix: "小节： " });
	}

	for (const candidate of candidates) {
		const mapped = mapNormalized(candidate.text);
		const index = firstMatchIndex(mapped, tokens);
		if (index >= 0) {
			return snippetAround(candidate.text, tokens, index, candidate.prefix);
		}
	}

	const fallback = doc.excerpt || (doc.headings ?? []).join(" · ");
	if (!fallback) return [];
	const cut =
		fallback.length > FALLBACK_SNIPPET_LENGTH
			? `${fallback.slice(0, FALLBACK_SNIPPET_LENGTH)}…`
			: fallback;
	return highlightParts(cut, tokens);
}

/**
 * 正文摘要：在命中的块里截取关键词附近的文字。
 * 块的边界在构建期就按句子切好了，这里只处理块内的窗口。
 */
export function snippetFromChunks(
	chunks: readonly string[],
	tokens: readonly string[],
): HighlightPart[] {
	if (tokens.length === 0) return [];

	for (const chunk of chunks) {
		const mapped = mapNormalized(chunk);
		const index = firstMatchIndex(mapped, tokens);
		if (index >= 0) return snippetAround(chunk, tokens, index, "");
	}

	// 倒排表说这块命中、但归一化后找不到（极少见的全角/大小写差异），退回块首
	const first = chunks[0];
	if (!first) return [];
	const cut =
		first.length > FALLBACK_SNIPPET_LENGTH
			? `${first.slice(0, FALLBACK_SNIPPET_LENGTH)}…`
			: first;
	return highlightParts(cut, tokens);
}

function readStrings(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return value.filter((item): item is string => typeof item === "string");
}

/**
 * 把 `/posts-index.json` 的响应规整成 `SearchDoc[]`。
 * 索引是构建期产物，字段理论上可控，但客户端仍做一次防御：缺字段的文章直接跳过，
 * 免得一条脏数据让整个搜索面板挂掉。
 */
export function parseSearchIndex(payload: unknown): SearchDoc[] {
	if (!payload || typeof payload !== "object") return [];
	const posts = (payload as { posts?: unknown }).posts;
	if (!Array.isArray(posts)) return [];

	const docs: SearchDoc[] = [];
	for (const [index, raw] of posts.entries()) {
		if (!raw || typeof raw !== "object") continue;
		const post = raw as Record<string, unknown>;
		const title = post.title;
		const slug = post.slug;
		if (typeof title !== "string" || typeof slug !== "string") continue;
		docs.push({
			// 文档号必须取原始下标，不能取 docs.length：跳过的脏条目会让两边错位，
			// 倒排表和正文块都是按这个号取的。
			id: typeof post.id === "number" ? post.id : index,
			title,
			slug,
			url:
				typeof post.url === "string" && post.url ? post.url : `/posts/${slug}/`,
			category: typeof post.category === "string" ? post.category : "",
			tags: readStrings(post.tags),
			published: typeof post.published === "string" ? post.published : "",
			headings: readStrings(post.headings),
			excerpt: typeof post.excerpt === "string" ? post.excerpt : "",
		});
	}
	return docs;
}

/**
 * 索引版本号（构建时间）。
 *
 * 文档号是「按发布时间排序后的数组下标」，加一篇新文章会让它后面的文章整体位移。
 * 所以分片和正文块的 URL 都带上版本号：新构建 = 新 URL，旧缓存不会指向错位的文档；
 * 同一个构建内的请求则能放心长缓存。
 */
export function parseIndexVersion(payload: unknown): string {
	if (!payload || typeof payload !== "object") return "";
	const generatedAt = (payload as { generatedAt?: unknown }).generatedAt;
	if (typeof generatedAt !== "string") return "";
	// 只取数字部分，避免 URL 里出现冒号等字符
	return generatedAt.replace(/[^0-9]/g, "").slice(0, 14);
}

/**
 * 把一条完整分类展开成每一级前缀：
 * "中间件 > Redis" => ["中间件", "中间件 > Redis"]。
 * 用于统计时让父分类累计子分类的篇数，下拉才能提供可选的父级项。
 */
function categoryBuckets(category: string): string[] {
	const parts = category
		.split(CATEGORY_SEPARATOR)
		.map((part) => part.trim())
		.filter(Boolean);
	if (parts.length <= 1) return [category];
	const buckets: string[] = [];
	for (let i = 1; i <= parts.length; i++) {
		buckets.push(parts.slice(0, i).join(CATEGORY_SEPARATOR));
	}
	return buckets;
}

/** 收集分类/标签筛选项，带文章数，按常用程度排序。 */
export function collectFilterOptions(
	docs: readonly SearchDoc[],
): FilterOptions {
	const categories = new Map<string, number>();
	// 归并键 → { count, variants }：Java / JAVA 只占一项，计数合并
	const tagGroups = new Map<
		string,
		{ count: number; variants: Map<string, number> }
	>();

	for (const doc of docs) {
		if (doc.category) {
			// 展开层级：父分类的计数包含所有子分类，口径与 `/category/<slug>/` 一致
			for (const bucket of categoryBuckets(doc.category)) {
				categories.set(bucket, (categories.get(bucket) ?? 0) + 1);
			}
		}
		// 同一篇文章里重复的同一标签只算一次，与标签页计数口径一致
		const seen = new Set<string>();
		for (const raw of doc.tags ?? []) {
			const tag = raw.trim();
			if (!tag) continue;
			const key = tagKey(tag);
			if (seen.has(key)) continue;
			seen.add(key);
			const group = tagGroups.get(key) ?? { count: 0, variants: new Map() };
			group.count++;
			group.variants.set(tag, (group.variants.get(tag) ?? 0) + 1);
			tagGroups.set(key, group);
		}
	}

	const toOptions = (map: Map<string, number>): FilterOption[] =>
		[...map.entries()]
			.map(([value, count]) => ({ value, count }))
			.sort(
				(a, b) => b.count - a.count || a.value.localeCompare(b.value, "zh-CN"),
			);

	// 展示名取出现次数最多的写法；筛选时用归并键比较，不受大小写影响
	const tags: FilterOption[] = [...tagGroups.values()]
		.map((group) => ({
			value: [...group.variants.entries()].sort(
				(a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh-CN"),
			)[0][0],
			count: group.count,
		}))
		.sort(
			(a, b) => b.count - a.count || a.value.localeCompare(b.value, "zh-CN"),
		);

	return { categories: toOptions(categories), tags };
}

/**
 * 全文检索：元信息字段 + 分片倒排表一起打分。
 *
 * 倒排表里的块号只用来定位摘要，不会因为正文里出现次数多就把标题命中挤下去：
 * 标题/标签/分类/小节这些「人写的」字段权重仍然最高，正文命中按块数封顶后计入。
 *
 * AND 语义：每个查询词都得有下落（元信息字段或正文块命中）。
 */
export function rankFullText(
	docs: readonly SearchDoc[],
	query: string,
	postings: QueryPostings,
	options: SearchOptions = {},
): SearchResponse {
	const { category, tag, limit = 30 } = options;
	const tokens = tokenize(query);
	const phrases = extractPhrases(query);
	const highlights = highlightTokens(query);
	if (tokens.length === 0) return { hits: [], total: 0 };

	const filtered = docs.filter((doc) => matchesFilters(doc, { category, tag }));

	const scored: Array<{
		doc: SearchDoc;
		score: number;
		chunks: number[];
		metadataMatched: boolean;
	}> = [];

	for (const doc of filtered) {
		const prepared = prepare(doc);
		let score = 0;
		let metadataMatched = false;
		// 块号 -> 命中的关键词数，用于挑最像样的那块做摘要
		const chunkVotes = new Map<number, number>();

		let allTokensHit = true;
		for (const token of tokens) {
			let weight = 0;
			if (prepared.title.includes(token)) {
				weight = WEIGHT_TITLE;
				if (prepared.title.startsWith(token)) weight += 3;
			} else if (prepared.tags.includes(token)) {
				weight = WEIGHT_TAGS;
			} else if (prepared.category.includes(token)) {
				weight = WEIGHT_CATEGORY;
			} else if (prepared.headings.includes(token)) {
				weight = WEIGHT_HEADINGS;
			} else if (prepared.slug.includes(token)) {
				weight = WEIGHT_SLUG;
			} else if (prepared.excerpt.includes(token)) {
				weight = WEIGHT_EXCERPT;
			}

			// 元信息命中：摘要可以直接用首段/小节标题，不必再拉正文块
			if (weight > 0) metadataMatched = true;

			const chunks = postings.get(token)?.get(doc.id) ?? [];
			if (chunks.length > 0) {
				for (const chunk of chunks) {
					chunkVotes.set(chunk, (chunkVotes.get(chunk) ?? 0) + 1);
				}
				// 正文命中：基础分 + 覆盖的块数，封顶避免长文霸榜
				weight = Math.max(weight, WEIGHT_BODY + Math.min(chunks.length, 4));
			} else if (weight === 0) {
				allTokensHit = false;
				break;
			}

			score += weight;
		}

		if (!allTokensHit) continue;

		for (const phrase of phrases) {
			if (prepared.title === phrase) score += 30;
			else if (prepared.title.includes(phrase)) score += 16;
			else if (prepared.tags.includes(phrase)) score += 12;
			else if (prepared.category.includes(phrase)) score += 8;
			else if (prepared.headings.includes(phrase)) score += 6;
			else if (prepared.excerpt.includes(phrase)) score += 3;
		}

		// 同时命中越多关键词的块越靠前，其次才是命中次数
		const chunks = [...chunkVotes.entries()]
			.sort((a, b) => b[1] - a[1] || a[0] - b[0])
			.map(([chunk]) => chunk);

		scored.push({ doc, score, chunks, metadataMatched });
	}

	scored.sort(
		(a, b) =>
			b.score - a.score ||
			(b.doc.published ?? "").localeCompare(a.doc.published ?? ""),
	);

	return {
		hits: scored
			.slice(0, limit)
			.map(({ doc, score, chunks, metadataMatched }) => ({
				doc,
				score,
				// 只有元信息字段命中时才先用短摘要；纯正文命中把摘要留给正文块，
				// 否则用户看到的是首段，而关键词可能在第 5 块。
				titleParts: highlightParts(doc.title, highlights),
				snippet: metadataMatched ? buildSnippet(doc, highlights) : [],
				chunks,
			})),
		total: scored.length,
	};
}

/**
 * 元信息检索（不依赖分片索引）。
 *
 * - 有查询词：token AND 匹配，按相关度排序，命中条数写入 `total`；
 * - 只有筛选条件：按发布时间倒序返回筛选结果；
 * - 查询词和筛选条件都没有：返回空结果，避免面板一打开就铺满全部文章。
 *
 * 分片拉取失败、或用户刚输入还没拿到正文倒排表时用它兜底。
 */
export function searchDocs(
	docs: readonly SearchDoc[],
	query: string,
	options: SearchOptions = {},
): SearchResponse {
	const { category, tag, limit = 30 } = options;
	const filters: SearchFilters = { category, tag };
	const hasQuery = normalizeText(query).trim().length > 0;
	const tokens = tokenize(query);
	const phrases = extractPhrases(query);
	const highlights = highlightTokens(query);

	if (hasQuery && tokens.length === 0) {
		return { hits: [], total: 0 };
	}

	const filtered = docs.filter((doc) => matchesFilters(doc, filters));
	const hasFilters = Boolean(category || tag);

	if (!hasQuery) {
		if (!hasFilters) return { hits: [], total: 0 };
		return {
			hits: filtered
				.slice()
				.sort((a, b) => (b.published ?? "").localeCompare(a.published ?? ""))
				.slice(0, limit)
				.map((doc) => ({
					doc,
					score: 0,
					titleParts: [{ text: doc.title, match: false }],
					snippet: highlightParts(doc.excerpt, []),
				})),
			total: filtered.length,
		};
	}

	const scored: Array<{ doc: SearchDoc; score: number }> = [];
	for (const doc of filtered) {
		const score = scoreDoc(prepare(doc), tokens, phrases);
		if (score !== null) scored.push({ doc, score });
	}

	scored.sort(
		(a, b) =>
			b.score - a.score ||
			(b.doc.published ?? "").localeCompare(a.doc.published ?? ""),
	);

	return {
		hits: scored.slice(0, limit).map(({ doc, score }) => ({
			doc,
			score,
			titleParts: highlightParts(doc.title, highlights),
			snippet: buildSnippet(doc, highlights),
		})),
		total: scored.length,
	};
}

// ---- 功能 / 页面直达 -------------------------------------------------------

/**
 * 页面匹配的打分权重：名称完全相等最高，其次别名完全相等、前缀、包含；
 * 路径只做兜底匹配（如直接搜 `/notes`），权重最低。
 * 查询有多个词时按 AND 组合：每个词都必须命中名称、某条别名或路径。
 */
const PAGE_WEIGHT_NAME_EXACT = 100;
const PAGE_WEIGHT_ALIAS_EXACT = 80;
const PAGE_WEIGHT_NAME_PREFIX = 60;
const PAGE_WEIGHT_ALIAS_PREFIX = 50;
const PAGE_WEIGHT_NAME_INCLUDES = 40;
const PAGE_WEIGHT_ALIAS_INCLUDES = 30;
const PAGE_WEIGHT_PATH_INCLUDES = 15;
/** 名称命中的附加分：同样命中时优先展示页面本身，而不是只靠英文别名命中的页面。 */
const PAGE_BONUS_NAME = 5;

export interface SitePage {
	/** 稳定标识，同时作为列表 key。 */
	id: string;
	/** 展示名，用于匹配与展示。 */
	name: string;
	/** 站内路径。 */
	url: string;
	/** 结果里的一行简介，不参与匹配。 */
	description: string;
	/** Iconify 图标名。 */
	icon: string;
	/** 导航分组，仅作元信息。 */
	group: string;
	/** 搜索别名：英文名、简称、中文同义词等，不区分大小写。 */
	aliases: readonly string[];
}

export interface SitePageHit {
	page: SitePage;
	score: number;
	/** 页面名按关键词高亮的片段。 */
	titleParts: HighlightPart[];
	/** 命中的别名（用于展示「别名：xxx」），没有则为空。 */
	matchedAlias: string;
}

export interface SitePageSearchResponse {
	hits: SitePageHit[];
	total: number;
}

export interface SitePageSearchOptions {
	/** 最多返回多少条，默认 20；`total` 仍是命中的总页数。 */
	limit?: number;
}

interface PreparedPage {
	page: SitePage;
	name: string;
	aliases: string[];
	path: string;
}

const preparedPageCache = new WeakMap<SitePage, PreparedPage>();

function preparePage(page: SitePage): PreparedPage {
	const cached = preparedPageCache.get(page);
	if (cached) return cached;
	const prepared: PreparedPage = {
		page,
		name: normalizeText(page.name ?? ""),
		aliases: (page.aliases ?? []).map((alias) => normalizeText(alias)),
		path: normalizeText(page.url ?? ""),
	};
	preparedPageCache.set(page, prepared);
	return prepared;
}

/** 计算 token 在一个文本字段里的命中权重：完全相等 > 前缀 > 包含。 */
function matchFieldWeight(
	field: string,
	token: string,
	exactWeight: number,
	prefixWeight: number,
	includesWeight: number,
): number {
	if (!field || !token) return 0;
	if (field === token) return exactWeight;
	if (field.startsWith(token)) return prefixWeight;
	if (field.includes(token)) return includesWeight;
	return 0;
}

/**
 * 页面检索：按名称 / 别名 / 路径匹配站内功能页面。
 *
 * 与文章检索共用 `tokenize` 的切词口径：
 * - 英文按整词且不区分大小写（`notes` / `NOTES` 都能命中）；
 * - 中文长度 >= 3 时切成 bigram 并对名称 / 别名做子串匹配，
 *   所以「碎碎」能命中「碎碎念」、「关于」能命中「关于我」；
 * - 每个 token 都必须命中字段（AND），查询为空或只有标点时返回空结果，
 *   不会把无关页面带出来。
 *
 * 别名只用于匹配，高亮只作用在 `name` 上；如果名称没命中而别名命中了，
 * 返回的 `matchedAlias` 让组件补充展示「别名：notes」，让用户明白为什么命中。
 */
export function searchSitePages(
	pages: readonly SitePage[],
	query: string,
	options: SitePageSearchOptions = {},
): SitePageSearchResponse {
	const { limit = 20 } = options;
	const normalized = normalizeText(query).trim();
	if (!normalized) return { hits: [], total: 0 };

	const tokens = tokenize(query);
	if (tokens.length === 0) return { hits: [], total: 0 };
	const highlights = highlightTokens(query);

	const scored: SitePageHit[] = [];
	for (const page of pages) {
		if (!page || typeof page.name !== "string" || typeof page.url !== "string")
			continue;
		const prepared = preparePage(page);
		let score = 0;
		let matchedAlias = "";
		let nameMatched = false;

		for (const token of tokens) {
			const nameWeight = matchFieldWeight(
				prepared.name,
				token,
				PAGE_WEIGHT_NAME_EXACT,
				PAGE_WEIGHT_NAME_PREFIX,
				PAGE_WEIGHT_NAME_INCLUDES,
			);
			let weight = nameWeight;
			if (weight > 0) nameMatched = true;

			// 别名命中：取最高分的那条，便于展示命中的别名
			let aliasWeight = 0;
			let aliasText = "";
			for (const alias of prepared.aliases) {
				const current = matchFieldWeight(
					alias,
					token,
					PAGE_WEIGHT_ALIAS_EXACT,
					PAGE_WEIGHT_ALIAS_PREFIX,
					PAGE_WEIGHT_ALIAS_INCLUDES,
				);
				if (current > aliasWeight) {
					aliasWeight = current;
					aliasText = alias;
				}
			}
			if (aliasWeight > 0) {
				weight = Math.max(weight, aliasWeight);
				// 只记录名称没命中时的别名，避免「名称命中却展示别名」的困惑
				if (!nameMatched && !matchedAlias) {
					matchedAlias = aliasText;
				}
			}

			// 路径兜底：允许直接搜 /notes、/chat
			if (weight === 0 && prepared.path.includes(token)) {
				weight = PAGE_WEIGHT_PATH_INCLUDES;
			}

			if (weight === 0) {
				score = -1;
				break;
			}
			score += weight;
		}
		if (score < 0) continue;
		if (nameMatched) score += PAGE_BONUS_NAME;

		scored.push({
			page,
			score,
			titleParts: highlightParts(page.name, highlights),
			matchedAlias,
		});
	}

	// 稳定排序：同分时保持目录定义顺序（首页 / 归档在前），不依赖 localeCompare
	scored.sort((a, b) => b.score - a.score);

	return {
		hits: scored.slice(0, limit),
		total: scored.length,
	};
}

// ---- 统一可选列表（页面结果 + 文章结果） ---------------------------------

export type SearchResultEntry =
	| { kind: "page"; page: SitePageHit }
	| { kind: "post"; hit: SearchHit };

export interface SearchResultSummary {
	/** 状态行文案。 */
	text: string;
	pageCount: number;
	postCount: number;
	total: number;
}

/**
 * 把页面结果与文章结果平铺成统一的可选列表，顺序为「页面在前、文章在后」。
 *
 * 组件里的 `activeIndex` 直接指向这个数组的下标：
 * ↑↓ 在两者之间无缝移动，Enter 取对应条目的地址打开。
 * 文章结果的 DOM id 用 `postOffset + index` 保持稳定。
 */
export function buildSearchResultEntries(
	pageHits: readonly SitePageHit[],
	postHits: readonly SearchHit[],
): SearchResultEntry[] {
	const entries: SearchResultEntry[] = [];
	for (const page of pageHits) entries.push({ kind: "page", page });
	for (const hit of postHits) entries.push({ kind: "post", hit });
	return entries;
}

/** 平铺列表里某一项的跳转地址。 */
export function entryTarget(entry: SearchResultEntry | undefined): string {
	if (!entry) return "";
	return entry.kind === "page" ? entry.page.page.url : entry.hit.doc.url;
}

/**
 * 根据命中数量生成状态行文案，避免「只有页面命中却提示没有文章」的误导。
 * - 页面和文章都命中：「页面 1 · 文章 2」
 * - 只有页面命中：「找到 1 个功能页面」
 * - 只有文章命中：「共 2 篇」/「共 3 篇，显示前 20 篇」
 * - 都没有：「没有找到匹配的文章或页面」
 */
export function formatSearchStatus(
	pageTotal: number,
	postTotal: number,
	shownPosts: number,
): SearchResultSummary {
	const pages = Math.max(0, pageTotal);
	const posts = Math.max(0, postTotal);
	const total = pages + posts;
	let text: string;
	if (pages > 0 && posts > 0) {
		text = `页面 ${pages} · 文章 ${posts}`;
		if (shownPosts > 0 && posts > shownPosts) {
			text += `，显示前 ${shownPosts} 篇文章`;
		}
	} else if (pages > 0) {
		text = `找到 ${pages} 个功能页面`;
	} else if (posts > 0) {
		text =
			shownPosts > 0 && posts > shownPosts
				? `共 ${posts} 篇，显示前 ${shownPosts} 篇`
				: `共 ${posts} 篇`;
	} else {
		text = "没有找到匹配的文章或页面";
	}
	return { text, pageCount: pages, postCount: posts, total };
}
