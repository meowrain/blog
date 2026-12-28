/**
 * /chat/ 图片输入的纯逻辑：压缩档位、体积闸门、请求体清洗。
 * 零依赖、无 DOM，方便在 Node 里直接跑单测（见 tests/chat-images.test.ts）。
 *
 * 为什么体积闸门必须在浏览器里：图片现在是**浏览器直接 base64 塞进请求体**，
 * 不再经图床中转，而平台对 Cloud Functions 的请求体有 6MB 上限
 * （撞上去是 500，不是一句提示）。而 `createImageBitmap` / `OffscreenCanvas` 不可用时
 * （旧 Safari、微信内置浏览器）压缩整段会退化成"原样返回原图" —— 5MB 原图 base64 后 6.7MB，
 * 必撞上限。所以"压完再看一眼多大"这件事只能在这里做，服务端兜不住。
 */

import type { MirrorTurn } from "./chat-core";

/** 单张原图上限：用户选文件时的第一道门 */
export const MAX_SOURCE_BYTES = 5 * 1024 * 1024;

/** 一条消息最多几张图 */
export const MAX_IMAGES_PER_TURN = 3;

/** 压缩起点：最长边与 JPEG 质量 */
export const MAX_IMAGE_EDGE = 1024;
export const JPEG_QUALITY = 0.85;

/**
 * 单张 data URL 的字符上限。
 *
 * 过网的就是这串 base64（纯 ASCII），字符数即字节数。1.5MB 对"最长边 1024 的 JPEG"
 * 来说很宽松（实测 6 张真实图片压完平均 59KB、最大 92KB），只用来拦异常放大的图。
 * 服务端 `agents/_multimodal.ts` 的 `MAX_DATA_URL_CHARS` 与这个值必须一致，
 * 否则会出现"前端放行、服务端悄悄丢掉"。
 */
export const MAX_DATA_URL_BYTES = 1.5 * 1024 * 1024;

/** 一整轮图片合计的预算：给文字和工具结果留余量，不贴着 6MB 走 */
export const MAX_TURN_IMAGE_BYTES = 3 * 1024 * 1024;

export interface CompressStep {
	/** 最长边（像素） */
	edge: number;
	/** JPEG 质量 0-1 */
	quality: number;
}

/**
 * 压缩档位：从最清楚的一档往下退。
 *
 * 第一档是正常路径；后面几档只在"压完还是太大"时才用上，最多再试三档。
 * 序号越小画质越好，单测里钉住了这个单调性 —— 别插一条中间的档位把它弄乱。
 */
export const COMPRESS_LADDER: readonly CompressStep[] = [
	{ edge: MAX_IMAGE_EDGE, quality: JPEG_QUALITY },
	{ edge: 896, quality: 0.75 },
	{ edge: 768, quality: 0.65 },
	{ edge: 640, quality: 0.55 },
];

const DATA_IMAGE_RE = /^data:image\/[a-z0-9.+-]+;base64,/i;

/** 是不是浏览器直接内联的 data URL（跟外链图床的 https 地址相对） */
export function isDataImageUrl(value: unknown): boolean {
	return typeof value === "string" && DATA_IMAGE_RE.test(value.trim());
}

/**
 * data URL 过网时占多少字节。
 *
 * 直接取字符串长度：真正经过边界的就是这串 base64（纯 ASCII），字符数=字节数。
 * 不要解 base64 去算"原始图片多大"——闸门要卡的是请求体，跟解码后的大小无关。
 */
export function dataUrlBytes(dataUrl: string): number {
	return typeof dataUrl === "string" ? dataUrl.length : 0;
}

/** 一组 data URL 合计多少字节 */
export function totalImageBytes(list: readonly string[]): number {
	let sum = 0;
	for (const url of list) sum += dataUrlBytes(url);
	return sum;
}

/**
 * 体积闸门的判定结果。
 *
 * `scope` 区分两种超限：`image` 是这一张本身太大（还能再压一档试试），
 * `turn` 是整轮合计超了（再压也救不回来，只能少选几张）。调用方据此决定要不要重试。
 */
export type ImageBudgetVerdict =
	| { ok: true }
	| { ok: false; scope: "image" | "turn"; message: string };

function mb(bytes: number): string {
	return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}

/**
 * 这张图能不能加进这一轮。
 *
 * 两级闸门：单张 ≤ `perImage`，加上已有的合计 ≤ `perTurn`。超了给一句人话，
 * 调用方原样丢给 `pushNotice` —— 拒绝要说得清楚，不能静默发出去再等 500。
 */
export function checkImageBudget(
	existing: readonly string[],
	candidate: string,
	opts: { perImage?: number; perTurn?: number } = {},
): ImageBudgetVerdict {
	const perImage = opts.perImage ?? MAX_DATA_URL_BYTES;
	const perTurn = opts.perTurn ?? MAX_TURN_IMAGE_BYTES;
	const size = dataUrlBytes(candidate);
	if (size > perImage) {
		return {
			ok: false,
			scope: "image",
			message: `压缩后还有 ${mb(size)}，超过单张 ${mb(perImage)} 的上限。`,
		};
	}
	const total = totalImageBytes(existing) + size;
	if (total > perTurn) {
		return {
			ok: false,
			scope: "turn",
			message: `一条消息的图片合计 ${mb(total)}，超过 ${mb(perTurn)} 的预算，少选一张再试。`,
		};
	}
	return { ok: true };
}

/**
 * 组装给 `/assistant` 的 messages：**只有最后一条 user 消息带 images**，
 * assistant 轮的 `toolTrace` 原样带上（浅拷贝，避免把 `$state` 代理的数组引用
 * 直接交给 fetch/JSON）。
 *
 * 服务端本来就只读最新一轮的图（`agents/assistant/index.ts` 的 `latestImages`），
 * 历史轮次带图只会被丢掉。而请求体是整份 mirror —— 换成 data URL 之后，
 * 第 n 轮就是 n 份 base64：几张 0.2MB 的图聊五轮就撞平台 6MB 上限。
 * 所以发之前统一摘掉旧轮的 `images`，别把这行"优化"回去。
 */
export function mirrorForRequest(mirror: readonly MirrorTurn[]): MirrorTurn[] {
	let lastUser = -1;
	for (let i = mirror.length - 1; i >= 0; i--) {
		if (mirror[i].role === "user") {
			lastUser = i;
			break;
		}
	}
	return mirror.map((turn, i) => {
		// 返回新对象：调用方拿到的是 $state 里的代理，别把数组里的原对象改了
		const out: MirrorTurn = { role: turn.role, content: turn.content };
		if (i === lastUser && turn.images?.length)
			out.images = [...turn.images];
		if (turn.toolTrace?.length)
			out.toolTrace = turn.toolTrace.map((t) => ({ ...t }));
		return out;
	});
}
