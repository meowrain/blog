/// <reference types="svelte" />

/**
 * /chat/ 的**会话运行时**状态：每条会话各持一份，谁在跑、跑到了哪、排了哪些消息。
 *
 * 为什么要独立成 store：平台按 `conversation_id` 做粘性路由，不同会话本来就是
 * 各自独立的实例（reference/edgeone-makers 的 agents.md），所以「同时只能一条在跑」
 * 从来不是服务端的限制，而是前端把状态拍成了组件顶层的单例。这里换成以会话 id
 * 为键的一张表，界面看哪条（`currentId`，留在 ChatPanel）与哪条在跑彻底解耦。
 *
 * 写法照 `music/player.svelte.ts`：`.svelte.ts` + 顶层 `$state`，普通对象 + 整体替换 /
 * 属性赋值，不用 Map（深层的 Map 更新要配 `$state.snapshot` 才稳）。
 *
 * 这里只放状态，不发网络请求：`drop()` 只负责 abort 本地 reader，`/stop` 由调用方发。
 */

import {
	MAX_PARALLEL_RUNS,
	type MirrorTurn,
	type SessionStatus,
} from "../../utils/chat-core";
import {
	EMPTY_USAGE,
	type UsageTotals,
	addUsage,
	usageFromEvent,
} from "../../utils/usage-cost";

export type { MirrorTurn, SessionStatus };
export { MAX_PARALLEL_RUNS };

/** 一次工具调用在界面上的一段：「正在找歌」这种过程，不是结果 */
export type ToolPart = {
	kind: "tool";
	id: string;
	name: string;
	args: string;
	status: "running" | "done" | "error";
	summary?: string;
	content?: string;
};

export type TextPart = { kind: "text"; content: string };

export type Part = TextPart | ToolPart;

export type UserMsg = {
	role: "user";
	content: string;
	images?: string[];
	failed?: boolean;
};

/**
 * 一轮回答。
 *
 * `aborted` / `restored` 都只给界面用，判断要不要在这一轮末尾挂追问建议：
 * - `aborted`：用户点了「停止」。状态机收尾时中止会落回 `idle`（见 `nextStatus`），
 *   光看 status 分不清「答完了」和「被打断了」，所以这一位挂在消息自己身上；
 * - `restored`：从 `/history` 回放出来的旧轮次。那不是「刚刚答完」，不该弹 chip
 *   （会话里的「已推过」集合也不跨刷新保存，回放后重推一遍纯属打扰）。
 */
export type AssistantMsg = {
	role: "assistant";
	parts: Part[];
	aborted?: boolean;
	restored?: boolean;
	/**
	 * 这一轮的 token 用量。**可选**：只有 `chatConfig.usage.scope === "message"` 时才会填。
	 * 刷新就没了 —— `/history` 不返回 usage（服务端历史里根本没存），所以别把它当数据源。
	 */
	usage?: UsageTotals;
};

export type Msg = UserMsg | AssistantMsg;

/**
 * 一条轻提示。
 *
 * `sessionId` 是后加的：后台会话答完时，提示挂在**当前**会话上，点一下要跳到
 * `sessionId` 那条去（见 ChatPanel 的 notice 点击处理）。
 */
export type Notice = {
	id: string;
	level: "info" | "warn";
	message: string;
	sessionId?: string;
};

/** 生成中也能继续发：先进这条会话的队列，等它这一轮收尾再按顺序发 */
export type QueuedMsg = { id: string; content: string; images: string[] };

/** 一条会话的全部运行状态 */
export interface SessionRuntime {
	/** 气泡：user 轮 + assistant 轮，含工具片段 */
	msgs: Msg[];
	/**
	 * 回灌给 `/assistant` 的历史：user / assistant 文字，assistant 轮可带
	 * `toolTrace`（经 chat-core 的 toolTraceFromParts 瘦身后随轮回传）。
	 * 服务端按「末尾只有一个 user」裁切历史（agents/assistant/index.ts），
	 * 所以**同一会话内必须串行**，这条不变式由 `status` 守着。
	 */
	mirror: MirrorTurn[];
	status: SessionStatus;
	/** 这一条流自己的控制器；并发时每条一个，停止不会波及别人 */
	abortCtl: AbortController | null;
	queue: QueuedMsg[];
	notices: Notice[];
	error: string;
	/** 展开查看返回内容的工具片段，key 是「消息下标-片段下标」 */
	expandedTools: Record<string, boolean>;
	/** 用户是不是停在底部；切回来要保住，否则会被硬拽到底 */
	stickToBottom: boolean;
	/** 后台答完 / 失败，用户还没看过：列表里点一个小圆点，切过去就清 */
	unread: boolean;
	/** 标题已经根据首条消息写过，后续消息不再覆盖 */
	titled: boolean;
	/** 最后一次活动时间：回收最久没动过的会话用 */
	lastActivityAt: number;
	/**
	 * 这条会话里点过的追问建议：同一条不再推第二次。
	 * 跟着会话走（而不是组件级），切走再切回来不会又冒出一模一样的 chip。
	 */
	usedFollowups: string[];
	/**
	 * 这条会话的 token 累计。每次 `usage` 事件累加一次，**不是**「最后一句的用量」。
	 *
	 * 语义来自 agents/_agent-loop.ts：一次问答会跑 N 轮模型调用（有工具调用就有下一轮），
	 * 每轮都把当时整个上下文的 prompt_tokens 加进 `usage.input`，所以数字天然偏大。
	 * 界面文案据此写「本轮累计（含工具调用）」。
	 *
	 * 只活在内存里：刷新 / 重进页面就是 0（`/history` 不返回 usage）。
	 */
	usage: UsageTotals;
}

function emptyRuntime(): SessionRuntime {
	return {
		msgs: [],
		mirror: [],
		status: "idle",
		abortCtl: null,
		queue: [],
		notices: [],
		error: "",
		expandedTools: {},
		stickToBottom: true,
		unread: false,
		titled: false,
		lastActivityAt: 0,
		usedFollowups: [],
		usage: EMPTY_USAGE,
	};
}

/**
 * 没建过运行时的会话（索引里有、这次还没点开）读到的占位。
 *
 * 冻结是为了让「往 get() 的返回值里写」当场报错 —— 写入必须走 `patch()`，
 * 否则改的是原对象、绕过代理，界面不会更新（并发下最难查的那类 bug）。
 */
const EMPTY_RUNTIME: SessionRuntime = Object.freeze(
	emptyRuntime(),
) as SessionRuntime;

/** 内存里最多留几条会话的运行时；超出的 idle 会话回收掉，切回来再走 /history */
export const MAX_RUNTIME_SESSIONS = 30;

const sessions = $state<Record<string, SessionRuntime>>({});

/**
 * 读一条会话的运行时。没建过就返回冻结的空壳（渲染用，写入请走 `patch`）。
 *
 * 不要在 `$derived` / 渲染表达式里调 `ensure()`：那会在渲染期间建状态。
 */
export function get(id: string): SessionRuntime {
	if (!id) return EMPTY_RUNTIME;
	return sessions[id] ?? EMPTY_RUNTIME;
}

/**
 * 建（或用）一条会话的运行时。
 *
 * 必须返回 `sessions[id]` 而不是刚赋进去的那个裸对象：`$state` 会把赋值包成代理，
 * 拿裸对象改属性不会触发任何更新。
 */
export function ensure(id: string): SessionRuntime {
	if (!id) return EMPTY_RUNTIME;
	if (!sessions[id]) sessions[id] = emptyRuntime();
	return sessions[id];
}

/** 写一条会话的运行时；顺带刷新 `lastActivityAt` */
export function patch(id: string, fn: (rt: SessionRuntime) => void): void {
	if (!id) return;
	const rt = ensure(id);
	fn(rt);
	rt.lastActivityAt = Date.now();
}

/**
 * 这条会话还活着吗（有没有正在被维护的运行时）。
 *
 * `post()` 收尾时要用它兜一下：会话可能在中途被删除（`drop`），那时再 `patch`
 * 会凭空造出一条僵尸运行时，列表里看不到、内存里一直留着。
 */
export function has(id: string): boolean {
	return !!id && !!sessions[id];
}

export function setStatus(id: string, status: SessionStatus): void {
	patch(id, (rt) => {
		rt.status = status;
	});
}

/** 推一条提示，最多挂 3 条，旧的自动退场 */
export function pushNotice(
	id: string,
	level: Notice["level"],
	message: string,
	sessionId?: string,
): void {
	patch(id, (rt) => {
		rt.notices.push({
			id: crypto.randomUUID(),
			level,
			message,
			...(sessionId ? { sessionId } : {}),
		});
		if (rt.notices.length > 3) rt.notices.splice(0, rt.notices.length - 3);
	});
}

export function dropNotice(id: string, noticeId: string): void {
	patch(id, (rt) => {
		const i = rt.notices.findIndex((n) => n.id === noticeId);
		if (i >= 0) rt.notices.splice(i, 1);
	});
}

/**
 * 丢掉一条会话的运行时（删除会话、清空消息后重来时用）。
 *
 * 有流在跑就先 abort 掉本地 reader —— 否则那条循环会继续往一个已经没人看的
 * 对象里写。返回**是否还有必要给服务端发 `/stop`**（store 自己不发请求）。
 */
export function drop(id: string): boolean {
	const rt = sessions[id];
	if (!rt) return false;
	const wasRunning = !!rt.abortCtl || rt.status === "streaming";
	rt.abortCtl?.abort();
	delete sessions[id];
	return wasRunning;
}

/** 只清内容，会话本身留着（清空消息但保留会话） */
export function reset(id: string): void {
	patch(id, (rt) => {
		rt.msgs = [];
		rt.mirror = [];
		rt.queue = [];
		rt.notices = [];
		rt.error = "";
		rt.expandedTools = {};
		rt.stickToBottom = true;
		rt.usedFollowups = [];
		rt.usage = EMPTY_USAGE;
	});
}

/** 正在跑的会话 id（`beforeunload` 要给每一条发 `/stop`） */
export function runningIds(): string[] {
	return Object.keys(sessions).filter(
		(id) => sessions[id].status === "streaming",
	);
}

export function streamingCount(): number {
	return runningIds().length;
}

export function anyStreaming(): boolean {
	return runningIds().length > 0;
}

export function markUnread(id: string): void {
	patch(id, (rt) => {
		rt.unread = true;
	});
}

export function clearUnread(id: string): void {
	if (!sessions[id]?.unread) return;
	patch(id, (rt) => {
		rt.unread = false;
	});
}

/**
 * 回收：只留「最近 `limit` 条 + 正在跑的 + 当前正在看的」。
 *
 * 丢的是内存里的 `msgs`，重新切回来照旧从 `/history` 拉，索引不动。
 */
export function recycle(keepIds: string[], limit = MAX_RUNTIME_SESSIONS): void {
	const ids = Object.keys(sessions);
	if (ids.length <= limit) return;
	const keep = new Set(keepIds);
	const idle = ids
		.filter(
			(id) =>
				!keep.has(id) &&
				sessions[id].status !== "streaming" &&
				sessions[id].status !== "restoring",
		)
		.sort((a, b) => sessions[a].lastActivityAt - sessions[b].lastActivityAt);
	let excess = ids.length - limit;
	for (const id of idle) {
		if (excess <= 0) break;
		delete sessions[id];
		excess--;
	}
}

/**
 * 收下一个 `usage` 事件：累加到会话上，返回这一轮的用量（全 0 / 脏数据返回 null）。
 *
 * `usage` 事件发生在整轮 tool loop 收尾时（`_agent-loop.ts:453`），一轮问答只有一条，
 * 但**同一条会话可以有多次问答**，所以这里是累加而不是覆盖。
 */
export function recordUsage(id: string, event: unknown): UsageTotals | null {
	const turn = usageFromEvent(event);
	if (!turn) return null;
	patch(id, (rt) => {
		rt.usage = addUsage(rt.usage, turn);
	});
	return turn;
}

// ── msgs 的小工具（纯对象操作，写进代理里才有反应） ──────────────────────

/** 一条 assistant 消息里的全部正文，拼成一串（回灌 mirror 用） */
export function turnText(parts: Part[]): string {
	return parts
		.filter((p): p is TextPart => p.kind === "text")
		.map((p) => p.content)
		.join("");
}

/**
 * 往**指定的**那一轮 assistant 里追加正文。
 *
 * 本变更的关键修复点：旧实现是「写到 msgs 最后一条」，并发时谁最后写谁串台。
 * 现在目标消息由 `post()` 持有引用一路传进来，跟「谁是最后一条」无关。
 */
export function appendTextTo(turn: AssistantMsg, piece: string): void {
	if (!piece) return;
	const last = turn.parts[turn.parts.length - 1];
	if (last?.kind === "text") last.content += piece;
	else turn.parts.push({ kind: "text", content: piece });
}
