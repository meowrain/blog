/**
 * 年度报告纯聚合：不依赖 astro:content，方便在 Node 里直接跑单元测试。
 * 集合读取、渲染取字数与时间胶囊判定放在 year-stats.ts，这里只负责按年归并、计数和连续性计算。
 *
 * 日期口径：
 * - 文章沿用归档页 / 写作热力图的本地时间口径（getFullYear / getMonth / ...）；
 * - 碎碎念沿用 `/notes/` 页面的 UTC 口径（frontmatter 里不带时区的时间按 UTC 解析与显示）。
 * 两边都先换算成「公历日期 + 小时 + 周几 + 日序号」再进入聚合，
 * 年份、月份、活跃天数和连续天数在同一个日序号空间里合并。
 */

export interface YearDateParts {
	year: number;
	/** 1-12 */
	month: number;
	hour: number;
	/** 0（周日）到 6（周六） */
	weekday: number;
	/** 公历日序号，用来判断相邻两天 */
	dayIndex: number;
}

export interface YearCount {
	name: string;
	count: number;
}

/** 合并口径的计数，同时保留文章 / 碎碎念各自的拆分 */
export interface YearSourceCount {
	count: number;
	postCount: number;
	noteCount: number;
}

export interface YearMonthStat extends YearSourceCount {
	month: number;
}

export interface YearHourStat extends YearSourceCount {
	hour: number;
}

export interface YearWeekdayStat extends YearSourceCount {
	weekday: number;
}

export interface YearTagCount extends YearSourceCount {
	name: string;
}

export interface YearBusiestDay extends YearSourceCount {
	/** 归一化到 UTC 零点的公历日期，展示时按 UTC 取月日 */
	date: Date;
}

/** 单篇文章在年报里的样子 */
export interface YearPostStat {
	slug: string;
	title: string;
	published: Date;
	words: number;
	minutes: number;
	tags: string[];
	categories: string[];
}

/** 单条碎碎念在年报里的样子 */
export interface YearNoteStat {
	slug: string;
	/** 展示用标题；封存中的时间胶囊已经替换成「封存中的时间胶囊 · 解锁时间」 */
	title: string;
	published: Date;
	words: number;
	tags: string[];
	/** 是否仍是封存中的时间胶囊：只计入条数、字数和日期分布，不展示标题、正文和标签 */
	sealed: boolean;
	unlockAt: Date | null;
}

export interface YearHighlight {
	longest: YearPostStat | null;
	shortest: YearPostStat | null;
	first: YearPostStat | null;
	last: YearPostStat | null;
	busiestDay: YearBusiestDay | null;
}

export interface YearComparison {
	year: number;
	postCount: number;
	words: number;
	postDelta: number;
	wordDelta: number;
}

export interface YearReport {
	year: number;
	/** 文章口径：只统计文章，不含碎碎念 */
	postCount: number;
	words: number;
	minutes: number;
	averageWords: number;
	/** 碎碎念口径：单独成组，不混入文章的字数 / 阅读时长 */
	noteCount: number;
	noteWords: number;
	/** 记下碎碎念的天数 */
	noteDays: number;
	/** 其中仍是封存中的时间胶囊条数（计入条数与字数） */
	sealedNoteCount: number;
	/** 文章 + 碎碎念合并后的互动指标 */
	activeDays: number;
	longestStreak: number;
	months: YearMonthStat[];
	hours: YearHourStat[];
	weekdays: YearWeekdayStat[];
	topTags: YearTagCount[];
	/** 分类是文章专属，碎碎念没有分类 */
	categories: YearCount[];
	posts: YearPostStat[];
	notes: YearNoteStat[];
	highlight: YearHighlight;
	comparison: YearComparison | null;
}

export interface YearReportInput {
	posts: YearPostStat[];
	notes: YearNoteStat[];
}

const DAY_MS = 86_400_000;

/** 本地时间口径的日期拆分（文章沿用） */
export function localDateParts(date: Date): YearDateParts {
	const year = date.getFullYear();
	const month = date.getMonth() + 1;
	const day = date.getDate();
	return {
		year,
		month,
		hour: date.getHours(),
		weekday: date.getDay(),
		dayIndex: Math.floor(Date.UTC(year, month - 1, day) / DAY_MS),
	};
}

/** UTC 口径的日期拆分（碎碎念沿用，和 `/notes/` 页面显示一致） */
export function utcDateParts(date: Date): YearDateParts {
	const year = date.getUTCFullYear();
	const month = date.getUTCMonth() + 1;
	const day = date.getUTCDate();
	return {
		year,
		month,
		hour: date.getUTCHours(),
		weekday: date.getUTCDay(),
		dayIndex: Math.floor(Date.UTC(year, month - 1, day) / DAY_MS),
	};
}

/** 把公历日序号还原成 UTC 零点的 Date，够组件取月日展示 */
export function dateFromDayIndex(dayIndex: number): Date {
	return new Date(dayIndex * DAY_MS);
}

/**
 * 标签归并键：NFKC + 小写 + 去首尾空白。
 * 与 tag-utils 的 tagKey、search-core 的 tagKey 保持一致；这里不 import
 * tag-utils，是为了让 year-core 不依赖 astro:content，能在 Node 里直接测。
 */
export function tagKey(tag: string): string {
	return tag.trim().normalize("NFKC").toLowerCase();
}

/** 去空、按归并键去重；有重复写法时保留先出现的那个。 */
export function normalizeTags(tags: readonly string[]): string[] {
	const seen = new Set<string>();
	const result: string[] = [];
	for (const raw of tags) {
		const tag = raw.trim();
		if (!tag) continue;
		const key = tagKey(tag);
		if (seen.has(key)) continue;
		seen.add(key);
		result.push(tag);
	}
	return result;
}

function countNames(names: string[]): YearCount[] {
	const counter = new Map<string, number>();
	for (const name of names) {
		counter.set(name, (counter.get(name) ?? 0) + 1);
	}
	return [...counter.entries()]
		.map(([name, count]) => ({ name, count }))
		.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "zh"));
}

interface TagGroup {
	variants: Map<string, { postCount: number; noteCount: number }>;
	postCount: number;
	noteCount: number;
}

/**
 * 标签计数：按归并键合并大小写/全角差异（Java 与 JAVA、MySQL 与 MYSQL），
 * 文章和碎碎念一起计数，同时按来源拆出 postCount / noteCount。
 * 展示名取出现次数最多的写法，和标签页、搜索筛选项口径一致。
 */
function countTags(
	postTagLists: string[][],
	noteTagLists: string[][],
): YearTagCount[] {
	const groups = new Map<string, TagGroup>();

	const add = (tagLists: string[][], source: "post" | "note") => {
		for (const tags of tagLists) {
			const seen = new Set<string>();
			for (const raw of tags) {
				const tag = raw.trim();
				if (!tag) continue;
				const key = tagKey(tag);
				if (seen.has(key)) continue;
				seen.add(key);
				const group = groups.get(key) ?? {
					variants: new Map(),
					postCount: 0,
					noteCount: 0,
				};
				const variant = group.variants.get(tag) ?? {
					postCount: 0,
					noteCount: 0,
				};
				if (source === "post") {
					variant.postCount += 1;
					group.postCount += 1;
				} else {
					variant.noteCount += 1;
					group.noteCount += 1;
				}
				group.variants.set(tag, variant);
				groups.set(key, group);
			}
		}
	};

	add(postTagLists, "post");
	add(noteTagLists, "note");

	return [...groups.values()]
		.map((group) => {
			const [name] = [...group.variants.entries()].sort((a, b) => {
				const totalA = a[1].postCount + a[1].noteCount;
				const totalB = b[1].postCount + b[1].noteCount;
				if (totalB !== totalA) return totalB - totalA;
				// 同一写法出现次数相同（各一次）时保持先出现的写法，
				// 不再按字典序把 Java 让给小写的 java
				if (a[1].postCount !== b[1].postCount) {
					return b[1].postCount - a[1].postCount;
				}
				return 0;
			})[0];
			return {
				name,
				count: group.postCount + group.noteCount,
				postCount: group.postCount,
				noteCount: group.noteCount,
			};
		})
		.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "zh"));
}

function longestStreakOf(dayIndexes: number[]): number {
	const unique = [...new Set(dayIndexes)].sort((a, b) => a - b);
	let best = 0;
	let current = 0;
	let previous: number | null = null;
	for (const index of unique) {
		current = previous !== null && index - previous === 1 ? current + 1 : 1;
		best = Math.max(best, current);
		previous = index;
	}
	return best;
}

function buildYearReport(
	year: number,
	postList: YearPostStat[],
	noteList: YearNoteStat[],
): YearReport {
	const posts = [...postList].sort(
		(a, b) => a.published.getTime() - b.published.getTime(),
	);
	const notes = [...noteList].sort(
		(a, b) => a.published.getTime() - b.published.getTime(),
	);

	const words = posts.reduce((sum, post) => sum + post.words, 0);
	const minutes = posts.reduce((sum, post) => sum + post.minutes, 0);
	const noteWords = notes.reduce((sum, note) => sum + note.words, 0);

	const months: YearMonthStat[] = Array.from({ length: 12 }, (_, i) => ({
		month: i + 1,
		count: 0,
		postCount: 0,
		noteCount: 0,
	}));
	const hours: YearHourStat[] = Array.from({ length: 24 }, (_, i) => ({
		hour: i,
		count: 0,
		postCount: 0,
		noteCount: 0,
	}));
	const weekdays: YearWeekdayStat[] = Array.from({ length: 7 }, (_, i) => ({
		weekday: i,
		count: 0,
		postCount: 0,
		noteCount: 0,
	}));
	const days = new Map<number, YearBusiestDay>();
	const noteDays = new Set<number>();

	const addEntry = (
		parts: YearDateParts,
		source: "post" | "note",
		date: Date,
	) => {
		const month = months[parts.month - 1];
		const hour = hours[parts.hour];
		const weekday = weekdays[parts.weekday];
		month.count += 1;
		hour.count += 1;
		weekday.count += 1;
		if (source === "post") {
			month.postCount += 1;
			hour.postCount += 1;
			weekday.postCount += 1;
		} else {
			month.noteCount += 1;
			hour.noteCount += 1;
			weekday.noteCount += 1;
			noteDays.add(parts.dayIndex);
		}

		const day = days.get(parts.dayIndex);
		if (day) {
			day.count += 1;
			if (source === "post") day.postCount += 1;
			else day.noteCount += 1;
		} else {
			days.set(parts.dayIndex, {
				date,
				count: 1,
				postCount: source === "post" ? 1 : 0,
				noteCount: source === "note" ? 1 : 0,
			});
		}
	};

	for (const post of posts) {
		addEntry(localDateParts(post.published), "post", post.published);
	}
	for (const note of notes) {
		addEntry(utcDateParts(note.published), "note", note.published);
	}

	let busiestDay: YearBusiestDay | null = null;
	for (const day of days.values()) {
		if (
			busiestDay === null ||
			day.count > busiestDay.count ||
			(day.count === busiestDay.count && day.date < busiestDay.date)
		) {
			busiestDay = day;
		}
	}

	// 纯图文章（reading-time 算不出字）不参与「最长/最短」，免得「最短的一篇」是 0 字
	const byWords = [...posts]
		.filter((post) => post.words > 0)
		.sort((a, b) => b.words - a.words);

	return {
		year,
		postCount: posts.length,
		words,
		minutes,
		averageWords: posts.length > 0 ? Math.round(words / posts.length) : 0,
		noteCount: notes.length,
		noteWords,
		noteDays: noteDays.size,
		sealedNoteCount: notes.filter((note) => note.sealed).length,
		activeDays: days.size,
		longestStreak: longestStreakOf([...days.keys()]),
		months,
		hours,
		weekdays,
		topTags: countTags(
			posts.map((post) => post.tags),
			notes.map((note) => note.tags),
		),
		categories: countNames(posts.flatMap((post) => post.categories)),
		posts: [...posts].reverse(),
		notes: [...notes].reverse(),
		highlight: {
			longest: byWords[0] ?? null,
			shortest: byWords.length > 1 ? byWords[byWords.length - 1] : null,
			first: posts[0] ?? null,
			last: posts.length > 1 ? posts[posts.length - 1] : null,
			busiestDay,
		},
		comparison: null,
	};
}

/**
 * 把文章与碎碎念聚合成按年份倒序的年度报告。
 * 文章年份取 published 的本地时间年份，碎碎念取 UTC 年份（与 `/notes/` 一致）；
 * 只要某年有文章或碎碎念就生成报告。
 */
export function buildYearReports(input: YearReportInput): YearReport[] {
	const byYear = new Map<
		number,
		{ posts: YearPostStat[]; notes: YearNoteStat[] }
	>();
	const bucketOf = (year: number) => {
		const bucket = byYear.get(year) ?? { posts: [], notes: [] };
		byYear.set(year, bucket);
		return bucket;
	};

	for (const post of input.posts) {
		bucketOf(localDateParts(post.published).year).posts.push(post);
	}
	for (const note of input.notes) {
		bucketOf(utcDateParts(note.published).year).notes.push(note);
	}

	const reports = [...byYear.entries()]
		.map(([year, bucket]) => buildYearReport(year, bucket.posts, bucket.notes))
		.sort((a, b) => b.year - a.year);

	const lookup = new Map(reports.map((report) => [report.year, report]));
	for (const report of reports) {
		const previous = lookup.get(report.year - 1);
		if (!previous) continue;
		report.comparison = {
			year: previous.year,
			postCount: previous.postCount,
			words: previous.words,
			postDelta: report.postCount - previous.postCount,
			wordDelta: report.words - previous.words,
		};
	}

	return reports;
}
