<script lang="ts">
import Icon from "@iconify/svelte";
import type { ConversationMeta } from "@utils/chat-core";
import ChatOrb from "./ChatOrb.svelte";

/**
 * 会话列表：桌面端是常驻在聊天面板左侧的一列，移动端是覆盖上来的抽屉。
 *
 * 列表数据**只来自 localStorage**，不调服务端：`store.listConversations` 是账号级的，
 * 没有 userId 维度，取出来会把整个 EdgeOne 项目下所有访客的会话标题一起列出来。
 * 打开某条会话时正文才从 /history 拉。
 */

interface Props {
	open: boolean;
	/** 桌面端（xl 以上）用常驻列；否则用抽屉 */
	inline?: boolean;
	conversations: ConversationMeta[];
	currentId: string;
	/** 正在流式回答：切换 / 删除 / 新建一律禁用 */
	busy?: boolean;
	select: (id: string) => void;
	rename: (id: string, title: string) => void;
	/** 清空服务端消息，但保留这条会话 */
	clear: (id: string) => void;
	remove: (id: string) => void;
	close: () => void;
}

let {
	open,
	inline = false,
	conversations,
	currentId,
	busy = false,
	select,
	rename,
	clear,
	remove,
	close,
}: Props = $props();

/** 正在内联重命名的会话 id */
let editingId = $state("");
let editingText = $state("");
/** 等待二次确认的会话 id，以及等的是哪个动作：删除会把会话整个删掉，清空只清消息 */
let confirming = $state<{ id: string; action: "clear" | "delete" } | null>(
	null,
);
let editEl = $state<HTMLInputElement | null>(null);

/** 二次确认条上要执行的东西 */
const CONFIRM_TEXT: Record<
	"clear" | "delete",
	{ hint: string; button: string }
> = {
	clear: { hint: "清空这条会话的消息，会话本身保留", button: "清空" },
	delete: { hint: "服务端消息也会一起删掉", button: "删除" },
};

type Group = { label: string; items: ConversationMeta[] };

/** 按「今天 / 昨天 / 近 7 天 / 更早」分组；空组不渲染 */
function groupConversations(list: ConversationMeta[]): Group[] {
	const start = new Date();
	start.setHours(0, 0, 0, 0);
	const today = start.getTime();
	const day = 86_400_000;
	const buckets: Group[] = [
		{ label: "今天", items: [] },
		{ label: "昨天", items: [] },
		{ label: "近 7 天", items: [] },
		{ label: "更早", items: [] },
	];
	for (const c of list) {
		if (c.updatedAt >= today) buckets[0].items.push(c);
		else if (c.updatedAt >= today - day) buckets[1].items.push(c);
		else if (c.updatedAt >= today - 6 * day) buckets[2].items.push(c);
		else buckets[3].items.push(c);
	}
	return buckets.filter((b) => b.items.length);
}

let groups = $derived(groupConversations(conversations));

function beginRename(id: string, title: string) {
	if (busy) return;
	editingId = id;
	editingText = title;
	confirming = null;
	void Promise.resolve().then(() => editEl?.select());
}

function commitRename() {
	if (!editingId) return;
	const id = editingId;
	const title = editingText.trim();
	editingId = "";
	if (title) rename(id, title);
}

function cancelRename() {
	editingId = "";
	editingText = "";
}

function pick(id: string) {
	if (busy || editingId) return;
	select(id);
}

/** 同一个按钮再点一次就收起确认条；换动作也要重新确认 */
function askConfirm(id: string, action: "clear" | "delete") {
	if (busy) return;
	confirming =
		confirming?.id === id && confirming.action === action
			? null
			: { id, action };
}

function doConfirm() {
	const target = confirming;
	confirming = null;
	if (!target) return;
	if (target.action === "clear") clear(target.id);
	else remove(target.id);
}

function onKeydown(e: KeyboardEvent) {
	if (e.key === "Escape") {
		e.stopPropagation();
		if (editingId) cancelRename();
		else if (confirming) confirming = null;
		else close();
	}
}
</script>

<svelte:window on:keydown={open || inline ? onKeydown : undefined} />

{#snippet body()}
	<div class="flex h-11 shrink-0 items-center gap-2 px-3">
		<ChatOrb size="sm" />
		<span class="min-w-0 flex-1 truncate text-[0.85rem] font-bold text-90">站内助手</span>
		<button
			class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-black/40 transition hover:bg-black/[0.06] hover:text-black/70 dark:text-white/40 dark:hover:bg-white/10 dark:hover:text-[var(--primary)]"
			aria-label="关闭会话列表"
			onclick={close}
		>
			<Icon icon={inline ? "material-symbols:left-panel-close-outline-rounded" : "material-symbols:close-rounded"} class="text-[1.1rem]" />
		</button>
	</div>

	<div class="px-3 pb-2">
		<button
			class="flex w-full items-center gap-2 rounded-full bg-[var(--btn-regular-bg)] px-3.5 py-2.5 text-[0.8rem] font-medium text-[var(--btn-content)] transition hover:bg-[var(--btn-regular-bg-hover)] disabled:opacity-50"
			disabled={busy}
			onclick={() => {
				select("");
				// 抽屉点完就收起来；桌面端的常驻侧栏保持打开
				if (!inline) close();
			}}
		>
			<Icon icon="material-symbols:edit-square-outline-rounded" class="text-[1.05rem]" />
			新对话
		</button>
	</div>

	<div class="chat-history-list min-h-0 flex-1 overflow-y-auto px-2 pb-3">
		{#if !conversations.length}
			<p class="mx-1 rounded-xl bg-black/[0.03] px-3 py-4 text-[0.72rem] leading-relaxed text-black/40 dark:bg-white/[0.05] dark:text-white/40">
				还没有历史会话。聊过几轮之后，这里会按时间列出来。
			</p>
		{/if}

		{#each groups as group (group.label)}
			<p class="px-3 pb-1 pt-3 text-[0.68rem] font-medium text-black/35 dark:text-white/35">{group.label}</p>
			{#each group.items as c (c.id)}
				<div class="group relative">
					{#if editingId === c.id}
						<input
							bind:this={editEl}
							class="w-full rounded-full border border-[var(--primary)]/50 bg-white/70 px-3 py-2 text-[0.78rem] text-90 outline-none dark:bg-black/30"
							bind:value={editingText}
							maxlength="60"
							onkeydown={(e) => {
								if (e.key === "Enter" && !e.isComposing) {
									e.preventDefault();
									commitRename();
								} else if (e.key === "Escape") {
									e.preventDefault();
									cancelRename();
								}
							}}
							onblur={commitRename}
						/>
					{:else}
						<button
							class="flex w-full items-center gap-2 rounded-full px-3 py-2 text-left transition {c.id === currentId
								? 'bg-black/[0.06] text-90 dark:bg-white/10'
								: 'text-black/65 hover:bg-black/[0.04] dark:text-white/65 dark:hover:bg-white/[0.06]'}"
							disabled={busy}
							onclick={() => pick(c.id)}
							title={c.title}
						>
							<span class="min-w-0 flex-1 truncate text-[0.78rem] {c.id === currentId ? 'font-medium' : ''}">
								{c.title}
							</span>
							{#if c.id === currentId}
								<span class="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--primary)]" aria-label="当前会话"></span>
							{/if}
						</button>
						<div class="absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5 opacity-0 transition focus-within:opacity-100 group-hover:opacity-100">
							<button
								class="flex h-6 w-6 items-center justify-center rounded-full bg-[var(--card-bg)] text-black/40 shadow-sm transition hover:text-[var(--primary)] dark:text-white/40"
								title="重命名"
								aria-label="重命名会话"
								disabled={busy}
								onclick={() => beginRename(c.id, c.title)}
							>
								<Icon icon="material-symbols:edit-outline-rounded" class="text-[0.9rem]" />
							</button>
							<button
								class="flex h-6 w-6 items-center justify-center rounded-full bg-[var(--card-bg)] text-black/40 shadow-sm transition hover:text-amber-500 dark:text-white/40"
								title={confirming?.id === c.id && confirming.action === "clear" ? "再点一次确认清空" : "清空消息（保留会话）"}
								aria-label="清空会话消息"
								disabled={busy}
								onclick={() => askConfirm(c.id, "clear")}
							>
								<Icon icon="material-symbols:delete-sweep-outline-rounded" class="text-[0.9rem]" />
							</button>
							<button
								class="flex h-6 w-6 items-center justify-center rounded-full bg-[var(--card-bg)] text-black/40 shadow-sm transition hover:text-red-500 dark:text-white/40"
								title={confirming?.id === c.id && confirming.action === "delete" ? "再点一次确认删除" : "删除"}
								aria-label="删除会话"
								disabled={busy}
								onclick={() => askConfirm(c.id, "delete")}
							>
								<Icon icon="material-symbols:delete-outline-rounded" class="text-[0.9rem]" />
							</button>
						</div>
					{/if}
				</div>

				{#if confirming?.id === c.id}
					<div
						class="mx-1 mb-1 mt-1 flex items-center gap-2 rounded-xl px-2.5 py-2 text-[0.68rem] {confirming.action === 'delete'
							? 'bg-red-500/10 text-red-500'
							: 'bg-amber-500/10 text-amber-700 dark:text-amber-300'}"
					>
						<span class="flex-1 leading-snug">{CONFIRM_TEXT[confirming.action].hint}</span>
						<button
							class="rounded-full px-2 py-0.5 text-white {confirming.action === 'delete' ? 'bg-red-500' : 'bg-amber-500'}"
							onclick={doConfirm}
						>{CONFIRM_TEXT[confirming.action].button}</button>
						<button
							class="rounded-full bg-black/10 px-2 py-0.5 text-black/60 dark:bg-white/15 dark:text-white/70"
							onclick={() => (confirming = null)}
						>取消</button>
					</div>
				{/if}
			{/each}
		{/each}
	</div>

	<div class="border-t border-black/5 px-3 py-2.5 dark:border-white/10">
		{#if busy}
			<p class="text-[0.66rem] leading-relaxed text-black/40 dark:text-white/40">
				正在回答，先点「停止」再切换会话。
			</p>
		{:else}
			<p class="text-[0.66rem] leading-relaxed text-black/35 dark:text-white/35">
				会话只保存在这台设备的浏览器里。
			</p>
		{/if}
	</div>
{/snippet}

{#if inline}
	{#if open}
		<aside
			class="chat-rail hidden h-full w-[15.5rem] shrink-0 flex-col border-r border-black/[0.05] xl:flex dark:border-white/[0.06]"
			aria-label="历史会话"
		>
			{@render body()}
		</aside>
	{/if}
{:else if open}
	<div class="chat-history-mask" role="presentation" onclick={close}></div>
	<aside class="chat-history" aria-label="历史会话">
		{@render body()}
	</aside>
{/if}

<style>
	.chat-history-mask {
		position: absolute;
		inset: 0;
		z-index: 20;
		background: rgba(0, 0, 0, 0.28);
		animation: chat-mask-in 0.18s ease-out;
	}

	.chat-history {
		position: absolute;
		inset-block: 0;
		left: 0;
		z-index: 21;
		display: flex;
		flex-direction: column;
		width: 17rem;
		max-width: 86%;
		overflow: hidden;
		background: var(--page-bg);
		box-shadow: 12px 0 40px -24px rgba(0, 0, 0, 0.45);
		animation: chat-history-in 0.2s cubic-bezier(0.22, 1, 0.36, 1);
	}

	@keyframes chat-mask-in {
		from {
			opacity: 0;
		}
	}

	@keyframes chat-history-in {
		from {
			opacity: 0.4;
			transform: translateX(-1rem);
		}
		to {
			opacity: 1;
			transform: translateX(0);
		}
	}

	/* 侧栏就是页面底色，正文画布再在主色上抬一档 —— 靠明度分栏，不靠描边。
	   画布不能再用 card-bg：磨砂主题下它是半透明的，两层会互相透视。 */
	.chat-rail {
		background: var(--page-bg);
	}

	.chat-history-list::-webkit-scrollbar {
		width: 6px;
	}
	.chat-history-list::-webkit-scrollbar-thumb {
		background: rgba(128, 128, 128, 0.3);
		border-radius: 3px;
	}

	:global(:root.dark) .chat-history {
		background: var(--page-bg);
	}

	@media (prefers-reduced-motion: reduce) {
		.chat-history-mask,
		.chat-history {
			animation: none;
		}
	}
</style>
