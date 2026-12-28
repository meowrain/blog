<script lang="ts">
import Icon from "@iconify/svelte";
import { canMutate, isLastRoundAnswer, isLastUserTurn } from "@utils/chat-core";
import { copyText } from "@utils/clipboard";
import { hasSpeakableText } from "@utils/speech-core";
import {
	type NoticeFn,
	isReadingKey,
	isStaleReading,
	reader,
	startReading,
	stopReading,
} from "@utils/speech-reader.svelte";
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
 *
 * ## 朗读按钮（feat/chat-read-aloud）
 *
 * 正文取自 `text`（上一轮的正文），按 `会话id#消息下标` 认「哪条在念」。三条硬约束
 * 见 `utils/speech-reader.svelte.ts` 的头注释，这里只记最容易踩的一条：
 * **点击处理函数不能写成 `async` / 不能先 `await` 点什么** —— `startReading()` 首行
 * 就要在 click 的同步段里 `unlockSpeech()`，晚一步等音频合成回来手势就过期了，
 * 浏览器的自动播放策略会把 `play()` 拦掉。
 *
 * 「内容有更新」：朗读取的是点击那一刻的正文快照，流式追加不会打断它；念的过程中
 * 正文变长了，这里给一条可点的提示重新念最新版本。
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
	/** 往当前会话挂一条提示（朗读降级 / 被电台顶掉时用） */
	onNotice?: NoticeFn;
	actions?: Snippet<[MessageActionsSlot]>;
}

let {
	sessionId,
	messageIndex,
	source,
	onRegenerate,
	onEdit,
	onNotice,
	actions,
}: Props = $props();

/**
 * 按钮的公共 class。后续加按钮（复制 / 朗读 / 导出）直接用它，
 * 尺寸和禁用态就不会各写一套 —— 触屏可点区域靠 `h-8 min-w-8` 保证 ≥ 32px。
 */
const ACTION_CLASS =
	"chat-act flex h-8 min-w-8 items-center justify-center gap-1 rounded-full px-2 text-[length:var(--chat-fs-meta,0.72rem)] transition disabled:opacity-35";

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

// ── 朗读 ──────────────────────────────────────────────────────────

/** 这条回答的稳定标识（会话 + 消息下标），缓存与「哪条在念」都按它认 */
const readKey = $derived(`${sessionId}#${messageIndex}`);
/** 正在念的是不是这一条 */
const active = $derived(isReadingKey(readKey));
/** 念到一半正文又长了（还在流式生成）：给一句「可重新朗读」 */
const stale = $derived(active && isStaleReading(readKey, text));
/**
 * 有没有字可念：纯代码块 / 空白的回答不给按钮。
 *
 * 走 `hasSpeakableText()` 的便宜判断而**不是完整切段**：流式生成时正文每来一个
 * token 都会重算这条 derived，把切段那套正则挂在上面等于跟着 token 白跑一遍。
 */
const speakable = $derived(source === "assistant" && hasSpeakableText(text));
const reading = $derived(active && reader.status === "loading");
const progress = $derived(
	active && reader.total > 1 ? `${reader.index + 1}/${reader.total}` : "",
);

/**
 * 朗读 / 停止。**这里不能加 await**：`startReading()` 的首行是「停上一轮 + unlockSpeech()」，
 * 必须留在 click 的同步执行段里（理由见文件头）。
 */
function toggleRead() {
	if (active) {
		stopReading();
		return;
	}
	startReading({ key: readKey, markdown: text, onNotice });
}

/** 「内容有更新」：直接重念最新版（startReading 内部会先把旧的一轮停掉） */
function restartRead() {
	startReading({ key: readKey, markdown: text, onNotice });
}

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

// ── 复制这条回答 ──────────────────────────────────────────────────

/** 复制成功 / 失败反馈：按钮换成对勾 1 秒（失败给红色，同代码块的口径） */
let copyState = $state<"idle" | "copied" | "failed">("idle");
let copyTimer: ReturnType<typeof setTimeout> | undefined;

/** 有没有东西可复制：空白 / 只有工具卡的回答不给按钮 */
const copyable = $derived(text.trim().length > 0);

function clearCopyTimer() {
	if (copyTimer !== undefined) {
		clearTimeout(copyTimer);
		copyTimer = undefined;
	}
	// 切到另一条 / 卸载时把状态收干净，别把对勾带到别的消息上
	if (copyState !== "idle") copyState = "idle";
}

function markCopyState(next: "copied" | "failed") {
	clearCopyTimer();
	copyState = next;
	copyTimer = setTimeout(() => {
		copyState = "idle";
		copyTimer = undefined;
	}, next === "copied" ? 1000 : 1600);
}

/**
 * 复制整条回答（`text` 是 Markdown 源文本，与导出 .md 一致）。
 *
 * 流式生成中也允许点：复制的是这一刻已经收到的部分（见 `MessageActionsSlot.busy` 注释），
 * 所以 `disabled` 只看 `copyable`、不看 `locked` / `busy`。
 */
async function copyAnswer() {
	if (!copyable) return;
	markCopyState((await copyText(text)) ? "copied" : "failed");
}

$effect(() => () => clearCopyTimer());
</script>

{#if canRegenerate || canEdit || speakable || copyable || actions}
	<div class="chat-actions flex flex-wrap items-center gap-1">
		{#if copyable}
			<button
				class="{ACTION_CLASS} copy-act hover:bg-black/[0.06] hover:text-[var(--primary)] dark:hover:bg-white/10"
				class:is-copied={copyState === "copied"}
				class:is-failed={copyState === "failed"}
				title={copyState === "failed"
					? "复制失败，请手动选中文字复制"
					: copyState === "copied"
						? "已复制"
						: "复制这条回答（Markdown）"}
				aria-label={copyState === "copied" ? "已复制这条回答" : "复制这条回答"}
				onclick={() => void copyAnswer()}
			>
				{#if copyState === "copied"}
					<Icon icon="material-symbols:check-rounded" class="text-[length:var(--chat-fs-icon,1rem)]" />
				{:else}
					<Icon icon="material-symbols:content-copy-rounded" class="text-[length:var(--chat-fs-icon,1rem)]" />
				{/if}
				<span class="hidden sm:inline">
					{copyState === "copied" ? "已复制" : copyState === "failed" ? "复制失败" : "复制"}
				</span>
			</button>
		{/if}

		{#if canRegenerate}
			<button
				class="{ACTION_CLASS} hover:bg-black/[0.06] hover:text-[var(--primary)] dark:hover:bg-white/10"
				disabled={locked}
				title={streaming ? "这条正在回答，先等它答完" : regenerateHint}
				aria-label="重新生成这条回答"
				onclick={regenerate}
			>
				<Icon icon="material-symbols:refresh-rounded" class="text-[length:var(--chat-fs-icon,1rem)]" />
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
				<Icon icon="material-symbols:edit-outline-rounded" class="text-[length:var(--chat-fs-icon,1rem)]" />
				<span class="hidden sm:inline">编辑</span>
			</button>
		{/if}

		{#if speakable}
			<button
				class="{ACTION_CLASS} hover:bg-black/[0.06] hover:text-[var(--primary)] dark:hover:bg-white/10"
				class:is-active={active}
				aria-pressed={active}
				title={active ? "停止朗读（切走或离开页面也会停）" : "用站内神经语音念这条回答"}
				aria-label={active ? "停止朗读这条回答" : "朗读这条回答"}
				onclick={toggleRead}
			>
				{#if reading}
					<Icon icon="material-symbols:progress-activity" class="chat-action-spin text-[length:var(--chat-fs-icon,1rem)]" />
				{:else}
					<Icon
						icon={active
							? "material-symbols:stop-circle-outline-rounded"
							: "material-symbols:volume-up-outline-rounded"}
						class="text-[length:var(--chat-fs-icon,1rem)]"
					/>
				{/if}
				<span class="hidden sm:inline">{active ? "停止" : "朗读"}</span>
				{#if progress}
					<span class="text-[length:var(--chat-fs-caption,0.62rem)] opacity-60">{progress}</span>
				{/if}
			</button>
		{/if}

		{#if stale}
			<button
				class="{ACTION_CLASS} is-hint hover:bg-black/[0.06] hover:text-[var(--primary)] dark:hover:bg-white/10"
				title="朗读的是点击那一刻的内容快照，点这里重念最新版本"
				aria-label="重新朗读最新内容"
				onclick={restartRead}
			>
				<Icon icon="material-symbols:refresh-rounded" class="text-[length:var(--chat-fs-icon-sm,0.9rem)]" />
				<span class="hidden sm:inline">内容有更新，重新朗读</span>
			</button>
		{/if}

		{#if actions}
			{@render actions(slot)}
		{/if}
	</div>
{/if}

<style>
	.chat-actions {
		/* 默认稍淡，鼠标上来才全亮：一行按钮全亮会把正文挤成配角，但 0.55 太淡看不清 */
		opacity: 0.75;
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

	.chat-act.is-copied {
		color: var(--primary);
	}

	.chat-act.is-failed {
		color: rgb(239 68 68);
	}

	.chat-act {
		color: color-mix(in oklch, var(--primary) 45%, rgba(128, 128, 128, 0.9));
	}

	:global(:root.dark) .chat-act {
		color: rgba(255, 255, 255, 0.55);
	}

	/* 正在念：底色用主题色，一眼看出「这条在出声」 */
	.chat-act.is-active {
		background: color-mix(in oklch, var(--primary) 14%, transparent);
		color: var(--primary);
	}

	.chat-act.is-hint {
		color: color-mix(in oklch, var(--primary) 75%, transparent);
	}

	.chat-act :global(.chat-action-spin) {
		animation: chat-action-spin 1.1s linear infinite;
	}

	@keyframes chat-action-spin {
		to {
			transform: rotate(360deg);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.chat-act :global(.chat-action-spin) {
			animation: none;
		}
	}
</style>
