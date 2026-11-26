// 图片进上下文、视觉能力判定与降级。
//
// 刻意不引任何三方包（原因见 _model.ts 顶部说明：线上 agent 运行时裁剪过外部依赖，
// 顶层 import 解析不到会让整个 agent bundle 在加载期崩掉）。这里只依赖全局 fetch。
//
// 三条硬约束：
// 1. 无图时必须原样返回入参字符串（不是 content array），现有纯文本对话字节级不变；
// 2. 只有最后一轮带图，历史轮次换成占位文本 —— 否则多轮下来 base64 会撑爆上下文预算；
// 3. 模型视觉能力未知（@makers/deepseek-v4-flash 文档没声明多模态），所以默认乐观发送，
//    失败再降级，不能假设它一定支持。

export type UserContent = string | ContentPart[];

export type ContentPart =
	| { type: 'text'; text: string }
	| { type: 'image_url'; image_url: { url: string } };

export const OMITTED_IMAGE_NOTE = '[历史消息中的图片已省略]';

/** 单张图的下载超时与体积上限（超限直接不发，宁可少一张也别拖垮整轮） */
export const IMAGE_FETCH_TIMEOUT_MS = 15_000;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

const MIME_BY_EXT: Record<string, string> = {
	png: 'image/png',
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	webp: 'image/webp',
	gif: 'image/gif',
	avif: 'image/avif',
};

export interface BuildUserContentOptions {
	/** 本轮用户输入的文字 */
	text: string;
	/** 已转成 data URL 的图片；为空等价于「无图」 */
	images?: string[];
	/** 模型能不能读图 */
	visionOk?: boolean;
}

/**
 * 组装本轮 user content。
 *
 * - 无图：返回 string，与改造前完全一致；
 * - 有图且能读图：1×text + N×image_url（**data URL**，base64 内联）；
 * - 有图但不能读图：纯文本 + 图片链接 + 一句说明，仍然能顺着链接讲。
 */
export function buildUserContent(opts: BuildUserContentOptions): UserContent {
	const text = String(opts.text ?? '');
	const images = (opts.images ?? []).filter((u): u is string => typeof u === 'string' && !!u);
	if (!images.length) return text;
	if (opts.visionOk === false) {
		return `${text}\n\n${buildImageNote(images)}`.trim();
	}
	const parts: ContentPart[] = [];
	if (text.trim()) parts.push({ type: 'text', text });
	for (const url of images) parts.push({ type: 'image_url', image_url: { url } });
	return parts;
}

/** 不能读图 / 图没取到时，把链接与说明拼成纯文本，让模型至少能说「我看不到，链接在这」 */
export function buildImageNote(urls: string[]): string {
	const list = urls.filter((u) => typeof u === 'string' && u.trim());
	if (!list.length) return '';
	const lines = [
		'（当前模型不能读图，以下是图片链接，可以顺着链接描述或让访客换个问题）：',
		...list.map((u, i) => `${i + 1}. ${u}`),
	];
	return lines.join('\n');
}

/** 老消息里只剩图片时，给占位提示用的一句话 */
export function isOmittedImageNote(content: unknown): boolean {
	return typeof content === 'string' && content.includes(OMITTED_IMAGE_NOTE);
}

function extOf(url: string): string {
	const clean = url.split(/[?#]/)[0];
	const dot = clean.lastIndexOf('.');
	return dot === -1 ? '' : clean.slice(dot + 1).toLowerCase();
}

/**
 * 去掉 url 里的图片，压成一句占位。用于历史轮次：只保留最后一轮的图。
 */
export function stripImagesFromText(text: string): string {
	return String(text ?? '')
		.replace(/!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g, OMITTED_IMAGE_NOTE)
		.replace(/\n{3,}/g, '\n\n')
		.trim();
}

/**
 * 上游 4xx 是不是「这条消息里带了图，我不认识」。
 *
 * 2026-11-21 换到 cpa.acetaffy.mom（OpenAI 兼容聚合网关）后实测：模型读不了这张图时
 * 上游只回一句 `[code=upstream_error] The request could not be completed.`，既没有
 * `image` 也没有 `content` 字样，状态码还是 400 —— 按旧的关键词表永远判不出来，
 * 结果是「图片被拒 → 不降级 → 整轮报 error_message」，访客看到的就是一句 400。
 *
 * 所以判定拆成两支：
 * 1. 报错里明确提到图像/多模态 → 一定算（信息最准）；
 * 2. 400/422 且**完全没给原因**（空 body，或只有 code=upstream_error 这类通用壳子）
 *    → 也算。这是保守规则：请求体被判不合法却不说为什么，多半就是 content array。
 *
 * 反过来，有具体原因的 4xx（上下文超长、参数写错、余额不足）必须排除——那些重试
 * 一次也还是失败，还会把真实错误吞成「模型不支持读图」。429/5xx 同理（暂时性错误）。
 */
const GENERIC_UPSTREAM_ERROR_RE = /upstream_error|the request could not be completed|internal_server_error|bad gateway/i;

export function isVisionRejection(status: number, detail: string): boolean {
	// 只看 400/422：429 限流、401/402 鉴权额度、5xx 都是暂时性/非请求体问题，
	// 关键词撞上了也不能降级——否则一次限流就会被记成「模型不能读图」。
	if (status !== 400 && status !== 422) return false;
	const lower = String(detail ?? '').trim().toLowerCase();
	if (/image_url|multimodal|multi-modal|vision|image input/.test(lower)) return true;
	// 有的网关只说 "content must be a string"
	if (/content/.test(lower) && /(image|array|string|invalid|unsupported)/.test(lower)) return true;
	// 空 body，或只有「上游挂了」这类没有信息量的壳子
	return !lower || GENERIC_UPSTREAM_ERROR_RE.test(lower);
}

export interface FetchImageOptions {
	signal?: AbortSignal;
	timeoutMs?: number;
	maxBytes?: number;
}

/**
 * 把图床上的图片抓回来转成 data URL。
 *
 * 不给模型传外链：图床对第三方抓取没有保证，远程 URL 抓取失败时错误也被上游吞掉，
 * 排查不了。服务端抓一次、按 base64 内联，失败就如实返回 null 让上层记一条说明。
 */
export async function fetchImageAsDataUrl(url: string, opts: FetchImageOptions = {}): Promise<string | null> {
	if (typeof url !== 'string' || !/^https?:\/\//i.test(url.trim())) return null;
	const timeoutMs = opts.timeoutMs ?? IMAGE_FETCH_TIMEOUT_MS;
	const maxBytes = opts.maxBytes ?? MAX_IMAGE_BYTES;

	const ctl = new AbortController();
	const timer = setTimeout(() => ctl.abort(), timeoutMs);
	const onAbort = () => ctl.abort();
	opts.signal?.addEventListener('abort', onAbort);

	try {
		const resp = await fetch(url, { signal: ctl.signal });
		if (!resp.ok) return null;
		const declared = Number(resp.headers.get('content-length') ?? '');
		if (Number.isFinite(declared) && declared > maxBytes) return null;

		const type = (resp.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
		const buf = new Uint8Array(await resp.arrayBuffer());
		if (!buf.byteLength || buf.byteLength > maxBytes) return null;

		const mime = type.startsWith('image/') ? type : (MIME_BY_EXT[extOf(url)] ?? 'image/jpeg');
		return `data:${mime};base64,${toBase64(buf)}`;
	} catch {
		return null;
	} finally {
		clearTimeout(timer);
		opts.signal?.removeEventListener('abort', onAbort);
	}
}

function toBase64(bytes: Uint8Array): string {
	// 运行时是 Node 20+，Buffer 一定在；没有就退回分段 btoa，避免大数组爆栈
	const B = (globalThis as { Buffer?: { from(b: Uint8Array): { toString(enc: string): string } } }).Buffer;
	if (B) return B.from(bytes).toString('base64');
	let binary = '';
	const chunk = 0x8000;
	for (let i = 0; i < bytes.length; i += chunk) {
		binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
	}
	return btoa(binary);
}

/** 前端直传的图片：`data:image/<mime>;base64,<...>` */
const DATA_IMAGE_RE = /^data:image\/[a-z0-9.+-]+;base64,/i;

/** 这个 src 是不是浏览器直传的 data URL（相对改造前那套图床外链） */
export function isDataImageUrl(src: unknown): boolean {
	return typeof src === 'string' && DATA_IMAGE_RE.test(src.trim());
}

/** 能进上下文的图片地址：图床外链（老会话，浏览器缓存里还没换过来）或 data URL */
const INCOMING_IMAGE_RE = /^(https?:\/\/|data:image\/[a-z0-9.+-]+;base64,)/i;

/**
 * 单张 data URL 的字符上限：纯 ASCII，字符数即过网字节数。
 *
 * 跟前端 `src/utils/chat-images.ts` 的 `MAX_DATA_URL_BYTES` 保持一致（1.5MB）——
 * 两边闸门不一样的话会出现「前端放行、服务端悄悄丢掉」，访客只会觉得模型瞎了。
 */
export const MAX_DATA_URL_CHARS = 1.5 * 1024 * 1024;

export interface NormalizedImages {
	/** 真正能发给模型的地址，顺序不变 */
	images: string[];
	/** 被体积闸门丢掉的张数（上层据此说一声，别让访客以为模型瞎了） */
	dropped: number;
}

/**
 * 过滤前端传上来的 `images`：只留合法来源，超大的 data URL 直接丢。
 *
 * data URL 没法像外链那样「先看 Content-Length 再决定要不要下」，它的体积就在字符串里，
 * 只能按长度卡。丢图不丢轮次 —— 文字照答，另发一条 notice 说明原因。
 */
export function normalizeIncomingImages(
	raw: unknown,
	opts: { maxPerTurn?: number; maxDataUrlChars?: number } = {},
): NormalizedImages {
	if (!Array.isArray(raw)) return { images: [], dropped: 0 };
	const maxPerTurn = Math.max(1, Math.floor(opts.maxPerTurn ?? 3));
	const maxChars = opts.maxDataUrlChars ?? MAX_DATA_URL_CHARS;
	const images: string[] = [];
	let dropped = 0;
	for (const item of raw) {
		if (typeof item !== 'string') continue;
		const url = item.trim();
		if (!INCOMING_IMAGE_RE.test(url)) continue;
		if (DATA_IMAGE_RE.test(url) && url.length > maxChars) {
			dropped += 1;
			continue;
		}
		images.push(url);
		if (images.length >= maxPerTurn) break;
	}
	return { images, dropped };
}

/** 本轮所有历史消息里的图片 URL（用于日志与失败说明，不参与上下文长度） */
export function collectImageUrls(messages: { images?: string[] }[]): string[] {
	const out: string[] = [];
	for (const m of messages) for (const u of m.images ?? []) if (!out.includes(u)) out.push(u);
	return out;
}
