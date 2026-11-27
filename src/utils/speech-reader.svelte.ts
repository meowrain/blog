/// <reference types="svelte" />

/**
 * 「朗读这条回答」的播放控制：切段 → 按条缓存 → 逐段合成播放。
 *
 * 为什么独立成 store 而不是塞进 ChatPanel：
 * 状态要跨「点按钮」「切会话」「组件卸载」「电台岔进来」四件事保持一致，
 * 一块能自己收尾的状态机比散在模板里的几个布尔量可靠。
 *
 * ## 三条硬约束（前两条来自 speech.ts 的头注释）
 *
 * 1. **手势解锁必须同步**。`startReading()` 的首行（任何 await 之前）就调
 *    `unlockSpeech()`，所以调用方要把它写在 `click` 处理函数的同步段里，
 *    不能 `await` 点什么再调 —— 等 mp3 合成回来（1–2 秒）手势早没了，play() 会被拦。
 *    注意顺序是**先 stop（含 cancelSpeech）再 unlockSpeech**：反过来取消会把刚铺好的
 *    静音 src 一起摘掉，授权也一起丢。
 * 2. **停止要彻底**。`stopReading()` 走 `cancelSpeech()`（掐 fetch、掐 <audio>、
 *    掐 speechSynthesis），不是只 pause 当前这一段。但「被电台顶掉」这种收尾
 *    反而**不能**调 cancelSpeech —— 那会把电台刚开口的串词一起掐死。
 * 3. **合成失败不静默换音色**。云端失败会先明说一句，剩余段落才退到浏览器语音，
 *    否则用户只会觉得「音色突然变机械了」而不知道发生了什么。
 *
 * ## 与电台的关系
 *
 * `cloudAudio` 是 speech.ts 里的模块级单例，电台串词与朗读共用。于是：
 * - 电台开始念串词 → 它先 `cancelSpeech()` 再抢同一个 `<audio>`：代次一变、
 *   元素 src 被换掉，这里立刻收尾，不会有两段声音叠着；
 * - 朗读中途电台切歌 → 同上；
 * - 电台念串词时点朗读 → `startReading()` 先 `cancelSpeech()`，串词立刻停。
 * 也就是**天然互斥，后说话的一方赢**，代价是没有任何提示音之外的过渡。
 * 见 PR 里的实测记录。
 */

import {
	SpeechSynthError,
	cancelSpeech,
	playSpeechBuffer,
	speakLocally,
	speechGeneration,
	synthesizeSpeech,
	unlockSpeech,
} from "./speech";
import {
	SPEECH_MAX_CHARS,
	SpeechAudioCache,
	speechSegments,
} from "./speech-core";

export type ReadStatus = "idle" | "loading" | "reading";

export type ReaderState = {
	status: ReadStatus;
	/** 正在朗读的那条消息，形如 `会话id#消息下标`（由调用方拼） */
	key: string;
	/** 已念到第几段（从 0 起） */
	index: number;
	/** 一共几段 */
	total: number;
	/** 开始朗读那一刻的口播文本「有效字数」，用来判断内容有没有更新 */
	snapshotChars: number;
};

export const reader: ReaderState = $state({
	status: "idle",
	key: "",
	index: 0,
	total: 0,
	snapshotChars: 0,
});

/** 段间停顿：一口气念下来像念经，留一点呼吸 */
const SEGMENT_GAP_MS = 180;
/** 同一 IP 每小时 20 次合成，按条缓存能省下重复朗读（见 speech-core.ts 的类注释） */
const cache = new SpeechAudioCache<ArrayBuffer>(10);

/** 每次 start / stop 自增：异步链路里靠它判断「这一轮还算不算数」 */
let runId = 0;
/** 当前这一轮的合成取消信号：停止时把在飞的 fetch 一起断掉，不留后手 */
let abortCtl: AbortController | undefined;

export type NoticeFn = (level: "info" | "warn", message: string) => void;

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isReadingKey(key: string): boolean {
	return reader.status !== "idle" && reader.key === key;
}

/** 去掉空白后的长度：判断「内容有没有变多」的便宜口径，不跑清洗正则 */
function effectiveChars(text: string): number {
	return text.replace(/\s+/g, "").length;
}

/**
 * 这条回答的内容和开始朗读时不一样了吗？
 *
 * 比的是「去掉空白后的长度」，不是逐字比对：这里会被流式追加的每个 token 触发，
 * 跑一遍 Markdown 清洗太重；而用户真正关心的只是「我念的是不是最新那一版」。
 */
export function isStaleReading(key: string, markdown: string): boolean {
	if (!isReadingKey(key)) return false;
	return effectiveChars(markdown) !== reader.snapshotChars;
}

/** 只收自己的摊子：状态清零、在飞的合成请求断掉，**不碰**共用的 <audio> */
function resetLocal(): void {
	runId += 1;
	try {
		abortCtl?.abort();
	} catch {
		/* 忽略 */
	}
	abortCtl = undefined;
	reader.status = "idle";
	reader.key = "";
	reader.index = 0;
	reader.total = 0;
	reader.snapshotChars = 0;
}

/** 彻底停：切会话、离开页面、会话被删 / 清空、用户再点一次，全走这里 */
export function stopReading(): void {
	resetLocal();
	// 只有这里走 cancelSpeech：它幂等，而且是唯一能把「未完成的 fetch + 共用的
	// <audio> + speechSynthesis」三处一起收拾干净的地方。电台串词也会被一起掐掉，
	// 这正是「点朗读时先停电台」想要的效果。
	cancelSpeech();
}

/**
 * 开始朗读一条回答。
 *
 * **必须在 click 的同步段里调用**（首行就会 unlockSpeech，见模块注释）。
 */
export function startReading(options: {
	key: string;
	markdown: string;
	onNotice?: NoticeFn;
}): void {
	const notice = options.onNotice ?? (() => {});
	// 1) 先把上一轮（可能是电台串词）掐掉，再解锁：顺序反了会把静音 src 一起摘掉
	stopReading();
	// 2) 解锁紧跟其后，且中间不能有 await —— 这里已经是 click 的同步段
	unlockSpeech();
	const segments = speechSegments(options.markdown, SPEECH_MAX_CHARS);
	if (!segments.length) {
		notice("info", "这条没什么可念的（只有代码块或空白）。");
		return;
	}

	const mine = ++runId;
	abortCtl = new AbortController();
	reader.status = "loading";
	reader.key = options.key;
	reader.index = 0;
	reader.total = segments.length;
	// 快照记的是**原文**的有效字数：比较时也拿原文比，才不会「清洗后的长度 vs
	// 带 Markdown 的长度」永远不等
	reader.snapshotChars = effectiveChars(options.markdown);
	void run(mine, options.key, segments, abortCtl.signal, notice);
}

/** 逐段：缓存命中直接播，未命中才合成；下一段在念当前段时就开始合成 */
async function run(
	mine: number,
	key: string,
	segments: string[],
	signal: AbortSignal,
	notice: NoticeFn,
): Promise<void> {
	const generation = speechGeneration();
	let local = false;
	let prefetched: Promise<ArrayBuffer | null> | null = null;

	const synthesizeAt = async (index: number): Promise<ArrayBuffer | null> => {
		const segment = segments[index];
		const hit = cache.get(key, segment);
		if (hit) return hit;
		try {
			const buffer = await synthesizeSpeech(segment, signal);
			// 合成回来时这一轮可能已经被取消：不写缓存，免得把废料留在里面
			if (mine === runId) cache.set(key, segment, buffer);
			return buffer;
		} catch (error) {
			if (mine !== runId) return null;
			const status =
				error instanceof SpeechSynthError ? error.status : undefined;
			notice(
				"warn",
				status === 429
					? "云端语音这小时合成次数用完了，剩下的用系统语音念（音色会变）。"
					: `云端语音暂时不可用（${error instanceof Error ? error.message : "未知原因"}），剩下的用系统语音念。`,
			);
			local = true;
			return null;
		}
	};

	for (let index = 0; index < segments.length; index++) {
		if (mine !== runId) return;
		reader.index = index;

		if (local) {
			// 已经退到浏览器语音：后半段没必要再每段发一次注定失败的请求
			await speakLocally(segments.slice(index).join(""));
			break;
		}

		const buffer = prefetched ? await prefetched : await synthesizeAt(index);
		prefetched = null;
		if (mine !== runId) return;
		if (!buffer) {
			// 合成失败：把剩下的连成一串交给浏览器语音，别一段段地失败一遍
			await speakLocally(segments.slice(index).join(""));
			break;
		}

		// 念这一段的同时把下一段合成好，段间就不会卡一两秒
		if (index + 1 < segments.length) prefetched = synthesizeAt(index + 1);

		await sleep(SEGMENT_GAP_MS);
		if (mine !== runId) return;
		reader.status = "reading";
		const outcome = await playSpeechBuffer(buffer, segments[index].length);
		if (mine !== runId) return;
		if (outcome === "done") continue;

		if (outcome === "aborted") {
			// 自己没喊停却被顶掉：电台开始念串词 / 切歌，它走的是同一个 speech.ts
			// 单例（cancelSpeech + 同一个 <audio>）。谁后说话谁赢，这里老实收尾。
			// **只收自己的摊子**：这一步绝不能调 cancelSpeech，否则会把电台刚开口的
			// 串词一起掐死 —— 「朗读停了，电台也没声」比两个声音叠着更糟。
			const taken = speechGeneration() !== generation;
			resetLocal();
			notice(
				"info",
				taken
					? "朗读停了：电台开始播放，两个声音共用同一条音频通道。"
					: "朗读被打断了，再点一次「朗读」可以重来。",
			);
			return;
		}

		// failed：这段放不出来（自动播放被拦、浏览器不支持这种音频）。别当成念完了
		// 继续往下走 —— 那样用户会以为「后面几段没声音」，这里退回浏览器合成把剩下的念完。
		notice("warn", "这段音频放不出来，改用系统语音念剩下的。");
		await speakLocally(segments.slice(index).join(""));
		break;
	}

	// 正常念完：清掉状态，但缓存留着（同一条再点一次不再请求）
	if (mine !== runId) return;
	abortCtl = undefined;
	reader.status = "idle";
	reader.key = "";
	reader.index = 0;
	reader.total = 0;
	reader.snapshotChars = 0;
}
