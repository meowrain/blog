import type { ToolDef, ToolResult } from '../_agent-loop';
import type { NoteCorpus, PostRecord } from '../find/_corpus';
import { type ArticleCtx, READ_ARTICLE_TOOL, SITE_TOOLS } from '../find/_tools';
import {
	type PageFailure,
	READ_PAGE_RESULT_CHARS,
	type ReadPageDeps,
	readPage,
} from '../_read-page';
import { type WsaIndustry, wsaSearch } from '../_wsa';
import { RADIO_TOOLS, type RadioCtx } from './_radio';
import { ANIME_TOOLS } from './_anime';

/**
 * fetch / DNS 的适配层，刻意不放进 _read-page.ts：那里必须零 import。
 *
 * 动态 import 只在 read_page 真正执行时才求值，不会在 bundle 加载期解析；
 * 解析不出来就当没有解析能力，由 Jina / 直连结果兜底，不阻断对话。
 */
function resolvePageHost(hostname: string): Promise<string[]> {
	type Lookup = (
		host: string,
		cb: (err: Error | null, addresses: string | { address: string }[]) => void,
	) => void;
	const moduleName = ['node', 'dns'].join(':');
	return import(/* @vite-ignore */ moduleName)
		.then((dns) => {
			const lookup = (dns as unknown as { lookup: Lookup }).lookup;
			return new Promise<string[]>((resolve) => {
				lookup(hostname, (err, addresses) => {
					if (err || !addresses) return resolve([]);
					resolve(
						(Array.isArray(addresses) ? addresses : [addresses]).map((a) =>
							typeof a === 'string' ? a : a.address,
						),
					);
				});
			});
		})
		.catch(() => []);
}

/**
 * `/assistant` 的工具注册表 —— 聊天页的几只手：联网搜（腾讯云元宝搜索）、
 * 翻站内文章、找歌（电台）、找番（Anime Garden 磁链）。
 *
 * 元宝搜索只给标题 + 摘要，所以抓正文另走一条路：read_page 用 Jina Reader / 直连
 * fetch 拿页面正文（见 agents/_read-page.ts），失败就降级回搜索摘要；不抛异常打断对话。
 *
 * 站内那只直接复用 /find 的工具定义（切词、idf 加权、摘要切片、三种模式都在那边），
 * 两个 agent 共用同一个 `search`：站内只有一套检索能力，不该各玩各的。
 */

const DEFAULT_WEB_RESULTS = 5;
const MAX_WEB_RESULTS = 8;
/** 摘要再长也只是一条结果，卡住单条长度，免得一屏结果吃掉整个上下文 */
const SNIPPET_CHARS = 600;
/** 单个请求里 read_page 最多抓几次：防止模型反复抓长文把上下文预算刷爆 */
const MAX_READ_PAGE_CALLS = 3;

const INDUSTRIES = new Set<WsaIndustry>(['gov', 'news', 'acad', 'finance']);

/** 工具层的粗粒度时间范围 → 元宝的 Freshness 语法（dN/mN/yN） */
const FRESHNESS: Record<string, string> = {
	day: 'd1',
	week: 'd7',
	month: 'm1',
	year: 'y1',
};

export interface ChatCtx extends RadioCtx {
	/** 腾讯云 API 密钥；两者都非空才启用联网，否则工具如实告诉模型「联网不可用」 */
	wsaSecretId: string;
	wsaSecretKey: string;
	loadPosts: () => Promise<PostRecord[]>;
	/** 碎碎念索引：站内「博主最近在干嘛」这类问题要用它 */
	loadNotes: () => Promise<NoteCorpus>;
	/** 本次请求里已经给过的文章（复用 search 的去重） */
	seen: Set<string>;
	/** 本次请求里已经抓过的网页：同一 URL 只抓一次（参考电台 heard 的写法） */
	readPages: Map<string, Promise<Awaited<ReturnType<typeof readPage>>>>;
	/** 本次请求里 read_page 已经发起的次数 */
	readPageCalls: number;
	/**
	 * 访客当前正在阅读的文章（前端从页面 DOM 抽好递上来）。
	 * 只有全站悬浮面板在文章页会带；不在文章页 / 走 /chat/ 页面时为 null。
	 */
	article: ArticleCtx | null;
}

const NO_KEY = JSON.stringify({
	error:
		'服务端没有配置 WSA_SECRET_ID / WSA_SECRET_KEY，联网搜索暂时不可用。' +
		'基于你自己的知识回答，并如实告诉用户你没联网核实。',
});
const NO_KEY_PAGE = JSON.stringify({
	error: '服务端没有配置 WSA_SECRET_ID / WSA_SECRET_KEY，联网读取网页不可用。',
	hint: '不要用这个工具读网页，基于你自己的知识回答，并如实告诉访客你没联网核实。',
});

async function webSearch(args: Record<string, unknown>, ctx: unknown): Promise<ToolResult> {
	const state = ctx as ChatCtx;
	const query = typeof args.query === 'string' ? args.query.trim() : '';
	if (!query) {
		return { summary: '缺少 query 参数', content: JSON.stringify({ error: 'query 不能为空' }) };
	}
	if (!state.wsaSecretId || !state.wsaSecretKey) return { summary: '联网未配置', content: NO_KEY };

	const limitRaw = Number(args.max_results);
	const maxResults =
		Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.trunc(limitRaw), MAX_WEB_RESULTS) : DEFAULT_WEB_RESULTS;
	const industry = INDUSTRIES.has(args.industry as WsaIndustry) ? (args.industry as WsaIndustry) : undefined;
	const freshness = typeof args.time_range === 'string' ? FRESHNESS[args.time_range] : undefined;
	const site = typeof args.site === 'string' && args.site.trim() ? args.site.trim() : undefined;

	let results: Awaited<ReturnType<typeof wsaSearch>>['results'];
	let version: string;
	try {
		({ results, version } = await wsaSearch({
			secretId: state.wsaSecretId,
			secretKey: state.wsaSecretKey,
			query,
			maxResults,
			site,
			industry,
			freshness,
			signal: state.signal,
		}));
	} catch (e) {
		// 密钥错、没开通、超时、限流都落到这里。转成工具结果而不是抛异常：
		// 模型能读到 error 和 hint，知道该换说法还是该如实告诉访客联网坏了。
		const message = (e as Error).message || String(e);
		return {
			summary: `联网搜索失败：${message.slice(0, 80)}`,
			content: JSON.stringify({
				query,
				error: message,
				hint:
					'这次联网搜索没成功。若是密钥/开通问题，重复调用也没用，直接如实告诉访客联网暂时不可用，' +
					'用你自己的知识回答并说明没联网核实；若是超时或限流，可以换个关键词再试一次。',
			}),
		};
	}

	if (!results.length) {
		return {
			summary: `联网搜「${query}」没有结果`,
			content: JSON.stringify({
				query,
				count: 0,
				hint: '这条没搜到。换个更短或更具体的说法（或换成英文、放宽时间范围）再搜一次；两三次都搜不到就如实说明，不要编。',
			}),
		};
	}

	return {
		summary: `联网搜「${query}」命中 ${results.length} 条`,
		content: JSON.stringify({
			query,
			count: results.length,
			results: results.map((r) => ({
				title: r.title,
				url: r.url,
				snippet: (r.content || r.passage).slice(0, SNIPPET_CHARS),
				...(r.site ? { site: r.site } : {}),
				...(r.date ? { published: r.date } : {}),
			})),
			// 摘要只是元宝能给的部分；需要细节时由模型接着用 read_page 读 url
			hint:
				'这些是搜索结果摘要，不是原文全文。回答时只说摘要能支撑的部分；' +
				'需要更多细节时，挑最相关的 url 用 read_page 读正文；读不到就只用摘要回答，并如实说明你没有读到页面全文。',
			...(version ? { version } : {}),
		}),
	};
}

/** 抓取失败转成工具结果：模型能读到 error / hint，自动降级回搜索摘要。 */
function pageFailureResult(failure: PageFailure): ToolResult {
	return {
		summary: `read_page 失败：${failure.error.slice(0, 40)}`,
		content: JSON.stringify({
			url: failure.url,
			error: failure.error,
			hint: failure.hint,
			source: failure.source,
		}),
	};
}

async function readPageTool(args: Record<string, unknown>, ctx: unknown): Promise<ToolResult> {
	const state = ctx as ChatCtx;
	const url = typeof args.url === 'string' ? args.url.trim() : '';
	if (!url) {
		return { summary: '缺少 url 参数', content: JSON.stringify({ error: 'url 不能为空' }) };
	}
	if (!state.wsaSecretId || !state.wsaSecretKey) return { summary: '联网未配置', content: NO_KEY_PAGE };
	// 同一轮里同一 URL 只发一次请求：模型重复调用直接复用同一个 Promise 的结果。
	// 命中缓存的这次不占次数预算 —— 并没有真的多抓一次。
	let pending = state.readPages.get(url);
	if (!pending) {
		// 缓存命中不占次数预算：上限只在真正要发请求时检查。
		if (state.readPageCalls >= MAX_READ_PAGE_CALLS) {
			return {
				summary: '本轮 read_page 调用已达上限',
				content: JSON.stringify({
					url,
					error: `本轮最多读取 ${MAX_READ_PAGE_CALLS} 个网页`,
					hint: '已经读够了。请用已经拿到的内容回答，不要再试；缺的部分只用搜索摘要，并如实说明。',
				}),
			};
		}
		state.readPageCalls += 1;
		// 域名解析只挡住解析到内网的域名；解析不出来不算失败，Jina / 直连自己会兜底。
		const deps: ReadPageDeps = {
			// init 里有 tryFetch 每请求建的 signal，原样透传，别被外层 signal 覆盖掉
			fetchImpl: (input, init) => fetch(input, init as RequestInit) as Promise<Response>,
			resolve: (hostname) => resolvePageHost(hostname),
			signal: state.signal,
		};
		pending = readPage(url, deps);
		state.readPages.set(url, pending);
	}
	const result = await pending;
	if (!result || result.source === 'fallback') return pageFailureResult(result as PageFailure);
	return {
		summary: `读取网页成功（${result.source}）：${result.title || result.url}`,
		content: JSON.stringify({
			url: result.url,
			title: result.title,
			text: result.text,
			truncated: result.truncated,
			source: result.source,
			hint:
				'这是网页正文的纯文本，可能不完整（truncated 为 true 时后面的内容没读到）。' +
				'回答时引用这里的细节并标来源；如果读到的内容答不了问题，就用 web_search 的摘要，并如实告诉访客你没读到原文。',
		}),
	};
}

export const TOOLS: ToolDef[] = [
	{
		name: 'web_search',
		description:
			'联网搜索（腾讯云元宝搜索）。涉及事实、时效、最新消息的问题，以及你不确定、可能过时的知识，都先搜再答，不要凭记忆编。' +
			'返回每条结果的标题、完整 url、来源站点、发布时间和摘要片段；回答里引用来源时用 Markdown 链接指到 url。' +
			'需要网页里的具体细节时，把结果里的 url 交给 read_page 读全文；read_page 读不到就只用摘要回答，别把摘要里的只言片语讲成确定细节。',
		parameters: {
			type: 'object',
			properties: {
				query: { type: 'string', description: '搜索关键词，用用户问题里最核心的那几个词，不要写成一句话' },
				max_results: { type: 'integer', description: `返回条数，默认 ${DEFAULT_WEB_RESULTS}，最多 ${MAX_WEB_RESULTS}` },
				site: { type: 'string', description: '只在这个域名里搜（如 "zhihu.com"），只能给一个；不确定就别传' },
				industry: {
					type: 'string',
					enum: ['gov', 'news', 'acad', 'finance'],
					description: '限定垂直领域：gov 政务 / news 新闻 / acad 学术 / finance 财经；不确定就别传',
				},
				time_range: {
					type: 'string',
					enum: ['day', 'week', 'month', 'year'],
					description: '只要最近这段时间的内容时传（分别对应 1 天 / 7 天 / 1 个月 / 1 年）',
				},
			},
			required: ['query'],
		},
		run: webSearch,
	},
	{
		name: 'read_page',
		description:
			'读取一个网页的正文纯文本。web_search 只给摘要，需要页面里的具体细节（参数、报错原因、文档原文）时，' +
			'先把结果里的完整 url 传进来读全文。抓取失败会返回结构化错误，这时改用搜索摘要回答，并如实告诉访客你没读到原文。' +
			'同一轮里最多读 3 次、同一个 url 只读一次，别反复抓同一个页面。',
		parameters: {
			type: 'object',
			properties: {
				url: { type: 'string', description: '要读取的网页完整 URL（http 或 https），用 web_search 结果里的 url，别自己拼' },
			},
			required: ['url'],
		},
		maxResultChars: READ_PAGE_RESULT_CHARS,
		run: readPageTool,
	},
	// 站内那一套与 /find 共用同一份定义：检索（含 categories / recent 两个模式）、
	// 碎碎念、系列、任意文章正文，外加「读访客正开着的这篇」。
	// 访客问「你写过关于 XX 的吗」「JUC 从哪读起」「最近在干嘛」这类站内问题时用它，
	// 站内的事不要用 web_search 去搜。
	READ_ARTICLE_TOOL,
	...SITE_TOOLS,
	// 电台：radio_tracks 找歌（结果已探过可播放性），radio_play 出播放卡。
	// 真正的播出在前端（MusicPlayerHost 的 <audio>），工具只负责挑和写串词。
	...RADIO_TOOLS,
	// 找番：anime_search 搜到就带卡片数据，前端直接画磁链卡。
	...ANIME_TOOLS,
];
