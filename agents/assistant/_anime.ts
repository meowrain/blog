import type { ToolDef, ToolResult } from '../_agent-loop';
import { searchAnime } from '../_anime';
import {
	type AnimeHit,
	type AnimeSubject,
	MAX_LIMIT,
	humanSize,
	readAnimeQuery,
	subjectPosterUrl,
} from '../../src/utils/anime-core';

/**
 * `/assistant` 的找番工具 —— 一条 `anime_search`，搜完直接出磁链卡。
 *
 * 为什么不像电台那样拆成「搜 + 出卡」两条：电台要模型为每首写串词，卡片的
 * 内容有模型的一半；磁链卡是搜到什么摆什么，模型写的任何东西都不该进卡。
 * 一条工具、结果里带着卡片数据，前端 `anime-card.ts` 直接解析着画。
 *
 * 工具结果里同时给模型一份**可读摘要**（标题 + 字幕组 + 大小 + 时间），
 * 它要在回答里挑重点说，不能把 magnet 原样念出来 —— 那串东西在正文里
 * 既没用又难看。真正能复制的磁链在卡片里。
 */

const SEARCH_HINT =
	'这些是 Anime Garden 聚合到的真实种子（動漫花園 / 蜜柑计划 / 萌番组 / ANi），卡片已经出现在对话里了。' +
	'回答时挑重点说：字幕组、规格（分辨率/编码/字幕语言）、大小、哪几集 —— 从标题里读，不要编。' +
	'**不要把 magnet 链接写进正文**，卡片上自带复制按钮。' +
	'subject 是匹配到的 Bangumi 条目（封面、评分、集数、首播日期），卡片头部已经画出来了；' +
	'可以用它补一句「共 N 集 / 评分 X.X」，但**别把 subject 里的字段重新罗列一遍**。' +
	'result.count 为 0 时换个说法再搜一次（去掉「第二季」这类限定词、或换成日文原名 / 罗马音），' +
	'两三次都不行就如实说没搜到，不要编造资源。';

/**
 * 番剧条目 → 卡片头部。封面走镜像的 jpeg 转码接口（见 subjectPosterUrl），
 * 不直接用条目里的 `poster` 字段 —— 那串指向 lain.bgm.tv，线上加载不出来。
 */
function toSubjectCard(subject: AnimeSubject): Record<string, unknown> {
	return {
		id: subject.id,
		name: subject.name,
		...(subject.original ? { original: subject.original } : {}),
		...(subject.eps ? { eps: subject.eps } : {}),
		...(subject.date ? { date: subject.date } : {}),
		...(subject.platform ? { platform: subject.platform } : {}),
		...(subject.score ? { score: subject.score } : {}),
		cover: subjectPosterUrl(subject.id, 'small'),
		coverLarge: subjectPosterUrl(subject.id, 'common'),
		page: `https://bgm.tv/subject/${subject.id}`,
	};
}

/** 结果里的一条：给模型看的可读结构，磁链字段单独放着，前端按它画卡 */
function toResult(hit: AnimeHit): Record<string, unknown> {
	return {
		title: hit.title,
		magnet: hit.magnet,
		size: hit.size,
		sizeText: humanSize(hit.size),
		...(hit.fansub ? { fansub: hit.fansub } : {}),
		...(hit.type ? { type: hit.type } : {}),
		...(hit.published ? { published: hit.published } : {}),
		...(hit.page ? { page: hit.page } : {}),
	};
}

async function animeSearch(
	args: Record<string, unknown>,
	ctx: unknown,
): Promise<ToolResult> {
	const state = ctx as { signal?: AbortSignal };
	const parsed = readAnimeQuery(args);
	if ('error' in parsed) {
		return {
			summary: '缺少 query 参数',
			content: JSON.stringify({
				error: parsed.error,
				hint: '把访客说的番名当作 query 传进来，例如 {"query":"葬送的芙莉莲"}。',
			}),
		};
	}

	try {
		const found = await searchAnime(parsed, state.signal);
		if (!found.hits.length) {
			return {
				summary: `没搜到「${parsed.query}」`,
				content: JSON.stringify({
					query: parsed.query,
					count: 0,
					...(parsed.fansub ? { fansub: parsed.fansub } : {}),
					hint:
						'这条没搜到。可能是番名写法不同（中文译名 / 日文原名 / 罗马音）、字幕组名字传错了，' +
						'或者这个字幕组根本没做过这部。换一种写法再搜一次；' +
						'如果是字幕组筛空了，去掉 fansub 重搜。两三次都不行就如实说明，不要编。',
				}),
			};
		}

		return {
			summary: `「${parsed.query}」找到 ${found.hits.length} 条资源`,
			content: JSON.stringify({
				query: parsed.query,
				count: found.hits.length,
				...(parsed.fansub ? { fansub: parsed.fansub } : {}),
				...(found.subject ? { subject: toSubjectCard(found.subject) } : {}),
				results: found.hits.map(toResult),
				...(found.hasMore
					? {
							note: `上游还有更多结果，这次只取了最新的 ${found.hits.length} 条`,
						}
					: {}),
				hint: SEARCH_HINT,
			}),
		};
	} catch (e) {
		// 超时 / 上游 5xx / 网络不通都落到这里。转成工具结果而不是抛异常：
		// 模型能读到 error 和 hint，知道是「接口坏了」还是「关键词不对」
		const message = (e as Error).message || String(e);
		return {
			summary: `找番失败：${message.slice(0, 60)}`,
			content: JSON.stringify({
				query: parsed.query,
				error: message,
				hint:
					'Anime Garden 这次没通。可以换一次关键词再试（缓存会挡住重复请求）；' +
					'连续失败就如实告诉访客找番服务暂时不可用，不要编造资源。',
			}),
		};
	}
}

export const ANIME_TOOLS: ToolDef[] = [
	{
		name: 'anime_search',
		description:
			'搜番剧 / 动画的 BT 资源（走 Anime Garden，聚合動漫花園、蜜柑计划、萌番组、ANi），返回磁链卡片。\n' +
			'访客提到**任何番剧名**、问「在哪能下载 / 有没有资源 / 出到第几集了」时，直接调用它，' +
			'不要先用 web_search 绕一圈 —— 这里的结果更准、更新。\n' +
			'query 用番名本身（中文译名、日文原名、罗马音都行，多词是 AND 关系）；' +
			'想按字幕组筛就传 fansub（要精确名字，如「喵萌奶茶屋」），拿不准别传。\n' +
			'返回每条资源的标题、磁链、大小、字幕组、类型和发布时间，前端会把它们画成磁链卡片。',
		parameters: {
			type: 'object',
			properties: {
				query: {
					type: 'string',
					description:
						'番名，如「葬送的芙莉莲」「Frieren」「孤独摇滚」；多词按 AND 匹配',
				},
				fansub: {
					type: 'string',
					description:
						'只留这个字幕组的资源，必须是精确名字（如「喵萌奶茶屋」「LoliHouse」）；不确定就别传',
				},
				type: {
					type: 'array',
					items: {
						type: 'string',
						enum: [
							'动画',
							'合集',
							'RAW',
							'日剧',
							'音乐',
							'漫画',
							'游戏',
							'特摄',
							'其他',
						],
					},
					description: '资源类型，默认「动画」+「合集」；一般不用传',
				},
				limit: {
					type: 'integer',
					description: `返回几条最新的，默认 6，最多 ${MAX_LIMIT}`,
				},
			},
			required: ['query'],
		},
		run: animeSearch,
	},
];
