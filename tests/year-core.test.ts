import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	type YearNoteStat,
	type YearPostStat,
	buildYearReports,
	dateFromDayIndex,
	localDateParts,
	normalizeTags,
	utcDateParts,
} from "../src/utils/year-core.ts";

/** 文章用本地时间构造，测试在任意 TZ 下都能得到同样的年月日 */
function post(
	overrides: Partial<YearPostStat> & { published: Date },
): YearPostStat {
	return {
		slug: "post",
		title: "文章",
		words: 100,
		minutes: 1,
		tags: [],
		categories: [],
		...overrides,
	};
}

/** 碎碎念按 frontmatter 的 UTC 字面值构造 */
function note(
	overrides: Partial<YearNoteStat> & { published: Date },
): YearNoteStat {
	return {
		slug: "note",
		title: "碎碎念",
		words: 20,
		tags: [],
		sealed: false,
		unlockAt: null,
		...overrides,
	};
}

describe("localDateParts / utcDateParts", () => {
	it("同一时刻的本地拆分与 UTC 拆分互不影响", () => {
		const at = new Date(Date.UTC(2026, 7, 30, 16, 40));
		const utc = utcDateParts(at);
		assert.deepEqual(
			{
				year: utc.year,
				month: utc.month,
				hour: utc.hour,
				weekday: utc.weekday,
			},
			{ year: 2026, month: 8, hour: 16, weekday: 0 },
		);
		const local = localDateParts(new Date(2026, 7, 30, 16, 40));
		assert.deepEqual(
			{
				year: local.year,
				month: local.month,
				hour: local.hour,
				weekday: local.weekday,
			},
			{ year: 2026, month: 8, hour: 16, weekday: 0 },
		);
	});

	it("日序号在 UTC 零点和本地零点之间保持一致", () => {
		const a = localDateParts(new Date(2026, 7, 30));
		const b = utcDateParts(new Date("2026-08-30T00:00:00Z"));
		assert.equal(a.dayIndex, b.dayIndex);
		assert.equal(
			dateFromDayIndex(a.dayIndex).toISOString(),
			"2026-08-30T00:00:00.000Z",
		);
	});
});

describe("normalizeTags", () => {
	it("去空、按 NFKC + 小写归并，保留先出现的写法", () => {
		assert.deepEqual(normalizeTags([" Java ", "JAVA", "java", "", "MySQL"]), [
			"Java",
			"MySQL",
		]);
	});
});

describe("buildYearReports", () => {
	it("文章按本地年份、碎碎念按 UTC 年份归属；有碎碎念的年份也会生成报告", () => {
		const reports = buildYearReports({
			posts: [
				post({
					published: new Date(2026, 0, 5, 22, 30),
					words: 300,
					minutes: 2,
				}),
			],
			notes: [
				// UTC 2025-12-31 23:30，按 /notes/ 的 UTC 口径属于 2025 年
				note({ slug: "n1", published: new Date("2025-12-31T23:30:00Z") }),
				// 2026 年内
				note({ slug: "n2", published: new Date("2026-03-01T08:00:00Z") }),
			],
		});
		assert.deepEqual(
			reports.map((r) => r.year),
			[2026, 2025],
		);
		const y2026 = reports[0];
		assert.equal(y2026.postCount, 1);
		assert.equal(y2026.words, 300);
		assert.equal(y2026.noteCount, 1);
		assert.equal(y2026.noteWords, 20);
		// 2025 只有碎碎念，文章口径全部为 0
		const y2025 = reports[1];
		assert.equal(y2025.postCount, 0);
		assert.equal(y2025.words, 0);
		assert.equal(y2025.noteCount, 1);
		assert.equal(y2025.noteWords, 20);
		// 上一年没有文章，同比也只比较文章数/字数
		assert.equal(y2026.comparison?.year, 2025);
		assert.equal(y2026.comparison?.postDelta, 1);
		assert.equal(y2025.comparison, null);
	});

	it("碎碎念口径单独成组：不混入文章数、总字数、阅读时长与平均每篇", () => {
		const [report] = buildYearReports({
			posts: [
				post({ published: new Date(2026, 1, 1, 10), words: 200, minutes: 3 }),
				post({ published: new Date(2026, 1, 2, 11), words: 400, minutes: 5 }),
			],
			notes: [
				note({ published: new Date("2026-01-10T10:00:00Z"), words: 50 }),
				note({ published: new Date("2026-01-10T18:00:00Z"), words: 70 }),
				note({ published: new Date("2026-02-10T10:00:00Z"), words: 80 }),
			],
		});
		assert.equal(report.postCount, 2);
		assert.equal(report.words, 600);
		assert.equal(report.minutes, 8);
		assert.equal(report.averageWords, 300);
		assert.equal(report.noteCount, 3);
		assert.equal(report.noteWords, 200);
		assert.equal(report.noteDays, 2);
	});

	it("月度 / 时段 / 周几按来源拆分后合并计数", () => {
		const [report] = buildYearReports({
			posts: [
				post({ published: new Date(2026, 0, 5, 9, 30) }), // 2026-01-05 周一 9 点
				post({ published: new Date(2026, 0, 6, 9, 30) }), // 周二 9 点
			],
			notes: [
				note({ published: new Date("2026-01-31T22:15:00Z") }), // UTC 1 月 31 日周六 22 点
				note({ published: new Date("2026-02-01T09:05:00Z") }), // UTC 2 月 1 日周日 9 点
			],
		});
		const jan = report.months[0];
		assert.deepEqual(
			{ count: jan.count, postCount: jan.postCount, noteCount: jan.noteCount },
			{ count: 3, postCount: 2, noteCount: 1 },
		);
		assert.equal(report.months[1].count, 1);
		assert.equal(report.months[1].noteCount, 1);
		// 9 点合并了 2 篇文章和 1 条碎碎念
		const nine = report.hours[9];
		assert.deepEqual(
			{
				count: nine.count,
				postCount: nine.postCount,
				noteCount: nine.noteCount,
			},
			{ count: 3, postCount: 2, noteCount: 1 },
		);
		assert.equal(report.hours[22].noteCount, 1);
		// 周几：文章周一/周二，碎碎念周六/周日
		assert.equal(report.weekdays[1].postCount, 1);
		assert.equal(report.weekdays[2].postCount, 1);
		assert.equal(report.weekdays[6].noteCount, 1);
		assert.equal(report.weekdays[0].noteCount, 1);
	});

	it("活跃天数与最长连续按文章 + 碎碎念的并集计算，碎碎念记录天数单独算", () => {
		const [report] = buildYearReports({
			posts: [
				// 2026-01-01 ~ 01-03 连续三天
				post({ published: new Date(2026, 0, 1, 10) }),
				post({ published: new Date(2026, 0, 2, 10) }),
				post({ published: new Date(2026, 0, 3, 10) }),
				// 断一天后的 01-05，被碎碎念 01-04 接上，连续变 5 天
				post({ published: new Date(2026, 0, 5, 10) }),
			],
			notes: [
				note({ published: new Date("2026-01-04T12:00:00Z") }),
				note({ published: new Date("2026-02-10T12:00:00Z") }),
			],
		});
		assert.equal(report.activeDays, 6);
		assert.equal(report.longestStreak, 5);
		assert.equal(report.noteDays, 2);
	});

	it("TOP 标签按归并键合并文章与碎碎念，并给出两边计数；分类只统计文章", () => {
		const [report] = buildYearReports({
			posts: [
				post({
					published: new Date(2026, 0, 1, 10),
					slug: "p1",
					title: "P1",
					tags: ["Java", "生活"],
					categories: ["技术"],
				}),
				post({
					published: new Date(2026, 0, 2, 10),
					slug: "p2",
					title: "P2",
					tags: ["JAVA", "Redis"],
					categories: ["技术"],
				}),
			],
			notes: [
				note({
					published: new Date("2026-01-03T10:00:00Z"),
					slug: "n1",
					tags: ["java", "碎碎念专属"],
				}),
				note({
					published: new Date("2026-01-04T10:00:00Z"),
					slug: "n2",
					tags: ["生活"],
				}),
			],
		});
		const java = report.topTags.find((tag) => tag.name === "Java");
		assert.deepEqual(java, {
			name: "Java",
			count: 3,
			postCount: 2,
			noteCount: 1,
		});
		const life = report.topTags.find((tag) => tag.name === "生活");
		assert.deepEqual(life, {
			name: "生活",
			count: 2,
			postCount: 1,
			noteCount: 1,
		});
		assert.ok(report.topTags.some((tag) => tag.name === "碎碎念专属"));
		assert.deepEqual(report.categories, [{ name: "技术", count: 2 }]);
	});

	it("时间胶囊照常计入条数、字数与日期分布，但不进标签；单日最多合并两边计数", () => {
		const [report] = buildYearReports({
			posts: [
				post({ published: new Date(2026, 10, 9, 10) }),
				post({ published: new Date(2026, 10, 9, 11) }),
			],
			notes: [
				note({
					slug: "capsule",
					title: "封存中的时间胶囊 · 2027-01-01 解锁",
					published: new Date("2026-11-09T22:00:00Z"),
					words: 73,
					sealed: true,
					unlockAt: new Date("2027-01-01T00:00:00Z"),
				}),
			],
		});
		assert.equal(report.noteCount, 1);
		assert.equal(report.noteWords, 73);
		assert.equal(report.sealedNoteCount, 1);
		assert.deepEqual(
			report.topTags.filter((tag) => tag.name === "时间胶囊"),
			[],
		);
		// 同一天 2 篇文章 + 1 条碎碎念，合并为 3
		const busiest = report.highlight.busiestDay;
		assert.ok(busiest);
		assert.deepEqual(
			{
				count: busiest.count,
				postCount: busiest.postCount,
				noteCount: busiest.noteCount,
			},
			{ count: 3, postCount: 2, noteCount: 1 },
		);
	});

	it("年度之最只看文章，清单按时间倒序", () => {
		const [report] = buildYearReports({
			posts: [
				post({
					published: new Date(2026, 2, 1, 10),
					slug: "long",
					title: "长文",
					words: 500,
				}),
				post({
					published: new Date(2026, 4, 1, 10),
					slug: "short",
					title: "短文",
					words: 50,
				}),
			],
			notes: [
				note({
					published: new Date("2026-06-01T10:00:00Z"),
					slug: "n",
					title: "碎碎念标题",
					words: 9999,
				}),
			],
		});
		assert.equal(report.highlight.longest?.slug, "long");
		assert.equal(report.highlight.shortest?.slug, "short");
		assert.equal(report.highlight.first?.slug, "long");
		assert.equal(report.highlight.last?.slug, "short");
		assert.deepEqual(
			report.posts.map((item) => item.slug),
			["short", "long"],
		);
		assert.deepEqual(
			report.notes.map((item) => item.slug),
			["n"],
		);
	});

	it("空输入返回空数组", () => {
		assert.deepEqual(buildYearReports({ posts: [], notes: [] }), []);
	});
});
