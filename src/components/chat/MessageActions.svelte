<script lang="ts">
import Icon from "@iconify/svelte";
import { canMutate, isLastRoundAnswer, isLastUserTurn } from "@utils/chat-core";
import type { Snippet } from "svelte";
import * as sessionStore from "./chat-session.svelte";

/**
 * 一条消息下面的操作条。
 *
 * 只有它知道「这一轮能不能重答 / 能不能编辑」——判定全部收在这里，
 * 别再往 `ChatPanel.svelte` 的消息循环里塞 `canRegenerate` / `canCopy` 这类变量，
 * 那样每加一个按钮都要在父组件里多一份状态。父组件只提供回调，不提供判定。
 *
 * ## props 契约（后续的复制 / 朗读 / 导出都按这个加）
 *
 * - `sessionId` + `messageIndex`：说的是**哪条会话的哪一条消息**。会话状态（是否在跑、
 *   有没有排队）从这里自己读，父组件不用传进来。
 * - `source`：`"assistant"` 走重答，`"user"` 走编辑重发。一条消息只会有其中一种。
 * - `onRegenerate` / `onEdit`：**只做事，不判定**。是否可点由本组件算好后决定。
 * - `actions`：附加按钮的 snippet，拿到 `MessageActionsSlot` 上下文（见下）。
 *   新按钮 = 一条 `{@render}` 里的按钮 + 一个回调，不用重排布局。
 *
 * 判定规则：只对**最后一轮**给入口。中间轮次截断会把后面的对话整段丢掉，
 * 语义说不清，干脆不给 —— 所以中间那条消息下面这块是空渲染，不占位置。
 */

/** 附加按钮能拿到的东西，省得每个新按钮自己再算一遍 */
export interface MessageActionsSlot {
	/** 这一轮的正文（assistant 拼全部 text 片段，user 就是 content）。复制 / 朗读 / 导出都取它 */
	text: string;
	/**
	 * 这条会话正在跑或正在恢复：**会改状态**的操作（重答、编辑）必须看它。
	 *
	 * 复制这类只读操作别用它挡住自己 —— 见 `busy`。
	 */
	locked: boolean;
	/**
	 * 这条会话有流在跑（`locked` 的子集，不含 restoring）。
	 *
	 * 给「正文还在长」的场景用：复制可以照做（复制到当前已有的部分），
	 * 朗读 / 导出最好先禁用，因为读到的是一段没说完的话。
	 */
	busy: boolean;
	/** 按钮的公共 class，附加按钮直接复用，别另起一套样式 */
	actionClass: string;
	sessionId: string;
	messageIndex: number;
	source: "assistant" | "user";
}

interface Props {
	sessionId: string;
	messageIndex: number;
	source: "assistant" | "user";
	/** 丢掉最后一条回答，用同一个问题重跑。判定已做，回调里只管发请求 */
	onRegenerate?: (sessionId: string, messageIndex: number) => void;
	/** 进入编辑态。真正的输入框在父组件的 user 气泡里，这里只负责通知 */
	onEdit?: (sessionId: string, messageIndex: number) => void;
	actions?: Snippet<[MessageActionsSlot]>;
}

let { sessionId, messageIndex, source, onRegenerate, onEdit, actions }: Props =
	$props();

/**
 * 按钮的公共 class。后续加按钮（复制 / 朗读 / 导出）直接用它，
 * 尺寸和禁用态就不会各写一套 —— 触屏可点区域靠 `h-8 min-w-8` 保证 ≥ 32px。
 */
const ACTION_CLASS =
	"chat-act flex h-8 min-w-8 items-center justify-center gap-1 rounded-full px-2 text-[0.72rem] transition disabled:opacity-35";

/** 只读视图；写入一律走 sessionStore.patch（见 chat-session 的 EMPTY_RUNTIME 注释） */
const runtime = $derived(sessionStore.get(sessionId));
/**
 * 能不能改这条会话。`canMutate` 只看传进来的那条状态（`isCurrent` 不参与判定，
 * 别的地方传的是「这条是不是当前会话」，这里没有那个概念）。
 */
const locked = $derived(
	!canMutate({ status: runtime.status, isCurrent: true }),
);
/** 有流在跑：文案要区分「马上就好」和「正在恢复」 */
const streaming = $derived(runtime.status === "streaming");
const queued = $derived(runtime.queue.length);

const canRegenerate = $derived(
	source === "assistant" && isLastRoundAnswer(runtime.msgs, messageIndex),
);
const canEdit = $derived(
	source === "user" && isLastUserTurn(runtime.msgs, messageIndex),
);

/** 这一轮的正文：复制 / 朗读 / 导出都从这里取，不用各自再去翻 parts */
const text = $derived.by(() => {
	const msg = runtime.msgs[messageIndex];
	if (!msg) return "";
	if (msg.role === "user") return msg.content;
	return sessionStore.turnText(msg.parts);
});

const slot: MessageActionsSlot = $derived({
	text,
	locked,
	busy: streaming,
	actionClass: ACTION_CLASS,
	sessionId,
	messageIndex,
	source,
});

/**
 * 重答前先把这条会话排队里的消息清掉。
 *
 * 不清的话：刚重跑还没出结果，上一轮的排队消息就接着发了，用户看到的是
 * 「重答的答案」和「原本想等会儿问的那条」挤在一起。判定按**这条会话**走，
 * 别的会话在跑与本条无关（所以不看全局 busy）。
 */
function drainQueue(what: string) {
	if (!queued) return;
	sessionStore.patch(sessionId, (rt) => {
		rt.queue = [];
	});
	sessionStore.pushNotice(
		sessionId,
		"info",
		`已${what}，排队中的 ${queued} 条消息一并取消了。`,
	);
}

function regenerate() {
	if (locked || !canRegenerate) return;
	drainQueue("重答");
	onRegenerate?.(sessionId, messageIndex);
}

function edit() {
	if (locked || !canEdit) return;
	drainQueue("回到编辑");
	onEdit?.(sessionId, messageIndex);
}

const regenerateHint = $derived(
	queued
		? `丢掉这条回答重跑一次（会先取消 ${queued} 条排队消息）`
		: "丢掉这条回答，用同一个问题重跑一次",
);
</script>

{#if canRegenerate || canEdit || actions}
	<div class="chat-actions flex flex-wrap items-center gap-1">
		{#if canRegenerate}
			<button
				class="{ACTION_CLASS} hover:bg-black/[0.06] hover:text-[var(--primary)] dark:hover:bg-white/10"
				disabled={locked}
				title={streaming ? "这条正在回答，先等它答完" : regenerateHint}
				aria-label="重新生成这条回答"
				onclick={regenerate}
			>
				<Icon icon="material-symbols:refresh-rounded" class="text-[1rem]" />
				<span class="hidden sm:inline">重答</span>
			</button>
		{/if}

		{#if canEdit}
			<button
				class="{ACTION_CLASS} hover:bg-black/[0.06] hover:text-[var(--primary)] dark:hover:bg-white/10"
				disabled={locked}
				title="改一下这条再发（后面的对话会重新生成）"
				aria-label="编辑这条消息"
				onclick={edit}
			>
				<Icon icon="material-symbols:edit-outline-rounded" class="text-[1rem]" />
				<span class="hidden sm:inline">编辑</span>
			</button>
		{/if}

		{#if actions}
			{@render actions(slot)}
		{/if}
	</div>
{/if}

<style>
	.chat-actions {
		/* 默认低调，鼠标上来才明显：一行按钮全长亮会把正文挤成配角 */
		opacity: 0.55;
		transition: opacity 0.18s ease;
	}

	.chat-actions:hover,
	.chat-actions:focus-within {
		opacity: 1;
	}

	/* 触屏没有 hover，别让按钮一直是灰的 */
	@media (hover: none) {
		.chat-actions {
			opacity: 1;
		}
	}

	.chat-act {
		color: color-mix(in oklch, var(--primary) 45%, rgba(128, 128, 128, 0.9));
	}

	:global(:root.dark) .chat-act {
		color: rgba(255, 255, 255, 0.55);
	}
</style>
