/**
 * /chat/ 聊天页的纯逻辑：会话索引、标题推导、历史回放解析。
 * 零依赖、无 DOM，方便在 Node 里直接跑单测（见 tests/chat-core.test.ts）。
 *
 * 为什么不放服务端：`store.listConversations` 是账号级的，没有 userId 维度，
 * 放出去等于把这个 EdgeOne 项目下所有访客的会话标题一起列出来。所以列表索引
 * 只活在浏览器 localStorage 里，消息正文仍旧从 `/history` 拉。
 */

export interface ConversationMeta {
	id: string;
	title: string;
	/** 毫秒时间戳，列表按它倒序 */
	updatedAt: number;
}

/** 本地索引里最多留几条；超出只淘汰本地条目，不碰服务端数据 */
export const MAX_CONVERSATIONS = 30;

/** 标题最长多少个「字」（按码点算，emoji 不会被切一半） */
const TITLE_MAX_CHARS = 24;

/**
 * 回放出来的一个片段。
 *
 * `tool` 片段是后加的：工具结果（播放卡、文章卡）原本只发给浏览器、不入库，
 * 刷新一次卡片就没了。现在 assistant 消息的 metadata.parts 里带着它们，
 * 有就用它重建，没有就退回「整段正文当一条 text」的老行为。
 */
export type RestoredPart =
	| { kind: "text"; content: string }
	| {
			kind: "tool";
			id: string;
			name: string;
			args: string;
			status: "done" | "error";
			summary: string;
			content: string;
	  };

/** 回放出来的一轮消息 */
export interface RestoredTurn {
	role: "user" | "assistant";
	content: string;
	/**
	 * 图片：现在是浏览器直传的 data URL；改造前的老会话还是图床外链，两种都要认
	 * （`metadata.images` 优先，缺失时才从正文里的 Markdown 图片语法回捞）。
	 */
	images: string[];
	/** 只有 assistant 的轮次可能有；为空表示老数据，按 content 单条渲染 */
	parts: RestoredPart[];
}

function clampTitle(text: string): string {
	const chars = Array.from(text);
	return chars.length > TITLE_MAX_CHARS
		? chars.slice(0, TITLE_MAX_CHARS).join("")
		: text;
}

/**
 * 从第一条用户消息推会话标题：压空白 → 按码点截 24 字 → 空串回落。
 * 必须用 `Array.from` 截断，`slice` 会把 emoji 的代理对切成半个，存进
 * localStorage 后再读出来就是乱码。
 */
export function deriveTitle(
	firstUserText: string,
	fallback = "新对话",
): string {
	const flat = String(firstUserText ?? "")
		.replace(/\s+/g, " ")
		.trim();
	if (!flat) return clampTitle(fallback);
	return clampTitle(flat);
}

/** 按 updatedAt 倒序；同一时间戳时保持插入顺序稳定（sort 在 Node 与浏览器里都是稳定的） */
function sortByUpdatedAt(list: ConversationMeta[]): ConversationMeta[] {
	return [...list].sort((a, b) => b.updatedAt - a.updatedAt);
}

/** 写入或更新一条，返回**新数组**（Svelte 的 $state 依赖赋值才触发更新） */
export function upsertConversation(
	list: ConversationMeta[],
	item: ConversationMeta,
	max = MAX_CONVERSATIONS,
): ConversationMeta[] {
	const rest = list.filter((c) => c.id !== item.id);
	const cap = Math.max(1, Math.floor(max));
	return sortByUpdatedAt([item, ...rest]).slice(0, cap);
}

export function removeConversation(
	list: ConversationMeta[],
	id: string,
): ConversationMeta[] {
	return list.filter((c) => c.id !== id);
}

/** 重命名；空标题回落成「新对话」，id 不存在时原样返回新数组 */
export function renameConversation(
	list: ConversationMeta[],
	id: string,
	title: string,
): ConversationMeta[] {
	const next =
		clampTitle(
			String(title ?? "")
				.replace(/\s+/g, " ")
				.trim(),
		) || "新对话";
	return list.map((c) => (c.id === id ? { ...c, title: next } : c));
}

/** 刷新时间戳并重排 */
export function touchConversation(
	list: ConversationMeta[],
	id: string,
	now = Date.now(),
): ConversationMeta[] {
	return sortByUpdatedAt(
		list.map((c) => (c.id === id ? { ...c, updatedAt: now } : c)),
	);
}

/**
 * 纯图片那一轮的正文占位。
 *
 * 图片本身走 `metadata.images`（data URL 几十万字符，塞正文会被截断），正文里只留这一句。
 * 回放时它没有信息量，图片还原出来后要把它清掉 —— 否则气泡里"（图片）"和缩略图重复。
 * 它与 `agents/assistant/index.ts` 的同名常量必须一致。
 */
export const IMAGE_PLACEHOLDER = "（图片）";

// 捕获组只取括号里的地址，允许被 `<>` 包住、允许后面跟 title。
// data URL 里没有空白和 `)`，所以不会被截歪（base64 只含 A-Za-z0-9+/=）。
const MARKDOWN_IMAGE = /!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;

/** 正文里有几张 Markdown 图片就捞几张（去重、保序） */
export function extractImageUrls(text: string): string[] {
	const out: string[] = [];
	for (const m of String(text ?? "").matchAll(MARKDOWN_IMAGE)) {
		const url = m[1];
		if (url && !out.includes(url)) out.push(url);
	}
	return out;
}

const TRAILING_IMAGE_BLOCK =
	/(?:\s*!\[[^\]]*\]\(\s*<?[^)\s>]+>?(?:\s+"[^"]*")?\s*\))+\s*$/;

/** 去掉正文末尾那几行 `![图片](url)` —— 图上已经单独显示了，正文里再来一遍就重复 */
export function stripImageMarkdown(text: string): string {
	return String(text ?? "")
		.replace(TRAILING_IMAGE_BLOCK, "")
		.trim();
}

function metaImages(meta: unknown): string[] {
	if (!meta || typeof meta !== "object") return [];
	const raw = (meta as { images?: unknown }).images;
	if (!Array.isArray(raw)) return [];
	return raw.filter(
		(u): u is string => typeof u === "string" && u.trim().length > 0,
	);
}

/**
 * 读 assistant 消息 metadata.parts（见 agents/assistant/index.ts 的落库逻辑）。
 * 任何一条不合法就整段丢弃 —— 拼一半的片段列表比没有更容易画出错位的界面，
 * 这种情况下宁可退回「整段正文一条 text」。
 */
function metaParts(meta: unknown): RestoredPart[] {
	if (!meta || typeof meta !== "object") return [];
	const raw = (meta as { parts?: unknown }).parts;
	if (!Array.isArray(raw) || !raw.length) return [];

	const parts: RestoredPart[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object") return [];
		const p = item as Record<string, unknown>;
		if (p.kind === "text") {
			if (typeof p.content !== "string") return [];
			if (!p.content.trim()) continue;
			parts.push({ kind: "text", content: p.content });
			continue;
		}
		if (p.kind !== "tool") return [];
		const id = typeof p.id === "string" ? p.id.trim() : "";
		const name = typeof p.name === "string" ? p.name.trim() : "";
		if (!id || !name) return [];
		parts.push({
			kind: "tool",
			id,
			name,
			args: typeof p.args === "string" ? p.args : "",
			status: p.ok === false ? "error" : "done",
			summary: typeof p.summary === "string" ? p.summary : "",
			content: typeof p.content === "string" ? p.content : "",
		});
	}
	return parts.length ? parts : [];
}

/**
 * 把 /history 返回的原始消息还原成可渲染的轮次。
 * 容错优先：字段缺了就跳过，metadata.images 优先，缺失时用正则从正文回捞。
 * 一条都读不出来就返回空数组（上层按「没有历史」处理）。
 */
export function parseHistoryMessages(raw: unknown, limit = 50): RestoredTurn[] {
	if (!Array.isArray(raw)) return [];
	const turns: RestoredTurn[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object") continue;
		const m = item as { role?: unknown; content?: unknown; metadata?: unknown };
		if (m.role !== "user" && m.role !== "assistant") continue;
		if (typeof m.content !== "string") continue;
		// 只有 assistant 轮次有片段；用户消息永远走气泡
		const parts = m.role === "assistant" ? metaParts(m.metadata) : [];
		// 模型一个字没说、只出了卡片时 content 是空串 —— 有片段就不能丢，
		// 否则「只出卡不说话」的那轮对话在历史里整个消失
		if (!m.content.trim() && !parts.length) continue;
		const fromMeta = metaImages(m.metadata);
		const images = fromMeta.length ? fromMeta : extractImageUrls(m.content);
		const stripped = images.length ? stripImageMarkdown(m.content) : m.content;
		// 只剩占位文本就等于没说话：图已经单独渲染了，别再顶一行"（图片）"
		const content =
			images.length && stripped === IMAGE_PLACEHOLDER ? "" : stripped;
		turns.push({ role: m.role, content, images, parts });
	}
	const cap = Math.max(1, Math.floor(limit));
	return turns.length > cap ? turns.slice(turns.length - cap) : turns;
}

// ── 会话运行态（纯逻辑） ────────────────────────────────────────────────
//
// `/chat/` 允许多条会话同时跑（平台按 conversation_id 粘性路由，彼此独立），
// 所以「能不能切」「能不能改」「还能不能再开一条」都变成**按会话**的判定。
// 这些函数不碰 DOM、不碰 svelte，单测里直接跑。

/**
 * 一条会话的运行状态。
 *
 * - `idle`：没事干
 * - `streaming`：本会话有一条流在跑（同会话内仍然串行，别的会话不受影响）
 * - `restoring`：正在从 `/history` 拉正文，此时切换 / 改名都会和回填打架
 * - `error`：上一轮失败了，等用户再发一条
 */
export type SessionStatus = "idle" | "streaming" | "restoring" | "error";

/** 一场生成结束后可能落到哪：还有排队的就继续跑 */
export type NextStatus = "idle" | "error" | "streaming";

export interface SessionFlags {
	status: SessionStatus;
	isCurrent: boolean;
}

/**
 * 同时最多几条会话在回答。
 *
 * 免费版 Agents 并发上限是 40（billing-plan-comparison.md），3 是很保守的值：
 * 访客一口气开十条流只会把钱烧掉，而「边问边等」实际用不到 3 条以上。
 * 想调就改这里，`canStartNew` 的默认参数跟着走。
 */
export const MAX_PARALLEL_RUNS = 3;

/**
 * 桌面端常驻会话栏（`ChatHistory` 的 inline 分支）的宽度，单位 rem。
 *
 * 拖拽 / 方向键调整都夹在这个区间里：14rem 以下会话标题几乎全被截断，
 * 26rem 以上左栏会挤掉对话正文，两头的收益都是负的。
 */
export const RAIL_MIN_REM = 14;
export const RAIL_MAX_REM = 26;
/** 默认宽度，和改造前写死的 `w-[15.5rem]` 一致 */
export const RAIL_DEFAULT_REM = 15.5;

/**
 * 把宽度夹进 `[RAIL_MIN_REM, RAIL_MAX_REM]`。
 *
 * 非有限值（NaN / Infinity，pointer 事件里算出来很容易出现）回落到默认值；
 * 保留两位小数，免得把它写进 localStorage 之后越拖越长一串尾巴。
 */
export function clampRailWidth(rem: number): number {
	if (!Number.isFinite(rem)) return RAIL_DEFAULT_REM;
	const clamped = Math.min(RAIL_MAX_REM, Math.max(RAIL_MIN_REM, rem));
	return Math.round(clamped * 100) / 100;
}

/** 读 localStorage 里存下来的字符串：空的或脏的一律回默认，坏数据不该把侧栏卡住 */
export function parseRailWidth(raw: string | null | undefined): number {
	if (!raw) return RAIL_DEFAULT_REM;
	return clampRailWidth(Number.parseFloat(raw));
}

/**
 * 列表项：能不能切过去。
 *
 * 只有 `restoring` 才拦 —— 恢复中的会话正文还没落定，切走切回会拿到错位的消息。
 * `streaming` 必须放开：这正是本变更要的「生成中也能切去看别的会话」。
 */
export function canSelect(flags: SessionFlags): boolean {
	return flags.status !== "restoring";
}

/**
 * 列表项：能不能重命名 / 清空 / 删除。
 *
 * 只拦「这条**自己**在跑」：清空要写服务端，正在 append 的那一轮会被写成新的孤儿；
 * `restoring` 同理。别的会话在跑与本条无关 —— 这个判定天然就是按条的，
 * 调用方传进来的是该条的状态，不需要再叠一个全局 `busy`。
 */
export function canMutate(flags: SessionFlags): boolean {
	return flags.status !== "streaming" && flags.status !== "restoring";
}

/** 还能不能再开一条并发生成；满了要显式提示，不静默丢弃 */
export function canStartNew(
	runningCount: number,
	limit = MAX_PARALLEL_RUNS,
): boolean {
	const cap = Math.max(1, Math.floor(limit));
	return Math.max(0, Math.floor(runningCount)) < cap;
}

/**
 * 这一轮收尾后的下一状态。
 *
 * - 失败优先：即使队列里还有消息也不能接着发（服务端 5xx 往往连着来），
 *   队列由调用方清空；
 * - 中止：用户主动停的那条回到 `idle`，不算错误；
 * - 有排队 -> 继续 `streaming`，否则 `idle`。
 */
export function nextStatus(opts: {
	aborted: boolean;
	failed: boolean;
	queued: number;
}): NextStatus {
	if (opts.failed) return "error";
	if (opts.aborted) return "idle";
	return opts.queued > 0 ? "streaming" : "idle";
}

/**
 * 一条工具轨迹：assistant 轮里调用过什么、结果大概是什么。
 * 随 assistant turn 回灌给 `/assistant`，让模型下一轮记得上一轮读过 / 搜过什么。
 * 后端会再清洗一遍（≤8 条 / 单条 content ≤1500 / 整轮 ≤6000 字符），这里先做同样的瘦身。
 */
export interface MirrorToolTrace {
	name: string;
	args?: string;
	summary?: string;
	ok?: boolean;
	content?: string;
}

/** 回灌给 `/assistant` 的一轮（user / assistant 文字 + 可选 images / toolTrace） */
export interface MirrorTurn {
	role: "user" | "assistant";
	content: string;
	images?: string[];
	/** 仅 assistant 可能带：这一轮的工具调用轨迹（随轮次回传，见 toolTraceFromParts） */
	toolTrace?: MirrorToolTrace[];
}

// 工具轨迹瘦身上限：与后端清洗规则保持一致，避免请求体被历史工具结果撑爆。
const TRACE_MAX_ENTRIES = 8;
const TRACE_CONTENT_MAX = 1400;
const TRACE_ARGS_MAX = 600;
const TRACE_SUMMARY_MAX = 300;
const TRACE_TOTAL_MAX = 6000;
const TRUNC_MARK = "…（已截断）";

/** 工具片段的最小形状（`chat-session.svelte.ts` 的 ToolPart 与 RestoredPart 都满足它） */
export interface ToolTraceSourcePart {
	kind: string;
	name?: unknown;
	args?: unknown;
	summary?: unknown;
	status?: unknown;
	content?: unknown;
	ok?: unknown;
}

function clipText(value: unknown, max: number): string | undefined {
	if (typeof value !== "string") return undefined;
	return value.length > max ? value.slice(0, max) + TRUNC_MARK : value;
}

/**
 * 从一轮 assistant 的 `parts` 里提取工具轨迹并做体积控制。
 *
 * - 只取 `kind === "tool"`；文本片段不算轨迹。
 * - `ok`：有显式 `ok` 布尔就照它（`/history` 回放出来的形状）；否则按
 *   `status !== "error"`（运行时的 ToolPart 形状）。运行中的也按成功处理，与中止那轮落 mirror 一致。
 * - 超过 8 条丢掉最旧的，保留最近 8 条（越新的工具结果对下一轮越有用）。
 * - 单条字段分别截断，再按整轮 6000 字符预算从最旧开始丢，保证不超过。
 *
 * 没有工具片段时返回 `undefined`，调用方据此不写 `toolTrace` 字段（保持老形状）。
 */
export function toolTraceFromParts(
	parts: readonly ToolTraceSourcePart[] | null | undefined,
): MirrorToolTrace[] | undefined {
	if (!Array.isArray(parts) || !parts.length) return undefined;
	const entries: MirrorToolTrace[] = [];
	for (const p of parts) {
		if (!p || p.kind !== "tool") continue;
		const name = typeof p.name === "string" ? p.name.trim() : "";
		if (!name) continue;
		const entry: MirrorToolTrace = { name };
		const args = clipText(p.args, TRACE_ARGS_MAX);
		if (args !== undefined) entry.args = args;
		const summary = clipText(p.summary, TRACE_SUMMARY_MAX);
		if (summary !== undefined) entry.summary = summary;
		if (typeof p.ok === "boolean") entry.ok = p.ok;
		else if (typeof p.status === "string")
			entry.ok = p.status !== "error" && p.status !== "failed";
		const content = clipText(p.content, TRACE_CONTENT_MAX);
		if (content !== undefined) entry.content = content;
		entries.push(entry);
	}
	if (!entries.length) return undefined;

	// 只留最近 8 条
	let kept = entries.length > TRACE_MAX_ENTRIES
		? entries.slice(entries.length - TRACE_MAX_ENTRIES)
		: entries;

	// 整轮字符预算：超了从最旧的开始丢（保留最新）
	const sizeOf = (e: MirrorToolTrace) =>
		e.name.length +
		(e.args?.length ?? 0) +
		(e.summary?.length ?? 0) +
		(e.content?.length ?? 0);
	let total = kept.reduce((sum, e) => sum + sizeOf(e), 0);
	while (total > TRACE_TOTAL_MAX && kept.length > 1) {
		total -= sizeOf(kept[0]);
		kept = kept.slice(1);
	}
	return kept;
}

/**
 * 往某条会话的 `mirror` 末尾追加一轮，返回**新数组**。
 *
 * 抽成纯函数是为了钉住并发下的不变式：两个会话交错追加时，各自内部的顺序不变
 * （见 tests/chat-core.test.ts 的「交错写入」用例）。写的是「哪条会话的 mirror」
 * 由调用方持有，绝不靠「数组最后一条是谁的」去猜。
 */
export function pushMirror(
	mirror: MirrorTurn[],
	turn: MirrorTurn,
): MirrorTurn[] {
	return [...mirror, turn];
}

// ── 重答 / 编辑重发：截断计划 ────────────────────────────────────────────
//
// 对话里允许「丢掉最后一轮重跑」。真正的截断必须**同时**落到两份状态上：
// `msgs`（气泡）与 `mirror`（回灌给 /assistant 的历史）。只截一份的后果是
// 一半重答：界面上没了，模型还看得见旧回答。
//
// 两份状态的**下标并不同源** —— assistant 一个字都没说（只出卡片）时 `msgs` 有这条、
// `mirror` 没有。所以绝不按下标对齐，而是各按「第几个 user 轮」算，
// 这也是这些函数都收两个数组的原因。

/** 一条消息的最小形状：截断只关心它属于谁 */
export interface TurnLike {
	role: "user" | "assistant";
}

/** user 轮：重发时要原样带上正文与图片 */
export interface UserTurnLike extends TurnLike {
	role: "user";
	content?: string;
	images?: string[];
}

/**
 * 一次截断要动的位置。
 *
 * `msgCut` / `mirrorCut` 都是「保留前 N 条」，直接喂给 `slice(0, N)`；
 * `question` / `images` 是被截掉的那条 user 轮本身，重答原样重发，编辑重发则换正文。
 */
export interface TruncatePlan {
	msgCut: number;
	mirrorCut: number;
	question: string;
	images: string[];
}

/** 最后一个 user 轮的下标；没有 user 返回 -1 */
export function lastUserIndex(list: readonly TurnLike[]): number {
	for (let i = list.length - 1; i >= 0; i--) {
		if (list[i]?.role === "user") return i;
	}
	return -1;
}

/**
 * `list` 里 `[0, index)` 之间有多少个 user 轮。
 *
 * 这就是「同一个位置在另一份状态里的下标」：两者都按 user 轮数对齐，
 * 中间的 assistant 有没有落进 mirror 都不影响。
 */
export function countUsersBefore(
	list: readonly TurnLike[],
	index: number,
): number {
	const end = Math.min(Math.max(index, 0), list.length);
	let n = 0;
	for (let i = 0; i < end; i++) {
		if (list[i]?.role === "user") n++;
	}
	return n;
}

/**
 * 截到 `cut` 之前（不含 `cut`），返回**新数组**。
 *
 * 越界的 `cut` 自动夹紧：负数当 0、超过长度当整段保留。调用方不必先校验，
 * 「截不动」永远退化成一个安全的空操作，而不是把整段历史截没。
 */
export function truncateBefore<T>(list: readonly T[], cut: number): T[] {
	// NaN 单独兜：它跟谁比都是 false，直接当 0（不截）；Infinity 走下面的 min 自然收成整段
	const n = Number.isNaN(cut) ? 0 : Math.floor(cut);
	return list.slice(0, Math.min(Math.max(n, 0), list.length));
}

function userTurnAt(
	list: readonly TurnLike[],
	index: number,
): UserTurnLike | null {
	const item = list[index];
	if (!item || item.role !== "user") return null;
	const u = item as UserTurnLike;
	return {
		role: "user",
		content: typeof u.content === "string" ? u.content : "",
		images: Array.isArray(u.images) ? u.images : [],
	};
}

/**
 * 把「msgs 的下标」翻译成「mirror 的截断位置」。
 *
 * 两份状态的下标不同源（见本节开头），唯一可靠的对齐物是「第几个 user 轮」：
 * 数出 msgs 里 `msgIndex` 之前有几个 user 轮，再去 mirror 里找那第几个 user 轮的位置。
 *
 * 找不到就**整段保留**：说明 mirror 里根本没有那一轮（失败那轮会把 mirror 清空），
 * 没有可截的东西，此时「不截」才是安全的默认。
 */
function mirrorCutFor(
	msgs: readonly TurnLike[],
	mirror: readonly MirrorTurn[],
	msgIndex: number,
): number {
	// 要丢掉的是「第 target 个 user 轮」及其之后的一切（target 从 1 数起）
	const target = countUsersBefore(msgs, msgIndex) + 1;
	let seen = 0;
	for (let i = 0; i < mirror.length; i++) {
		if (mirror[i]?.role !== "user") continue;
		seen++;
		if (seen === target) return i;
	}
	return mirror.length;
}

/**
 * 「重答」要截到哪：最后一个 user 轮之前，连它自己一起重发。
 *
 * 不要求末尾一定有 assistant —— 上一轮失败时最后一条就是 user，
 * 这时候「重答」等价于「原样再发一次」，仍然是个合法操作，不该炸。
 * 一条 user 都没有（空会话）才返回 null。
 */
export function planRegenerate(
	msgs: readonly TurnLike[],
	mirror: readonly MirrorTurn[],
): TruncatePlan | null {
	const userIndex = lastUserIndex(msgs);
	if (userIndex < 0) return null;
	const user = userTurnAt(msgs, userIndex);
	if (!user) return null;
	return {
		msgCut: userIndex,
		mirrorCut: mirrorCutFor(msgs, mirror, userIndex),
		question: user.content ?? "",
		images: user.images ?? [],
	};
}

/**
 * 「编辑重发」要截到哪：被编辑的那条 user 之前（它自己也不留，由 post 重新推）。
 *
 * 函数本身对任意 user 下标都成立 —— 截断语义就是「这一轮及之后全丢」，
 * 单测直接钉的就是这件事。「只准改最后一轮」是**界面上的取舍**，
 * 由 `isLastUserTurn` 把入口收窄，不写进这里：把两者混在一起的函数没法表达
 * 「改中间那轮会发生什么」，也就没法测。
 *
 * 下标越界 / 指向 assistant → null。
 */
export function planEdit(
	msgs: readonly TurnLike[],
	mirror: readonly MirrorTurn[],
	msgIndex: number,
): TruncatePlan | null {
	const user = userTurnAt(msgs, msgIndex);
	if (!user) return null;
	return {
		msgCut: msgIndex,
		mirrorCut: mirrorCutFor(msgs, mirror, msgIndex),
		question: user.content ?? "",
		images: user.images ?? [],
	};
}

/**
 * 这条 assistant 是不是「最后一轮的回答」—— 只有它才给重答入口。
 *
 * 中间轮次不给：截断中间会把之后的对话整段丢掉，用户按下去多半不是这个意思。
 */
export function isLastRoundAnswer(
	msgs: readonly TurnLike[],
	msgIndex: number,
): boolean {
	if (msgs[msgIndex]?.role !== "assistant") return false;
	const userIndex = lastUserIndex(msgs);
	if (userIndex < 0) return false;
	// 最后一个 user 之后必须还有 assistant，且下标就是这一条
	return msgIndex > userIndex && msgIndex === msgs.length - 1;
}

/** 这条 user 是不是最后一条（编辑重发只对它开放） */
export function isLastUserTurn(
	msgs: readonly TurnLike[],
	msgIndex: number,
): boolean {
	return msgs[msgIndex]?.role === "user" && msgIndex === lastUserIndex(msgs);
}
