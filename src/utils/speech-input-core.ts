/**
 * /chat 语音输入的纯逻辑：状态机 + 把识别文本并进草稿。
 *
 * 组件（`components/chat/ChatPanel.svelte`）只负责碰 DOM 和 Web Speech API，
 * 这里不碰 window —— 于是状态迁移与文本拼接能在 node 里直接测（`tests/speech-input.test.ts`）。
 *
 * ## 为什么状态要单独抽出来
 *
 * 一次「说一句」的生命周期里，`onresult` / `onend` / `onerror` 三个回调会互相插队：
 * iOS Safari 不支持 `continuous`，停顿就 `onend`，而用户并没有要停；识别成功定稿之后
 * 也不能再被后续的 `onend` 追着追加一遍。状态机把这些岔口写成显式迁移，
 * 组件里就只剩「照着返回值改状态」。
 */

/**
 * idle  = 没在听
 * listening = 正在听（可能中间结果一直在刷）
 * finalizing = 用户主动按了停 / 点了发送，等最后一次定稿回来再收摊
 *
 * `finalizing` 期间新到的中间结果仍然要显示，但 `onend` 不再自动续听 ——
 * 否则「点了停却还在听」。
 */
export type VoiceState = "idle" | "listening" | "finalizing";

export type VoiceEvent =
	/** 用户点了麦克风 */
	| "start"
	/** 用户再点一次（或点发送） */
	| "stop"
	/** 浏览器把 `onend` 给了我们 */
	| "end"
	/** 出错：权限被拒、没听到声音、网络断开等 */
	| "error";

/**
 * 一次迁移的结果。
 *
 * - `next`：迁移之后的状态
 * - `restart`：要不要重新 `start()` 续听（iOS 停顿触发的 `onend` 走这条）
 * - `flush`：这次是否该做「定稿收尾」（自动发送 / 光标归位）
 */
export type VoiceTransition = {
	next: VoiceState;
	restart: boolean;
	flush: boolean;
};

/**
 * 状态迁移。
 *
 * `restart` 只在 `listening + end` 出现：用户没喊停，浏览器的 `onend` 只是「这一段说完了」。
 * 其余组合的 `end` 都算收摊，尤其 `finalizing + end` —— 那是用户点的停，续听就成了死循环。
 */
export function voiceTransition(
	state: VoiceState,
	event: VoiceEvent,
): VoiceTransition {
	switch (event) {
		case "start":
			// 已经在听就不重复开（重复 start 在部分实现里会直接抛 InvalidStateError）
			if (state === "listening")
				return { next: state, restart: false, flush: false };
			return { next: "listening", restart: false, flush: false };
		case "stop":
			if (state === "idle")
				return { next: "idle", restart: false, flush: false };
			// 从 listening 进 finalizing：还留着在飞的那一次识别，等它的定稿
			return { next: "finalizing", restart: false, flush: false };
		case "end":
			if (state === "listening")
				return { next: "listening", restart: true, flush: false };
			if (state === "finalizing")
				return { next: "idle", restart: false, flush: true };
			return { next: "idle", restart: false, flush: false };
		case "error":
			// 出错一律回到 idle 且做收尾：已经定稿的那几段文本要留在输入框里
			return { next: "idle", restart: false, flush: state !== "idle" };
	}
}

/** 汉字与中文标点都算「中文那一侧」：判断要不要补空格 */
function isCjk(ch: string): boolean {
	return /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(
		ch,
	);
}

/**
 * 中文标点：跟谁都能贴在一起。
 *
 * 「先问一句：」+「Redis 怎么做」拼成「先问一句： Redis」多一个空格很难看 ——
 * 全角标点本身就是分隔符，不需要再从英文借一个。
 */
function isCjkPunct(ch: string): boolean {
	return /[\u3000-\u303f\uff01-\uff20\uff3b-\uff40\uff5b-\uff65]/.test(ch);
}

/**
 * 把一段识别文本并进已有草稿。
 *
 * 规则（Issue #65 第 4 条）：
 * - 不覆盖用户已输入的内容，识别文本一律追加在末尾；
 * - 中文与中文之间不补空格；
 * - 与已有英文 / 数字 / 换行相邻时至少留一个空格；
 * - 空文本原样返回草稿（不要在没听清的时候把光标搞乱）。
 *
 * 草稿为空时直接返回修剪过的识别文本 —— 但**保留换行**，用户手动分段落时有用。
 */
export function mergeTranscript(draft: string, finalText: string): string {
	const add = finalText.trim();
	if (!add) return draft;
	const base = draft.replace(/[ \t]+$/u, "");
	if (!base.trim()) return add;
	const prev = base.slice(-1);
	const nextChar = add.slice(0, 1);
	// 草稿已有换行结尾：识别文本直接另起一行，别再怼一个空格上去
	if (prev === "\n" || prev === "\r") return `${base}${add}`;
	// 全角标点本身就是分隔符：接在它后面（或它接在前面）不用再补空格
	if (isCjkPunct(prev) || isCjkPunct(nextChar)) return `${base}${add}`;
	// 中文接中文：脱口说出的下一句不该被空格隔开。
	// 只有一侧是中文时反而要留空格 —— 「用 Redis」+「解释一下」拼成
	// 「用 Redis解释一下」读起来是黏的。
	if (isCjk(prev) && isCjk(nextChar)) return `${base}${add}`;
	return `${base} ${add}`;
}

/**
 * 用户在识别中途改过输入框：算出「他自己写的那部分」。
 *
 * 中间结果是临时叠在草稿上显示的，用户在这期间一动键盘，得先把那截撤掉，
 * 否则「用户新写的字 + 正在刷新的中间结果」会互相覆盖，越听越乱。
 *
 * `suffix` 是当前叠在草稿末尾的那段中间结果（含可能补出来的空格）。
 * 输入框末尾仍是这段就剪掉；用户已经把光标挪到别处改过了，就原样返回 ——
 * 这时候识别文本按「追加」处理，一个字都不丢。
 */
export function rebaseDraft(current: string, suffix: string): string {
	if (!suffix) return current;
	return current.endsWith(suffix)
		? current.slice(0, current.length - suffix.length)
		: current;
}

/**
 * 停止之后草稿该长什么样：把这次已经定稿的识别文本结算进去。
 *
 * 为什么不是「结束时就 merge 一次」：`onresult` 是流式的，同一句会反复回来
 * （中间结果 → 定稿结果）。组件按 `resultIndex` 记住「哪些已经结算过」，
 * 这个函数只负责把**还没结算的定稿**（`pending`）拼上去，避免同一句追加两遍。
 */
export function flushTranscript(draft: string, pending: string[]): string {
	let next = draft;
	for (const piece of pending) next = mergeTranscript(next, piece);
	return next;
}

/** 这次识别要发给浏览器的参数；`continuous` 在 iOS 上会被忽略，靠 onend 续听兜底 */
export const SPEECH_INPUT_OPTIONS = {
	lang: "zh-CN",
	interimResults: true,
	continuous: true,
} as const;

/** 「自动发送」开关的 localStorage key（Issue #65 第 6 条） */
export const VOICE_AUTOSEND_KEY = "eo_chat_voice_autosend";

/** 读自动发送开关：脏数据一律当关，坏掉的 localStorage 不该让麦克风点不动 */
export function readAutoSend(raw: string | null): boolean {
	return raw === "1" || raw === "true";
}

/** 存自动发送开关的值；用 "1" / "0" 而不是 JSON，和仓里其它开关一致 */
export function writeAutoSend(on: boolean): string {
	return on ? "1" : "0";
}

/**
 * 哪些错误该静默回到 idle。
 *
 * `no-speech`（没听到声音）与 `aborted`（被我们自己 stop() 掐掉）是正常路径：
 * 用户说话前清了清嗓子、或者按了停，弹「识别失败」纯属打扰。
 */
export function isSilentSpeechError(code: string): boolean {
	return code === "no-speech" || code === "aborted";
}

/**
 * 该给用户看的中文提示。命中不到已知错误码时返回 null，交给调用方兜底。
 *
 * 权限那两条要先说人话：「麦克风被拦了」比 `not-allowed` 有用得多。
 */
export function speechErrorNotice(code: string): string | null {
	switch (code) {
		case "not-allowed":
		case "service-not-allowed":
			return "麦克风权限被拒绝了，在浏览器地址栏的站点设置里放行后再试。";
		case "audio-capture":
			return "没找到可用的麦克风。";
		case "network":
			return "语音识别服务连不上（网络断了或浏览器不带在线识别）。";
		case "language-not-supported":
			return "这个浏览器不支持中文语音识别。";
		case "unsupported":
			return "这个浏览器不支持语音输入，换个 Chrome / Edge 试试。";
		case "insecure":
			return "语音输入只在 HTTPS 页面可用。";
		default:
			return null;
	}
}

/**
 * 识别结束后光标该落在哪：永远在末尾，用户接着往下打字。
 *
 * 单独抽出来只是因为组件里要同时改 `selectionStart` / `selectionEnd` 两个值，
 * 顺手让「归位」这件事也进单元测试。
 */
export function selectionAtEnd(length: number): [number, number] {
	return [length, length];
}

/** 该不该渲染麦克风：特性检测 + 安全上下文，两个都满足才给按钮（Issue #65 第 1 条） */
export function canUseSpeechInput(env: {
	supported: boolean;
	secureContext: boolean;
}): boolean {
	return env.supported && env.secureContext;
}

// ── Web Speech API 的最小类型（lib.dom 只声明了结果类型，没有构造器） ────────

export type SpeechAlternativeLike = { transcript: string; confidence?: number };
export type SpeechResultLike = {
	isFinal: boolean;
	length: number;
	[index: number]: SpeechAlternativeLike;
};
export type SpeechResultListLike = {
	length: number;
	[index: number]: SpeechResultLike;
};
export type SpeechRecognitionEventLike = {
	resultIndex: number;
	results: SpeechResultListLike;
};
export type SpeechRecognitionErrorEventLike = {
	error: string;
	message?: string;
};
export type SpeechRecognitionLike = {
	lang: string;
	continuous: boolean;
	interimResults: boolean;
	start: () => void;
	stop: () => void;
	abort: () => void;
	onresult: ((e: SpeechRecognitionEventLike) => void) | null;
	onerror: ((e: SpeechRecognitionErrorEventLike) => void) | null;
	onend: (() => void) | null;
};
export type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

/**
 * 从一次 `onresult` 里取出「还没结算过的定稿」与「最新的中间结果」。
 *
 * `consumedFinals` 是上一次读完之后已经拼进草稿的定稿条数：`results` 是**整段会话**
 * 的累积列表，不按条数记账的话，同一句会被 `onresult` 反复回来拼上好几遍 —— 那就是
 * 「停止后重复追加」的 bug。调用方把返回值里的 `consumedFinals` 存回去即可。
 */
export function readRecognitionResults(
	results: SpeechResultListLike,
	consumedFinals: number,
): { finals: string[]; interim: string; consumedFinals: number } {
	const finals: string[] = [];
	let interim = "";
	let consumed = consumedFinals;
	for (let i = 0; i < results.length; i++) {
		const result = results[i];
		if (!result) continue;
		const text = result[0]?.transcript ?? "";
		if (result.isFinal) {
			// 已经拼过的定稿跳过；顺带把记账指针往后推，中间结果不留洞
			if (i >= consumed) {
				finals.push(text);
				consumed = i + 1;
			}
			continue;
		}
		interim = text;
	}
	return { finals, interim, consumedFinals: consumed };
}
