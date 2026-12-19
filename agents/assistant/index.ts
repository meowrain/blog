import { estimateTokens } from '../_article';
import {
	runToolLoop,
	type HistoryMessage,
	type LoopNotice,
	type ToolLoopCollector,
} from '../_agent-loop';
import {
	MAX_DATA_URL_CHARS,
	buildImageNote,
	buildUserContent,
	fetchImageAsDataUrl,
	isDataImageUrl,
	normalizeIncomingImages,
	stripImagesFromText,
} from '../_multimodal';
import {
	loadCorpus,
	loadNotes,
	siteOrigin,
	type NoteCorpus,
	type PostRecord,
} from '../find/_corpus';
import type { ArticleCtx } from '../find/_tools';
import { getAgentEnv } from '../_model';
import { createLogger, createSSEResponse, stripDsml } from '../_shared';
import { normalizeChatPersonaSettings } from '../../src/utils/chat-persona-core';
import { TOOLS, type ChatCtx } from './_tools';
import {
	type HistoryToolTrace,
	estimateHistoryTurnTokens,
	resolveTokenBudget,
	sanitizeToolTrace,
	selectHistoryRounds,
} from './_history';
import { buildSystemPrompt } from './_prompt';

const logger = createLogger('chat');

/**
 * POST /assistant —— 站内 /chat/ 页面（AI 助手）的后端。
 *
 * 跟 /find 的分工：那边是「站内找文章 + 当前文章的学习助手」，话头永远围着本站内容；
 * 这边是通用助手，什么问题都能问，能力靠联网（腾讯云元宝搜索）撑起来 —— 见 _tools.ts。
 *
 * ⚠️ 路由不能再叫 /chat：站内页面就是 /chat/，而 EdgeOne 的 routes.json 第一条是
 * `{handle:"filesystem"}`，静态文件优先于自定义路由 —— 路由同名的话，POST /chat 会被
 * dist/chat/index.html 整个接走（返回 HTML），页面解析事件流失败，只报「连接中断」。
 * 所以页面留在 /chat/，接口放 /assistant，两边不要同名。
 *
 * 这一层只管喂历史、卡预算、包 SSE、存消息；工具怎么挑、怎么搜是 _tools.ts 的事。
 * 前端每次都要带 makers-conversation-id（平台的会话契约），历史也以它为准。
 */

const MODEL_CONTEXT_TOKENS = 64_000;
const MAX_HISTORY_TOKENS = 8_000;
/**
 * 线上可用环境变量覆盖上下文与历史预算（例如换成长上下文模型时只改配置）：
 * - LLM_CONTEXT_TOKENS：模型上下文总量，默认 64k，夹到 [8k, 1M]；
 * - LLM_HISTORY_TOKENS：历史预算，默认 8k，夹到 [1k, 32k] 且不超过上下文余量。
 * 任何非数字 / 非有限值都静默回落默认值，不会把预算配成 0。
 */
const MIN_CONTEXT_TOKENS = 8_000;
const MAX_CONTEXT_TOKENS = 1_000_000;
const MIN_HISTORY_TOKENS = 1_000;
const MAX_HISTORY_TOKENS_LIMIT = 32_000;
const MAX_USER_TURN_CHARS = 2_000;
/** 单条消息最多带几张图（前端也限 3 张，这里是兜底） */
const MAX_IMAGES_PER_TURN = 3;
/** 前端递上来的正文长度上限（请求体保护；真正的预算裁剪在 read_article 里做） */
const MAX_ARTICLE_CHARS = 60_000;
const MAX_ARTICLE_SECTIONS = 200;
/**
 * 带上文章时工具结果累计进上下文的字符上限要放宽 —— read_article 得装得下一篇正文。
 * 与 /find 用的是同一组数字（见 agents/find/index.ts）。
 */
const MAX_TOOL_CONTEXT_CHARS_WITH_ARTICLE = 24_000;
const MAX_TOOL_CONTEXT_CHARS_PLAIN = 22_000;

/**
 * 图片进正文的占位文本。
 *
 * data URL 有几十万字符，塞进 content 会被 `MAX_USER_TURN_CHARS` 截成无效字符串，
 * 还会让前端回捞图片的 Markdown 正则跑进 base64 里。完整 data URL 只放
 * `metadata.images`；正文里这一句是纯图那轮的痕迹 —— 它不含 `![](...)` 语法，
 * 不会被当成图片 URL。前端 `src/utils/chat-core.ts` 里有同名常量认它。
 */
const IMAGE_PLACEHOLDER = '（图片）';

/** 进来的一条历史：文字 + 可选的图片直链（前端 Msg.images）+ assistant 的工具轨迹 */
interface ChatTurn {
	role: 'user' | 'assistant';
	content: string;
	images?: string[];
	/** 仅 assistant 可能带：前端回灌的上一轮工具调用轨迹（已清洗） */
	toolTrace?: HistoryToolTrace[];
}

/**
 * 本地扩展的 HistoryMessage：并行会话正在给 _agent-loop 的 HistoryMessage 加 toolTrace，
 * 这里先按结构兼容类型构造，合并后自然成立（多出的可选字段不影响可赋值性）。
 */
type HistoryWithTrace = HistoryMessage & { toolTrace?: HistoryToolTrace[] };

interface ChatRequestBody {
	messages?: ChatTurn[];
	/** 本轮问题，只用于日志 */
	query?: string;
	/**
	 * 浏览器上报的 IANA 时区（如 Asia/Shanghai）。
	 * 只在查不到访客位置、连当地时间都没法确定时用来兜底 —— 有位置就用位置的时区。
	 */
	timezone?: string;
	persona?: unknown;
	customPrompt?: unknown;
	/** —— 以下几项只有全站悬浮面板在文章页会带：访客正在读的那篇文章 —— */
	slug?: string;
	title?: string;
	article?: string;
	sections?: { heading?: string; level?: number; text?: string }[];
}

/**
 * 把前端递上来的文章整成工具用的 ctx；拿不到正文就没有文章上下文。
 * 与 agents/find/index.ts 的 buildArticleCtx 保持同一套裁剪规则。
 */
function buildArticleCtx(body: ChatRequestBody): ArticleCtx | null {
	const text = typeof body.article === 'string' ? body.article.slice(0, MAX_ARTICLE_CHARS).trim() : '';
	const sections = (Array.isArray(body.sections) ? body.sections : [])
		.slice(0, MAX_ARTICLE_SECTIONS)
		.map((section) => ({
			heading: (typeof section?.heading === 'string' ? section.heading : '').trim().slice(0, 120),
			level: Number.isFinite(section?.level) ? Number(section?.level) : 0,
			text: typeof section?.text === 'string' ? section.text.trim() : '',
		}))
		.filter((section) => section.heading && section.text);
	if (!text && !sections.length) return null;
	return {
		slug: (typeof body.slug === 'string' ? body.slug : '').trim().replace(/^\/+|\/+$/g, '').slice(0, 200),
		title: (typeof body.title === 'string' ? body.title : '').trim().slice(0, 120),
		text,
		sections,
	};
}

/**
 * 进程内记住「这个模型到底能不能读图」。
 * 乐观发送一次、被上游否掉之后，同一实例后续请求直接按纯文本发，不再白跑一趟。
 * （EdgeOne 的实例会回收，所以这只是优化，不是依赖。）
 */
const visionState: { visionOk?: boolean } = {};

function jsonResponse(status: number, payload: Record<string, unknown>) {
	return new Response(JSON.stringify(payload), {
		status,
		headers: { 'Content-Type': 'application/json' },
	});
}

export async function onRequest(context: any) {
	const {
		request,
		conversation_id: conversationId,
		store,
		env: rawEnv,
		geo,
		clientIp,
	} = context;

	if (request?.method !== 'POST') {
		return jsonResponse(405, { error: 'method not allowed' });
	}

	const body = (request?.body ?? {}) as ChatRequestBody;
	// 被体积闸门挡掉的图：丢图不丢轮次，但要记个数，稍后在流里说一声
	let droppedImages = 0;
	const clean: ChatTurn[] = (Array.isArray(body.messages) ? body.messages : [])
		.filter(
			(m) =>
				(m?.role === 'user' || m?.role === 'assistant') &&
				typeof m?.content === 'string' &&
				(m.content.trim() || (Array.isArray(m.images) && m.images.length)),
		)
		.map((m) => {
			// data URL 直传之后，图片体积就在字符串里，只能在这一层按长度兜一道
			// （前端已经把单张闸在 1.5MB，这是给绕过前端的调用方留的）
			const { images, dropped } = normalizeIncomingImages(m.images, {
				maxPerTurn: MAX_IMAGES_PER_TURN,
			});
			droppedImages += dropped;
			const toolTrace = m.role === 'assistant' ? sanitizeToolTrace((m as { toolTrace?: unknown }).toolTrace) : [];
			return {
				role: m.role,
				content: m.content,
				images,
				...(toolTrace.length ? { toolTrace } : {}),
			};
		});
	const latestTurn = [...clean].reverse().find((m) => m.role === 'user');
	if (!latestTurn) {
		return jsonResponse(400, { error: "'messages' is required" });
	}
	const latest: ChatTurn = latestTurn;
	if (!conversationId) {
		return jsonResponse(400, { error: "'makers-conversation-id' header is required" });
	}

	// 索引从本站静态文件拉，源站取固定配置（请求头里的 host 是平台内部域名，见 find/_corpus.ts）
	const origin = siteOrigin(rawEnv);
	// 元宝搜索走云 API 的 TC3 签名，需要成对的 SecretId / SecretKey；缺一个就当联网不可用
	const wsaSecretId = typeof rawEnv?.WSA_SECRET_ID === 'string' ? rawEnv.WSA_SECRET_ID.trim() : '';
	const wsaSecretKey = typeof rawEnv?.WSA_SECRET_KEY === 'string' ? rawEnv.WSA_SECRET_KEY.trim() : '';
	const webEnabled = Boolean(wsaSecretId && wsaSecretKey);

	// 只有最新一轮的图会被真的送进模型；更早的轮次换成占位文本。
	// 不这么做的话每轮都重新抓图计费，3 张 base64 ≈ 3~5k tokens，多聊几轮就撑爆 MAX_HISTORY_TOKENS。
	const latestIndex = clean.lastIndexOf(latest);
	const latestImages = (latest.images ?? []).slice(0, MAX_IMAGES_PER_TURN);
	const droppedNotice = droppedImages
		? `${droppedImages} 张图片太大（单张上限 ${Math.round(MAX_DATA_URL_CHARS / 1024 / 1024)}MB），这次没发给模型，只能按文字回答。`
		: '';
	// 全站悬浮面板在文章页会把正文递上来；/chat/ 页面不带，所以这里通常是 null
	const article = buildArticleCtx(body);
	const system = buildSystemPrompt(
		origin,
		webEnabled,
		normalizeChatPersonaSettings({
			persona: body.persona,
			customPrompt: body.customPrompt,
		}),
		article,
	);

	const contextTokens = resolveTokenBudget(rawEnv?.LLM_CONTEXT_TOKENS, MODEL_CONTEXT_TOKENS, {
		min: MIN_CONTEXT_TOKENS,
		max: MAX_CONTEXT_TOKENS,
	});
	const historyTokens = Math.min(
		resolveTokenBudget(rawEnv?.LLM_HISTORY_TOKENS, MAX_HISTORY_TOKENS, {
			min: MIN_HISTORY_TOKENS,
			max: MAX_HISTORY_TOKENS_LIMIT,
		}),
		Math.max(MIN_HISTORY_TOKENS, contextTokens - MIN_CONTEXT_TOKENS),
	);

	// 历史按预算从最新往回保留：以「user + 它的 assistant」整轮为原子，不拆散、不留孤立的
	// assistant；toolTrace 的字符成本也计入 token 估算。单轮超长的输入先截断。
	// 图片 URL 不计入字符预算（图按张算，按字符算会低估），只在最后拼装时才带上。
	const capped: ChatTurn[] = clean.map((m, i) => {
		const text = m.images?.length && i !== latestIndex ? stripImagesFromText(m.content) : m.content;
		return {
			role: m.role,
			content: text.length > MAX_USER_TURN_CHARS ? text.slice(0, MAX_USER_TURN_CHARS) : text,
			images: i === latestIndex ? latestImages : [],
			...(m.toolTrace?.length ? { toolTrace: m.toolTrace } : {}),
		};
	});
	const keptBase = selectHistoryRounds(
		capped,
		(turn) => estimateHistoryTurnTokens(turn.content, turn.toolTrace, estimateTokens),
		{
			contextTokens,
			maxHistoryTokens: historyTokens,
			systemTokens: estimateTokens(system),
		},
	);

	// 线上跑的都是多模态模型，不再读 LLM_VISION_* 之类的开关：
	// 一律乐观带图发送，万一上游否掉（见 _agent-loop 的降级），本次实例记住、
	// 后续请求直接按纯文本走。
	const visionOk = visionState.visionOk !== false;

	logger.log(
		'POST /assistant conv=%s web=%s article=%s turns=%d(kept %d) images=%d vision=%s latest=%s',
		conversationId,
		webEnabled ? 'on' : 'off',
		article ? article.slug || '-' : 'none',
		clean.length,
		keptBase.length,
		latestImages.length,
		visionState.visionOk === undefined ? 'unknown' : String(visionState.visionOk),
		String(body.query ?? latest.content).slice(0, 80),
	);

	const agentEnv = getAgentEnv(rawEnv);
	// parts 记下文字与工具结果的先后顺序，落库后刷新页面才能把播放卡 / 文章卡画回来
	const collector: ToolLoopCollector = { text: '', parts: [] };

	async function* run(signal?: AbortSignal) {
		// ctx 在这里建：abort signal 只有这一层拿得到，元宝搜索的请求要跟着它一起被掐掉
		const ctx: ChatCtx = {
			wsaSecretId,
			wsaSecretKey,
			origin,
			loadPosts: (): Promise<PostRecord[]> => loadCorpus(origin),
			loadNotes: (): Promise<NoteCorpus> => loadNotes(origin),
			article,
			seen: new Set<string>(),
			// 同一 URL 在这轮里只抓一次：Promise 一起缓存，重复调用共享同一份结果（参考电台 heard 的写法）
			readPages: new Map(),
			readPageCalls: 0,
			// 电台的 id 白名单：只认本次请求里 radio_tracks 真正搜出来过的曲目
			heard: new Map(),
			// 串词要说的「此刻、你那儿」：平台给的 geo 优先，缺了用 IP 兜底（见 _ambience.ts）。
			// 运行时不一定注入 clientIp，再从 x-forwarded-for 兜一层。
			geo,
			clientIp:
				typeof clientIp === 'string' && clientIp.trim()
					? clientIp.trim()
					: request?.headers?.['x-forwarded-for']?.split(',')[0]?.trim(),
			timezone:
				typeof body.timezone === 'string' ? body.timezone.trim().slice(0, 64) : '',
			signal,
		};

		const notices: LoopNotice[] = [];
		if (droppedNotice) {
			notices.push({ level: 'warn', code: 'image_too_large', message: droppedNotice });
		}
		if (!webEnabled) {
			notices.push({
				level: 'info',
				code: 'web_disabled',
				message: '本次未启用联网，只能靠模型已有知识和站内检索回答（时效性内容可能不准）。',
			});
		}

		// 图床图片抓回来转 data URL：不把外链丢给模型，抓失败就记一条说明、跳过这张
		const dataUrls: string[] = [];
		const failed: string[] = [];
		if (latestImages.length) {
			// data URL 已经就绪，别再走 fetch（fetchImageAsDataUrl 只认 http/https，喂它会返回 null）；
			// 外链那条老路径留着，兼容浏览器缓存里还没换过来的旧会话
			const fetched = await Promise.all(
				latestImages.map((url) =>
					isDataImageUrl(url) ? Promise.resolve(url) : fetchImageAsDataUrl(url, { signal }),
				),
			);
			for (let i = 0; i < fetched.length; i++) {
				const dataUrl = fetched[i];
				if (dataUrl) dataUrls.push(dataUrl);
				else failed.push(latestImages[i]);
			}
			if (failed.length) {
				notices.push({
					level: 'warn',
					code: 'image_failed',
					message: `${failed.length} 张图片没能取回（可能超时或超出 8MB），这次只能按文字回答。`,
				});
			}
			if (!visionOk && dataUrls.length > 0) {
				notices.push({
					level: 'warn',
					code: 'vision_disabled',
					message: '当前模型读不了图，会把图片链接发过去，用文字继续聊。',
				});
			}
		}

		// 把抓到的图挂到最后一轮用户消息上；无图时 buildUserContent 原样返回字符串。
		// 历史 assistant 轮的 toolTrace 原样带上，_agent-loop 会把它展开成 assistant(tool_calls) + tool 消息。
		const lastUser = [...keptBase].reverse().find((m) => m.role === 'user');
		const history: HistoryWithTrace[] = keptBase.map((m) => {
			if (m !== lastUser) {
				const entry: HistoryWithTrace = { role: m.role, content: m.content };
				if (m.role === 'assistant' && m.toolTrace?.length) entry.toolTrace = m.toolTrace;
				return entry;
			}
			if (!dataUrls.length) {
				// 一张图都没取到：把失败链接附在文字后面，模型至少能顺着链接说两句
				const note = failed.length ? `\n\n${buildImageNote(failed)}` : '';
				return { role: m.role, content: `${m.content}${note}`.trim() };
			}
			const text = m.content.trim() ? m.content : '请描述这张图片。';
			const extra = failed.length ? `\n\n${buildImageNote(failed)}` : '';
			return { role: m.role, content: buildUserContent({ text: `${text}${extra}`, images: dataUrls, visionOk }) };
		});

		// 用户消息先落库：图片走 metadata.images，正文里只留文字（纯图就写一句占位）。
		// 不要把 data URL 拼进 content —— 会被 MAX_USER_TURN_CHARS 截成无效串，
		// 也让前端回捞图片的正则跑进 base64 里（见 IMAGE_PLACEHOLDER 的注释）。
		const userContent = latestImages.length ? latest.content.trim() || IMAGE_PLACEHOLDER : latest.content;
		await store
			?.appendMessage?.({
				conversationId,
				role: 'user',
				content: userContent,
				...(latestImages.length ? { metadata: { images: latestImages } } : {}),
			})
			.catch((e: unknown) => logger.error('appendMessage(user) failed', (e as Error).message));

		try {
			yield* runToolLoop({
				env: agentEnv,
				system,
				history,
				tools: TOOLS,
				ctx,
				signal,
				collector,
				logger,
				notices,
				// maxIterations 是「含最后一轮不给工具的收尾轮」的总请求数，不是工具轮数。
				// 电台全链路要 4 次调用：题材词先 web_search 查风格 → radio_tracks 找歌 →
				// radio_ambience 查此刻 → 至少一首 radio_play 出卡，之后还要一轮写串词。
				// 默认 4（只能调 3 轮工具）正好卡在第 4 次上，原先那里静默丢弃、播放卡出不来。
				// /assistant 是通用助手，问题可能要多步工具链（web_search → read_page → 再搜 / 站内
				// 检索 + 读文章），提高到 10：多步工具链有足够余量，loop 也会每轮向模型注入
				// 剩余可调用轮次提示，让它知道何时该收尾。
				maxIterations: 10,
				// 带文章时 read_article 得装得下一整篇正文，累计上限要跟 /find 一样放宽
				maxToolContextChars: article ? MAX_TOOL_CONTEXT_CHARS_WITH_ARTICLE : MAX_TOOL_CONTEXT_CHARS_PLAIN,
				onVisionUnsupported: () => {
					visionState.visionOk = false;
				},
			});
		} finally {
			const finalText = stripDsml(collector.text).trim();
			// 工具结果跟着一起落库（metadata.parts）：正文只存了模型说的话，
			// 播放卡 / 文章卡的原始数据不存的话，刷新一次就只剩「卡已经出好了」。
			// 超出体积上限的 content 已经在 collector 里被清空。
			const parts = (collector.parts ?? [])
				.map((part) =>
					part.kind === 'tool'
						? {
								kind: 'tool',
								id: part.id,
								name: part.name,
								args: part.args,
								summary: part.summary,
								content: part.content,
								ok: part.ok,
							}
						: { kind: 'text', content: stripDsml(part.content) },
				)
				.filter((part) => part.kind === 'tool' || part.content.trim());
			// 模型一个字都没说、只出了卡片时也要存 —— 否则整轮对话在历史里消失
			if (finalText || parts.some((part) => part.kind === 'tool')) {
				await store
					?.appendMessage?.({
						conversationId,
						role: 'assistant',
						content: finalText,
						...(parts.length ? { metadata: { parts } } : {}),
					})
					.catch((e: unknown) => logger.error('appendMessage(assistant) failed', (e as Error).message));
			}
		}
	}

	return createSSEResponse(run, request?.signal as AbortSignal | undefined);
}
