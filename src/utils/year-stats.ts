import type { CollectionEntry } from "astro:content";
import { getPostCategories } from "./category-utils";
import { getSortedPosts } from "./content-utils";
import { isSealed, noteHeading, sealedNoteHeading } from "./personal-core";
import { getSortedNotes } from "./personal-utils";
import { getPostTags } from "./tag-utils";
import {
	type YearNoteStat,
	type YearPostStat,
	type YearReport,
	buildYearReports as aggregateYearReports,
	normalizeTags,
} from "./year-core";

export type {
	YearBusiestDay,
	YearComparison,
	YearCount,
	YearHighlight,
	YearHourStat,
	YearMonthStat,
	YearNoteStat,
	YearPostStat,
	YearReport,
	YearSourceCount,
	YearTagCount,
	YearWeekdayStat,
} from "./year-core";

async function toPostStat(
	entry: CollectionEntry<"posts">,
): Promise<YearPostStat> {
	// words / minutes 由 remark-reading-time 在构建期写进 frontmatter，
	// 和文章卡片、详情页显示的是同一份数字。
	const { remarkPluginFrontmatter } = await entry.render();
	return {
		slug: entry.slug,
		title: entry.data.title,
		published: new Date(entry.data.published),
		words: Number(remarkPluginFrontmatter.words) || 0,
		minutes: Number(remarkPluginFrontmatter.minutes) || 0,
		tags: getPostTags(entry),
		categories: getPostCategories(entry),
	};
}

async function toNoteStat(
	entry: CollectionEntry<"notes">,
	now: Date,
): Promise<YearNoteStat> {
	// remark-reading-time 同样会作用在 notes 集合上，字数口径与文章一致：
	// 中文按字、英文按词，来自同一份渲染后的正文。
	const { remarkPluginFrontmatter } = await entry.render();
	const published = new Date(entry.data.published);
	const unlockAt = entry.data.unlockAt ? new Date(entry.data.unlockAt) : null;
	const sealed = isSealed(unlockAt, now);
	return {
		slug: entry.slug,
		// 封存中的时间胶囊只替换成统一的封存标题，不把原标题或正文带进年报
		title:
			sealed && unlockAt
				? sealedNoteHeading(unlockAt)
				: noteHeading({
						title: entry.data.title,
						published,
						body: entry.body,
					}),
		published,
		words: Number(remarkPluginFrontmatter.words) || 0,
		// 封存中的胶囊不参与 TOP 标签，避免提前泄露它写了什么话题
		tags: sealed ? [] : normalizeTags(entry.data.tags ?? []),
		sealed,
		unlockAt,
	};
}

/**
 * 把文章和碎碎念聚合成年度报告。
 * 传入的 entries 应已按生产可见性过滤（getSortedPosts / getSortedNotes 会排除草稿）。
 */
export async function buildYearReports(
	posts: CollectionEntry<"posts">[],
	notes: CollectionEntry<"notes">[] = [],
	now: Date = new Date(),
): Promise<YearReport[]> {
	const [postStats, noteStats] = await Promise.all([
		Promise.all(posts.map((post) => toPostStat(post))),
		Promise.all(notes.map((note) => toNoteStat(note, now))),
	]);
	return aggregateYearReports({ posts: postStats, notes: noteStats });
}

let cache: Promise<YearReport[]> | null = null;

async function loadYearReports(): Promise<YearReport[]> {
	const [posts, notes] = await Promise.all([
		getSortedPosts(),
		getSortedNotes(),
	]);
	return buildYearReports(posts, notes);
}

/** 年报数据入口。生产构建下多个页面共用一个 Promise，避免重复渲染全部文章与碎碎念。 */
export async function getYearReports(): Promise<YearReport[]> {
	if (!import.meta.env.PROD) {
		// dev 下不缓存，改完文章或碎碎念刷新就能看到新数据
		return loadYearReports();
	}
	if (!cache) {
		cache = loadYearReports();
	}
	return cache;
}

export function formatNumber(value: number): string {
	return value.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** 字数的口语化写法，超过一万就换成「x.x 万字」 */
export function formatWords(value: number): string {
	if (value < 10000) return `${formatNumber(value)} 字`;
	return `${(value / 10000).toFixed(1)} 万字`;
}

export function formatDuration(totalMinutes: number): string {
	const hours = Math.floor(totalMinutes / 60);
	const minutes = totalMinutes % 60;
	if (hours === 0) return `${minutes} 分钟`;
	if (minutes === 0) return `${hours} 小时`;
	return `${hours} 小时 ${minutes} 分钟`;
}
