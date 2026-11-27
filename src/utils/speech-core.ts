/**
 * 「朗读这条回答」的纯文本处理：Markdown → 能念的口播文本 → 按句切段。
 * 零依赖、无 DOM，tests/speech-core.test.ts 直接在 Node 里跑。
 *
 * ## 为什么非要自己切段
 *
 * 云函数 `cloud-functions/api/tts/[[default]].js` 对单次请求的原文有硬上限
 * （`MAX_TEXT_CHARS = 160`，见 `cloud-functions/_edge-tts.js:62`），超了直接 400。
 * 而 `speak()` 在云端失败时会**静默回落浏览器合成** —— 音色从晓晓变成系统机械音，
 * 用户只会觉得「坏了」。所以前端先按句子切开，每段都远低于上限。
 *
 * ## 为什么还要清洗
 *
 * 回答里有代码块、URL、Markdown 标记。直接念出来是「反引号 反引号 反引号
 * const a 等于 1 反引号……」外加一长串「冒号斜杠斜杠」。这些一律先剥掉。
 */

/**
 * 单段的目标上限（UTF-16 码元）。
 *
 * 云函数的天花板是 160，这里取 150：留 10 字余量给拼接时的空格与标点，
 * 同时保证「按 UTF-16 码元计数」也不会超 —— 全是 emoji 的极端文本也不会踩线。
 */
export const SPEECH_MAX_CHARS = 150;

/** 句末符号。这些位置断句最自然，也最不容易把一句话说得七零八落。 */
const SENTENCE_END = "。！？；!?;…\n";

/** 次级停顿。整句超长时退一步在逗号顿号处断，比硬切好听得太多。 */
const CLAUSE_BREAK = "，、,：:";

/**
 * 清掉 Markdown 里「念不出来的部分」，留下口播文本。
 *
 * 顺序有讲究：代码块和图片要先整体删掉，否则后面剥 `[]()` 会把它们的残骸留在正文里。
 */
export function stripMarkdownForSpeech(markdown: string): string {
	let text = String(markdown ?? "");
	// 1. 围栏代码块整段丢掉：念 `const a = 1` 出来是一串符号噪音
	text = text.replace(
		/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\1[^\n]*$/gm,
		"\n",
	);
	// 流式回答里可能只有一个开栏（还没收到收栏）：后面全当代码，别念
	text = text.replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*$/m, "\n");
	// 2. HTML 注释 / 标签
	text = text.replace(/<!--[\s\S]*?-->/g, " ");
	text = text.replace(/<[^>\n]{1,200}>/g, " ");
	// 3. 图片整条丢；链接只留文字；引用式链接与链接定义同理
	text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, " ");
	text = text.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
	text = text.replace(/\[([^\]]*)\]\[[^\]]*\]/g, "$1");
	text = text.replace(/^[ \t]*\[[^\]]+\]:[^\n]*$/gm, " ");
	// 4. URL / 邮箱：念出来只有「冒号斜杠斜杠」
	text = text.replace(/\b(?:https?:\/\/|ftp:\/\/|www\.)\S+/gi, " ");
	text = text.replace(/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, " ");
	// 5. 行内代码：去反引号留内容（通常是变量名、命令，值得念）
	text = text.replace(/`+([^`\n]*)`+/g, "$1");
	// 6. 表格：分隔行整行删，竖线换空格
	text = text.replace(/^[ \t]*\|?[ \t:|-]{3,}\|[ \t:|-]*$/gm, " ");
	text = text.replace(/^[ \t]*\|/gm, " ").replace(/\|/g, " ");
	// 7. 行首标记：标题 / 引用 / 列表 / 分隔线
	text = text.replace(/^[ \t]{0,3}#{1,6}[ \t]*/gm, "");
	text = text.replace(/^[ \t]{0,3}>[ \t]?/gm, "");
	text = text.replace(/^[ \t]{0,3}(?:[-*_][ \t]*){3,}$/gm, " ");
	text = text.replace(/^[ \t]{0,3}(?:[-*+]|\d{1,3}[.)])[ \t]+/gm, "");
	// 8. 强调 / 删除线 / 脚注角标
	text = text.replace(/(\*\*|__|~~|\*|_)/g, "");
	text = text.replace(/\[\^[^\]]*\]/g, " ");
	// 9. 收尾：控制字符（服务端遇到会直接不返回音频）+ 空白压平。
	//    用 \p{Cc} 而不是手写范围：制表 / 换行要留，其余一律换空格
	text = text.replace(/\p{Cc}/gu, (char) =>
		char === "\t" || char === "\n" || char === "\r" ? char : " ",
	);
	text = text.replace(/[ \t]+/g, " ");
	text = text.replace(/ *\n */g, "\n");
	text = text.replace(/\n{3,}/g, "\n\n");
	return text.trim();
}

/**
 * 按句切段，每段不超过 `maxChars`。
 *
 * 三级策略，越往后越不体面，所以前面的尽可能兜住：
 * 1. 句末标点 / 换行处断句；
 * 2. 单句仍超长 → 退到逗号顿号处断；
 * 3. 还是超长（长 URL 残骸、没有标点的长串）→ 按长度硬切，且不劈开代理对（emoji）。
 *
 * 短句会**尽量合并**成一段：请求数就是云函数的限流次数（每小时 20 次），
 * 一句一请求等于把额度当柴烧。
 */
export function splitForSpeech(
	text: string,
	maxChars: number = SPEECH_MAX_CHARS,
): string[] {
	const limit = normalizeLimit(maxChars);
	const pieces: string[] = [];
	for (const sentence of sentenceUnits(String(text ?? ""))) {
		if (sentence.length <= limit) {
			pieces.push(sentence);
			continue;
		}
		for (const clause of clauseUnits(sentence)) pieces.push(clause);
	}
	return packPieces(pieces, limit);
}

/** 一步到位：Markdown → 口播文本 → 切段。调用方只要这个就行。 */
export function speechSegments(
	markdown: string,
	maxChars: number = SPEECH_MAX_CHARS,
): string[] {
	return splitForSpeech(stripMarkdownForSpeech(markdown), maxChars);
}

function normalizeLimit(maxChars: number): number {
	const value = Math.floor(Number(maxChars));
	// 太小会把句子切碎成电报：兜到 20 字以上
	return Number.isFinite(value) && value >= 20 ? value : SPEECH_MAX_CHARS;
}

/** 按句末标点切，标点跟着上一句走；连续标点（「？！」「……」）不拆开 */
function sentenceUnits(text: string): string[] {
	return splitKeeping(text, SENTENCE_END);
}

function clauseUnits(text: string): string[] {
	return splitKeeping(text, CLAUSE_BREAK);
}

function splitKeeping(text: string, breaks: string): string[] {
	const escaped = breaks.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&");
	// 两条分支轮流吃：先「正文+收尾标点」，再「纯标点」—— 这样开头的标点
	// （「？还有这种事」）不会被正则整段吞掉，拼回去一个字都不少
	const re = new RegExp(`[^${escaped}]*[${escaped}]+|[^${escaped}]+`, "g");
	return (text.replace(/\r\n?/g, "\n").match(re) ?? [])
		.map((piece) => piece.trim())
		.filter(Boolean);
}

/** 贪心合并成不超过 limit 的段；合并时中文直接接上，英文之间补一个空格 */
function packPieces(pieces: string[], limit: number): string[] {
	const out: string[] = [];
	let buffer = "";
	for (const raw of pieces) {
		const piece = raw.trim();
		if (!piece) continue;
		if (piece.length > limit) {
			if (buffer) {
				out.push(buffer);
				buffer = "";
			}
			out.push(...cutByUnits(piece, limit));
			continue;
		}
		if (!buffer) {
			buffer = piece;
			continue;
		}
		const merged = joinPieces(buffer, piece);
		if (merged.length <= limit) buffer = merged;
		else {
			out.push(buffer);
			buffer = piece;
		}
	}
	if (buffer) out.push(buffer);
	return out;
}

function joinPieces(left: string, right: string): string {
	const needsSpace = /[0-9A-Za-z]$/.test(left) && /^[0-9A-Za-z]/.test(right);
	return needsSpace ? `${left} ${right}` : `${left}${right}`;
}

/** 硬切：按码元长度，但不从代理对中间下刀（否则念出来是个乱码方块） */
function cutByUnits(text: string, limit: number): string[] {
	const out: string[] = [];
	let rest = text;
	while (rest.length > limit) {
		let end = limit;
		const code = rest.charCodeAt(end - 1);
		// 高位代理 = 一个字符的前半截，退一格切到它前面
		if (code >= 0xd800 && code <= 0xdbff) end -= 1;
		out.push(rest.slice(0, end));
		rest = rest.slice(end);
	}
	if (rest) out.push(rest);
	return out;
}

/** 「按条缓存」的条数上限：LRU 保留多少条回答的合成音频 */
export const SPEECH_CACHE_ANSWERS = 10;

/**
 * 按「一条回答 → 若干段 → 音频」缓存的 LRU。
 *
 * 为什么需要它：云函数按 IP 每小时只放 20 次合成（`RATE_LIMIT = 20`），一条长
 * 回答切十段就吃掉一半额度，电台串词跟着没声。同一条回答再点一遍朗读时直接放
 * 缓存的音频，第二次零请求。
 *
 * 不碰 DOM / Blob API，存的类型由调用方定（浏览器里给 ArrayBuffer），
 * 所以能直接单测淘汰顺序。
 */
export class SpeechAudioCache<T = ArrayBuffer> {
	private readonly capacity: number;
	/** Map 的插入顺序就是 LRU 顺序：最早插进来的在最前面 */
	private readonly answers = new Map<string, Map<string, T>>();

	constructor(capacity: number = SPEECH_CACHE_ANSWERS) {
		const value = Math.floor(Number(capacity));
		this.capacity =
			Number.isFinite(value) && value > 0 ? value : SPEECH_CACHE_ANSWERS;
	}

	/** 已缓存多少条回答 */
	get size(): number {
		return this.answers.size;
	}

	get(answerKey: string, segment: string): T | undefined {
		if (!answerKey || !segment) return undefined;
		const segments = this.answers.get(answerKey);
		if (!segments) return undefined;
		const hit = segments.get(segment);
		if (hit === undefined) return undefined;
		// 命中即「最近用过」：挪到队尾
		this.answers.delete(answerKey);
		this.answers.set(answerKey, segments);
		return hit;
	}

	set(answerKey: string, segment: string, value: T): void {
		if (!answerKey || !segment) return;
		let segments = this.answers.get(answerKey);
		if (!segments) {
			segments = new Map<string, T>();
		} else {
			this.answers.delete(answerKey);
		}
		segments.set(segment, value);
		this.answers.set(answerKey, segments);
		while (this.answers.size > this.capacity) {
			const oldest = this.answers.keys().next();
			if (oldest.done) break;
			this.answers.delete(oldest.value);
		}
	}

	/** 这条回答有没有缓过东西（切会话时不必立刻释放，用它判断要不要留） */
	hasAnswer(answerKey: string): boolean {
		return this.answers.has(answerKey);
	}

	clear(): void {
		this.answers.clear();
	}
}

/**
 * 这条回答有没有得念（便宜版判断）。
 *
 * 只剥围栏代码块再看有没有字，不跑完整清洗：这个函数会被流式追加的每个 token
 * 触发一次，`stripMarkdownForSpeech` 那十来条正则挂在这上面会跟着 token 白跑。
 * 真点下去念的时候再走完整清洗 + 切段。
 */
export function hasSpeakableText(markdown: string): boolean {
	return (
		String(markdown ?? "")
			// 围栏代码块整段（含内容）先丢掉
			.replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\1[^\n]*$/gm, " ")
			// 流式回答里只有开栏、还没收到收栏
			.replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*$/m, " ")
			// 剩下的去掉空白与标记字符，还有字就说明念得出来
			.replace(/[`~\s]/g, "").length > 0
	);
}
