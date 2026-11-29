import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	formatAnimeDate,
	formatAnimeSize,
	hitsToCard,
	readEpisodes,
	readSpecs,
	toolAnimeCard,
} from "../src/components/anime/anime-card.ts";
import {
	DEFAULT_TYPES,
	MAX_LIMIT,
	buildSearchParams,
	cleanSubjectQuery,
	humanSize,
	infoHashOf,
	normalizeHits,
	pickSubject,
	readAnimeQuery,
	readTypes,
	subjectPosterUrl,
	toAnimeSubject,
} from "../src/utils/anime-core.ts";

const payload = (results: unknown[], query?: string) =>
	JSON.stringify({ query, count: results.length, results });

describe("toolAnimeCard", () => {
	it("解析出条目，缺磁链 / 缺标题的丢掉", () => {
		const card = toolAnimeCard(
			payload(
				[
					{
						title:
							"【喵萌奶茶屋】[葬送的芙莉莲][29-38][BDRip][1080p][简日双语]",
						magnet: "magnet:?xt=urn:btih:AAA",
						size: 8160437248,
						fansub: "喵萌奶茶屋",
						type: "合集",
						published: "2026-10-17T15:42:00.000Z",
						page: "https://share.dmhy.org/topics/view/729090.html",
					},
					{ title: "没有磁链", magnet: "" },
					{ title: "", magnet: "magnet:?xt=urn:btih:BBB" },
					{ title: "不是磁链", magnet: "https://example.com/a.torrent" },
				],
				"葬送的芙莉莲",
			),
		);
		assert.ok(card);
		assert.equal(card.title, "葬送的芙莉莲");
		assert.equal(card.items.length, 1);
		const item = card.items[0];
		assert.equal(item.fansub, "喵萌奶茶屋");
		assert.equal(item.type, "合集");
		assert.equal(item.episodes, "29-38");
		assert.deepEqual(item.specs, ["1080p", "BDRip", "简日"]);
		assert.equal(item.size, 8160437248);
		assert.equal(item.page, "https://share.dmhy.org/topics/view/729090.html");
	});

	it("同一磁链重复出现只留一次", () => {
		const card = toolAnimeCard(
			payload([
				{ title: "A", magnet: "magnet:?xt=urn:btih:AAA" },
				{ title: "A（镜像站）", magnet: "magnet:?xt=urn:btih:AAA" },
			]),
		);
		assert.ok(card);
		assert.equal(card.items.length, 1);
	});

	it("没有结果 / 不是 JSON 时不出卡片", () => {
		assert.equal(toolAnimeCard(payload([])), null);
		assert.equal(toolAnimeCard("不是 JSON"), null);
		assert.equal(toolAnimeCard(JSON.stringify({ error: "boom" })), null);
		assert.equal(toolAnimeCard(undefined), null);
	});

	it("标题认不出集数就不放 episodes 字段", () => {
		const card = toolAnimeCard(
			payload([{ title: "某番 4K 修复版", magnet: "magnet:?xt=urn:btih:CCC" }]),
		);
		assert.ok(card);
		assert.equal(card.items[0].episodes, undefined);
		assert.deepEqual(card.items[0].specs, ["4K"]);
	});
});

describe("readEpisodes", () => {
	it("方括号里的纯集数段最常见", () => {
		assert.equal(
			readEpisodes(
				"【喵萌奶茶屋】★01月新番★[葬送的芙莉莲 / Sousou no Frieren][29-38][BDRip][1080p][简日双语]",
			),
			"29-38",
		);
		assert.equal(
			readEpisodes("[LoliHouse] 孤独摇滚！ - 01 [WebRip 1080p]"),
			"01",
		);
	});

	it("合集与 E 编号", () => {
		assert.equal(
			readEpisodes("[7³ACG] 葬送的芙莉莲/Sousou no Frieren S01 | 01-28+SPx11"),
			"01-28+SP",
		);
		assert.equal(readEpisodes("Some Show S02E05 [1080p]"), "E05");
		assert.equal(readEpisodes("某某番 第 12 话"), "12");
	});

	it("认不出来就是空串，不把分辨率当集数", () => {
		assert.equal(readEpisodes("某番 4K 修复版"), "");
		assert.equal(readEpisodes("[1080p][HEVC]"), "");
	});
});

describe("readSpecs", () => {
	it("分辨率 / 片源 / 编码 / 字幕语言", () => {
		assert.deepEqual(readSpecs("[1080p][BDRip][HEVC-10bit][简日双语]"), [
			"1080p",
			"BDRip",
			"HEVC",
			"10bit",
			"简日",
		]);
		assert.deepEqual(readSpecs("[720p][WebRip][x264][繁体]"), [
			"720p",
			"WebRip",
			"AVC",
			"繁體",
		]);
	});

	it("没写的就不猜", () => {
		assert.deepEqual(readSpecs("某番 第一季"), []);
	});
});

describe("formatAnimeSize / formatAnimeDate", () => {
	it("字节与日期", () => {
		assert.equal(formatAnimeSize(8160437248), "7.6 GB");
		assert.equal(formatAnimeSize(0), "");
		assert.equal(formatAnimeSize(Number.NaN), "");
		assert.equal(formatAnimeDate("2026-10-17T15:42:00.000Z"), "10-17");
		assert.equal(formatAnimeDate(undefined), "");
		assert.equal(formatAnimeDate("not a date"), "");
	});
});

describe("src/utils/anime-core", () => {
	it("infoHashOf 提取 hash 并转小写", () => {
		assert.equal(
			infoHashOf("magnet:?xt=urn:btih:RHRT5DVMFSXTE4VL2H3OYDCIHPHWH7OT"),
			"rhrt5dvmfsxte4vl2h3oydcihphwh7ot",
		);
		assert.equal(infoHashOf("magnet:?xt=urn:btih:abc&dn=x"), "abc");
		assert.equal(infoHashOf("magnet:?dn=x"), "");
		assert.equal(infoHashOf(""), "");
	});

	it("normalizeHits 按 hash 去重，没 hash 的照样留", () => {
		const hits = normalizeHits([
			{ title: "A", magnet: "magnet:?xt=urn:btih:AAA&dn=a" },
			{ title: "A 镜像", magnet: "magnet:?xt=urn:btih:aaa" },
			{ title: "B", magnet: "magnet:?dn=b" },
			{ title: "C", magnet: "magnet:?dn=b" },
			{ title: "坏条目" },
			null,
		]);
		assert.equal(hits.length, 3);
		assert.deepEqual(
			hits.map((hit) => hit.title),
			["A", "B", "C"],
		);
	});

	it("readAnimeQuery：夹住 limit、认别名、缺 query 报错", () => {
		assert.deepEqual(readAnimeQuery({}), { error: "query 不能为空" });
		const query = readAnimeQuery({ query: "  葬送的芙莉莲  ", limit: 1000 });
		assert.ok(!("error" in query));
		assert.equal(query.limit, MAX_LIMIT);
		assert.equal(query.types, DEFAULT_TYPES);
		assert.equal("fansub" in query, false);

		const withTeam = readAnimeQuery({
			query: "x",
			team: " 喵萌奶茶屋 ",
			type: ["音乐"],
		});
		assert.ok(!("error" in withTeam));
		assert.equal(withTeam.fansub, "喵萌奶茶屋");
		assert.deepEqual(withTeam.types, ["音乐"]);
	});

	it("readTypes：不认识的类型回落到默认值", () => {
		assert.deepEqual(readTypes("不知道"), DEFAULT_TYPES);
		assert.deepEqual(readTypes(["动画", "动画", "合集"]), ["动画", "合集"]);
		assert.deepEqual(readTypes(undefined), DEFAULT_TYPES);
	});

	it("buildSearchParams：小页、不要 tracker、多值 type", () => {
		const params = buildSearchParams({
			query: "芙莉莲",
			fansub: "喵萌奶茶屋",
			types: ["动画", "合集"],
			limit: 6,
		});
		const parsed = new URLSearchParams(params);
		assert.equal(parsed.get("search"), "芙莉莲");
		assert.equal(parsed.get("pageSize"), "6");
		assert.equal(parsed.get("tracker"), "false");
		assert.deepEqual(parsed.getAll("type"), ["动画", "合集"]);
		assert.equal(parsed.get("fansub"), "喵萌奶茶屋");

		const noFansub = new URLSearchParams(
			buildSearchParams({ query: "x", types: DEFAULT_TYPES, limit: 6 }),
		);
		assert.equal(noFansub.get("fansub"), null);
	});

	it("humanSize 与前端同口径", () => {
		assert.equal(humanSize(8160437248), "7.6 GB");
		assert.equal(humanSize(512 * 1024 * 1024), "512 MB");
		assert.equal(humanSize(0), "未知");
	});
});

describe("Bangumi 条目（封面）", () => {
	const frieren = {
		id: 400602,
		title: "葬送のフリーレン",
		bangumi: {
			id: 400602,
			name: "葬送のフリーレン",
			name_cn: "葬送的芙莉莲",
			date: "2023-09-29",
			platform: "TV",
			eps: 28,
			total_episodes: 36,
			rating: { score: 8.5, rank: 43 },
		},
		alias: {
			zh: ["葬送的芙莉莲", "葬送的芙莉蓮"],
			en: ["Frieren", "Sousou no Frieren"],
		},
	};

	it("封面走镜像的 jpeg 转码接口，不是 lain.bgm.tv 原图", () => {
		assert.equal(
			subjectPosterUrl(400602),
			"https://bgm.animes.garden/bangumi/subject/400602/poster.jpeg?quality=small",
		);
		assert.ok(!subjectPosterUrl(400602, "common").includes("lain.bgm.tv"));
	});

	it("条目 → 领域模型：中文名优先，评分/集数/日期带出来", () => {
		const subject = toAnimeSubject(frieren);
		assert.ok(subject);
		assert.equal(subject.id, 400602);
		assert.equal(subject.name, "葬送的芙莉莲");
		assert.equal(subject.original, "葬送のフリーレン");
		assert.equal(subject.score, 8.5);
		assert.equal(subject.eps, 28);
		assert.equal(subject.date, "2023-09-29");
		assert.equal(subject.platform, "TV");
	});

	it("没有 id / 名字的条目丢掉", () => {
		assert.equal(toAnimeSubject(null), undefined);
		assert.equal(toAnimeSubject({ id: "x" }), undefined);
		assert.equal(toAnimeSubject({ id: 5, bangumi: {} }), undefined);
	});

	it("打分挑最像的，不取第一条", () => {
		// 镜像对「你的名字」的第一条是死神剧场版
		const candidates = [
			{
				id: 2875,
				bangumi: { name_cn: "死神剧场版 消逝于黑暗中 呼唤着你的名字" },
				alias: { zh: ["死神剧场版 消逝于黑暗中 呼唤着你的名字"] },
			},
			{
				id: 160209,
				bangumi: { name_cn: "你的名字。" },
				alias: { zh: ["你的名字。"], en: ["Your Name"] },
			},
		];
		assert.equal(
			(pickSubject("你的名字", candidates) as { id: number }).id,
			160209,
		);
		// 别名也能命中（英文罗马音）
		assert.equal(
			(pickSubject("Sousou no Frieren", [frieren]) as { id: number }).id,
			400602,
		);
	});

	it("配不上就返回 undefined，不硬贴一部番", () => {
		assert.equal(pickSubject("zzz不存在的番zzz", [frieren]), undefined);
		assert.equal(pickSubject("", [frieren]), undefined);
		assert.equal(pickSubject("芙莉莲", []), undefined);
	});

	it("「孤独摇滚！」与「孤独摇滚」只差标点也算命中", () => {
		const bocchi = {
			id: 328609,
			bangumi: { name_cn: "孤独摇滚！" },
			alias: { zh: ["孤独摇滚！", "孤獨搖滾！"] },
		};
		assert.equal(
			(pickSubject("孤独摇滚", [bocchi]) as { id: number }).id,
			328609,
		);
	});

	it("cleanSubjectQuery 剥掉字幕组 / 规格 / 集数", () => {
		assert.equal(
			cleanSubjectQuery("[喵萌奶茶屋] 葬送的芙莉莲 1080p"),
			"葬送的芙莉莲",
		);
		assert.equal(
			cleanSubjectQuery("【LoliHouse】孤独摇滚！ - 01 [WebRip 1080p]"),
			"孤独摇滚！",
		);
		assert.equal(
			cleanSubjectQuery(
				"[7³ACG] 葬送的芙莉莲/Sousou no Frieren S01 | 01-28 [BDRip]",
			),
			"葬送的芙莉莲",
		);
	});
});

describe("卡片头部 subject", () => {
	const withSubject = JSON.stringify({
		query: "葬送的芙莉莲",
		count: 1,
		subject: {
			id: 400602,
			name: "葬送的芙莉莲",
			original: "葬送のフリーレン",
			cover:
				"https://bgm.animes.garden/bangumi/subject/400602/poster.jpeg?quality=small",
			eps: 28,
			date: "2023-09-29",
			platform: "TV",
			score: 8.5,
			page: "https://bgm.tv/subject/400602",
		},
		results: [
			{
				title: "葬送的芙莉莲 [29-38]",
				magnet: "magnet:?xt=urn:btih:AAA",
				size: 0,
			},
		],
	});

	it("解析出头部信息", () => {
		const card = toolAnimeCard(withSubject);
		assert.ok(card?.subject);
		assert.equal(card.subject.name, "葬送的芙莉莲");
		assert.equal(card.subject.score, 8.5);
		assert.equal(card.subject.eps, 28);
		assert.equal(card.title, "葬送的芙莉莲");
	});

	it("没有封面 / 没有名字就不出头部，资源照常画", () => {
		const noCover = JSON.parse(withSubject);
		noCover.subject.cover = "";
		const card = toolAnimeCard(JSON.stringify(noCover));
		assert.ok(card);
		assert.equal(card.subject, undefined);
		assert.equal(card.items.length, 1);
	});

	it("完全没 subject 字段也能出卡（老会话）", () => {
		const legacy = JSON.stringify({
			query: "x",
			results: [{ title: "A", magnet: "magnet:?xt=urn:btih:BBB" }],
		});
		const card = toolAnimeCard(legacy);
		assert.ok(card);
		assert.equal(card.subject, undefined);
		assert.equal(card.title, "x");
	});
});

describe("hitsToCard（追番页搜索框）", () => {
	const hits = [
		{
			title: "【喵萌奶茶屋】[葬送的芙莉莲][29-38][BDRip][1080p]",
			magnet: "magnet:?xt=urn:btih:AAA",
			size: 8160437248,
			fansub: "喵萌奶茶屋",
			type: "合集",
		},
		{
			title: "[7³ACG] 葬送的芙莉莲 S01 | 01-28+SP",
			magnet: "magnet:?xt=urn:btih:BBB",
			size: 0,
		},
	];
	const subject = {
		id: 400602,
		name: "葬送的芙莉莲",
		original: "葬送のフリーレン",
		eps: 28,
		date: "2023-09-29",
		platform: "TV",
		score: 8.5,
	};

	it("带上条目时，封面地址由条目 id 拼出来", () => {
		const card = hitsToCard("葬送的芙莉莲", hits, subject);
		assert.ok(card);
		assert.equal(card.title, "葬送的芙莉莲");
		assert.equal(card.items.length, 2);
		assert.equal(card.subject?.name, "葬送的芙莉莲");
		assert.equal(card.subject?.score, 8.5);
		assert.equal(
			card.subject?.cover,
			"https://bgm.animes.garden/bangumi/subject/400602/poster.jpeg?quality=small",
		);
		assert.equal(card.subject?.page, "https://bgm.tv/subject/400602");
	});

	it("没有条目时也出卡，只是没有头部", () => {
		const card = hitsToCard("葬送的芙莉莲", hits);
		assert.ok(card);
		assert.equal(card.subject, undefined);
		assert.equal(card.items.length, 2);
	});

	it("空列表 / 全是坏条目 → null（调用方自己画「没搜到」）", () => {
		assert.equal(hitsToCard("x", []), null);
		assert.equal(
			hitsToCard("x", [
				{ title: "", magnet: "magnet:?xt=urn:btih:X", size: 0 },
			]),
			null,
		);
	});

	it("同一磁链重复只留一条", () => {
		const card = hitsToCard("x", [
			hits[0],
			{ ...hits[0], title: "镜像站同名条目" },
		]);
		assert.equal(card?.items.length, 1);
	});
});
