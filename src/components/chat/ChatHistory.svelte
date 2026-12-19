<script lang="ts">
import Icon from "@iconify/svelte";
import {
	type ConversationMeta,
	RAIL_DEFAULT_REM,
	RAIL_MAX_REM,
	RAIL_MIN_REM,
	type SessionStatus,
	canMutate,
	canSelect,
	clampRailWidth,
	parseRailWidth,
} from "@utils/chat-core";
import { flattenGroups, groupConversations } from "@utils/chat-history-rows";
import { FLIP_MS, ROW_OUT_MS, collapseOut, motionMs } from "@utils/chat-motion";
import { untrack } from "svelte";
import { flip } from "svelte/animate";
import { prefersReducedMotion } from "svelte/motion";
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
	/** 这条会话的运行状态：切换 / 改名 / 删除都按**这一条**判定 */
	statusOf: (id: string) => SessionStatus;
	/** 后台答完还没看过：列表里挂一个小圆点 */
	unreadOf: (id: string) => boolean;
	select: (id: string) => void;
	rename: (id: string, title: string) => void;
	/** 清空服务端消息，但保留这条会话。**等它 resolve** 再撤掉行内加载态 */
	clear: (id: string) => Promise<void> | void;
	/** 删除这条会话（服务端 + 本地索引）。同上，返回值决定行内加载态挂多久 */
	remove: (id: string) => Promise<void> | void;
	/** 导出这条会话的 Markdown（按会话，所以放在这一条的操作里） */
	exportMarkdown: (id: string) => void;
	/** 用这条会话的信息生成一张分享图 */
	shareCard: (id: string) => void;
	close: () => void;
}

let {
	open,
	inline = false,
	conversations,
	currentId,
	statusOf,
	unreadOf,
	select,
	rename,
	clear,
	remove,
	exportMarkdown,
	shareCard,
	close,
}: Props = $props();

/**
 * 桌面端左栏宽度（rem）。
 *
 * 存在 localStorage 里，和会话索引一样只活在浏览器里；读不到 / 脏数据回默认。
 * 拖拽、方向键、双击恢复都只是改这一个数，宽度是**受控**的，没有第二份真相。
 */
const RAIL_KEY = "eo_chat_rail_width";
/** 方向键一次挪多少 */
const RAIL_KEY_STEP_REM = 0.5;

function readRailWidth(): number {
	if (typeof window === "undefined") return RAIL_DEFAULT_REM;
	try {
		return parseRailWidth(localStorage.getItem(RAIL_KEY));
	} catch {
		return RAIL_DEFAULT_REM;
	}
}

let railWidth = $state(readRailWidth());
/** 正在拖：只有它为真时才挂全局的 user-select / cursor 抑制 */
let resizing = $state(false);
/** 拖拽起点：按下时的指针横坐标、当时的宽度、以及 1rem 等于多少像素 */
let dragX = 0;
let dragStart = RAIL_DEFAULT_REM;
let dragRemPx = 16;

function persistRailWidth() {
	try {
		localStorage.setItem(RAIL_KEY, String(railWidth));
	} catch {
		// 隐私模式写不进去就算了，本次会话内宽度照样有效
	}
}

function setRailWidth(rem: number) {
	railWidth = clampRailWidth(rem);
}

function resetRailWidth() {
	setRailWidth(RAIL_DEFAULT_REM);
	persistRailWidth();
}

/**
 * rem 和像素换算得知道根字号：站点按 16px 算，但用户改过浏览器字号就得跟着走。
 * 只在按下时读一次，拖动过程中不清算样式 —— 每个 pointermove 都 getComputedStyle
 * 会把整帧拖成强制重排。
 */
function rootRemPx(): number {
	const px = Number.parseFloat(
		getComputedStyle(document.documentElement).fontSize,
	);
	return Number.isFinite(px) && px > 0 ? px : 16;
}

function onResizeStart(e: PointerEvent) {
	if (e.button !== 0) return;
	// 拖拽条没有可拖的内容：不让浏览器顺手起个选区 / 触发原生拖放
	e.preventDefault();
	resizing = true;
	dragX = e.clientX;
	dragStart = railWidth;
	dragRemPx = rootRemPx();
	// preventDefault 挡掉了点击聚焦：手动补上，鼠标点过之后方向键也能微调
	(e.currentTarget as HTMLElement).focus({ preventScroll: true });
	(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
}

function onResizeMove(e: PointerEvent) {
	if (!resizing) return;
	setRailWidth(dragStart + (e.clientX - dragX) / dragRemPx);
}

/**
 * 松手 / 被取消 / 捕获丢失都走这里。
 *
 * 指针捕获挂在拖拽条自己身上：`pointerup` 在窗口外也能收到；侧栏被收起时
 * 拖拽条会被卸载，捕获随之消失 —— 所以 `lostpointercapture` 也得当收尾。
 */
function onResizeEnd() {
	resizing = false;
}

function onHandleKeydown(e: KeyboardEvent) {
	if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
	e.preventDefault();
	setRailWidth(
		railWidth +
			(e.key === "ArrowRight" ? RAIL_KEY_STEP_REM : -RAIL_KEY_STEP_REM),
	);
	persistRailWidth();
}

/**
 * 拖动期间整页禁选、指针换成 col-resize：鼠标划到正文上也不会选出一片蓝。
 *
 * 收尾也在这里：松手、指针被取消、侧栏收起（拖拽条整个卸载）都会走到清理函数，
 * 所以不需要再往 window 上挂 pointerup 监听。宽度在同一处落盘 —— 拖一次只写一次
 * localStorage，而不是每个 pointermove 都写；`untrack` 是为了让读宽度不算依赖，
 * 否则拖动中每隔一帧就会重跑一遍这个 effect。
 */
$effect(() => {
	if (!resizing) return;
	const { style } = document.body;
	const prevSelect = style.userSelect;
	const prevCursor = style.cursor;
	style.userSelect = "none";
	style.cursor = "col-resize";
	return () => {
		style.userSelect = prevSelect;
		style.cursor = prevCursor;
		untrack(persistRailWidth);
	};
});

/** 侧栏收起时拖不成了：把状态收干净，别留下一个禁止选中的 body */
$effect(() => {
	if (!open) resizing = false;
});

/** 正在内联重命名的会话 id */
let editingId = $state("");
let editingText = $state("");
/** 等待二次确认的会话 id，以及等的是哪个动作：删除会把会话整个删掉，清空只清消息 */
let confirming = $state<{ id: string; action: "clear" | "delete" } | null>(
	null,
);
/**
 * 正在展开「分享 / 导出」的会话 id。
 *
 * 和清空 / 删除共用同一套行内面板：这里不直接下载，而是先露出一句隐私提示
 * （会话里可能有人名、地址、内部链接），点第二步才真的导出。
 */
let sharing = $state<{ id: string } | null>(null);
let editEl = $state<HTMLInputElement | null>(null);

/** 二次确认条上要执行的东西 */
const CONFIRM_TEXT: Record<
	"clear" | "delete",
	{ hint: string; button: string }
> = {
	clear: { hint: "清空这条会话的消息，会话本身保留", button: "清空" },
	delete: { hint: "服务端消息也会一起删掉", button: "删除" },
};

/**
 * 正在等服务端的那一行。**加载态落在这一行上**，不是点完就收掉：
 * 请求期间确认条已经没了，这一行的四个动作全灰、对应的那个换成小转圈。
 */
let working = $state<{ id: string; action: "clear" | "delete" } | null>(null);

/** 减少动效：JS 侧决定「要不要等」，CSS 侧另有 media query */
let reduced = $derived(prefersReducedMotion.current);

/**
 * 分组 + 拍平成一层渲染行。
 *
 * **只保留一层 keyed each**：两层时要靠内层条目的 out 过渡，而它所在的分组一空
 * 就会被外层摘掉，动画被父节点一起带走；`flip` 也只补同组内的位。
 * `Date.now()` 不是响应式依赖 —— 跨零点不会自动重组，与改造前行为一致。
 */
let rows = $derived(
	flattenGroups(groupConversations(conversations, Date.now())),
);

/**
 * 空态提示的闸门：删除请求进行中 / 退场动画还在播时，不许「还没有历史会话」出现。
 *
 * 最后一条从 `conversations` 里摘掉的那一刻它还在塌陷，文字在这一帧压上来就成了
 * 「条目塌着、空态已经骑在头上」。所以计时**从行真正被摘掉那一刻**开始算，
 * 而不是从点击或请求返回算 —— 后者在删当前会话时要多等一次消息列的擦除。
 */
let removing = $state(false);

$effect(() => {
	// 行还在：等它被摘掉（`rows` 是 `conversations` 的派生，这里能追到）
	if (!removing || rows.length) return;
	// 用定时器而不是 `onoutroend`：outro 被中途打断（同 key 的行被重新插入）时
	// 那个事件不会派发，计数会永远漏上一笔 —— 那等于空态再也不出现
	const timer = setTimeout(
		() => {
			removing = false;
		},
		motionMs(ROW_OUT_MS, reduced),
	);
	return () => clearTimeout(timer);
});

/**
 * 这条会话现在能不能改名 / 清空 / 删除。
 *
 * 只拦「这条自己在跑」—— 别的会话在跑与它无关。旧实现是一个全局 `busy`，
 * 一条在跑就把整列都锁上，正是本变更要拆掉的东西。
 */
function mutableView(id: string): boolean {
	// 请求期间这一行的动作全灰：否则删除途中还能点重命名，写的是已经删掉的会话
	if (working?.id === id) return false;
	return canMutate({ status: statusOf(id), isCurrent: id === currentId });
}

/** 这条能不能切过去：只有正在恢复的才拦（正在跑的可以切，切过去能看到它跑到哪） */
function selectableView(id: string): boolean {
	if (working?.id === id) return false;
	return (
		id === currentId || canSelect({ status: statusOf(id), isCurrent: false })
	);
}

function isRunning(id: string): boolean {
	return statusOf(id) === "streaming";
}

function hasError(id: string): boolean {
	return statusOf(id) === "error";
}

function beginRename(id: string, title: string) {
	if (!mutableView(id)) return;
	editingId = id;
	editingText = title;
	confirming = null;
	sharing = null;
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
	if (editingId || !selectableView(id)) return;
	select(id);
}

/**
 * 展开 / 收起这条会话的分享面板。
 *
 * 不拦 `canMutate`：导出是**只读**的，正在回答的那条也该允许导出
 * （按已经收到的内容导，见 ChatPanel 的 exportTurnsOf）。
 */
function askShare(id: string) {
	if (editingId) return;
	confirming = null;
	sharing = sharing?.id === id ? null : { id };
}

function runShare(id: string, action: "markdown" | "card") {
	sharing = null;
	if (action === "markdown") exportMarkdown(id);
	else shareCard(id);
}

/** 同一个按钮再点一次就收起确认条；换动作也要重新确认 */
function askConfirm(id: string, action: "clear" | "delete") {
	if (working || !mutableView(id)) return;
	sharing = null;
	confirming =
		confirming?.id === id && confirming.action === action
			? null
			: { id, action };
}

/**
 * 确认条上的那一下。
 *
 * 顺序是有讲究的：先记下 `working`，再收掉确认条 —— 否则请求期间屏幕上什么都不剩，
 * 就是「确认条没了，会话还杵在那儿」。`await` 父组件的 promise 而不是 fire-and-forget，
 * 行内转圈才能跟着请求的真实长度走（Slow 3G 下一直转到请求结束）。
 *
 * 失败也不让确认条回来：提示由 ChatPanel 负责（`removeCurrent` 在切走之后才发）。
 */
async function doConfirm() {
	const target = confirming;
	// 防双击 / 防重入：请求没回来之前不接受第二次确认
	if (!target || working) return;
	working = { ...target };
	confirming = null;
	sharing = null;
	// 删除会让行退场，退场播完之前别让空态文字压上来
	if (target.action === "delete") removing = true;
	try {
		await (target.action === "clear" ? clear(target.id) : remove(target.id));
	} finally {
		working = null;
		// 请求被拦下 / 服务端失败但列表没动：行还在，闸门立刻放开，
		// 否则 `removing` 会永远是 true，空态再也出不来
		if (
			target.action === "delete" &&
			conversations.some((c) => c.id === target.id)
		)
			removing = false;
	}
}

function onKeydown(e: KeyboardEvent) {
	if (e.key === "Escape") {
		e.stopPropagation();
		if (editingId) cancelRename();
		else if (confirming) confirming = null;
		else if (sharing) sharing = null;
		else close();
	}
}

/**
 * 抽屉盖上来时把外层页面也锁住。
 *
 * `overscroll-behavior` 只管「滚动容器到头了别再往祖先传」，管不了「手指按在
 * 遮罩或抽屉头部时，根本没落在可滚容器上」——那种情况下页面照样跟着动。
 * 所以除了给容器加 overscroll-behavior，这里再补一层 body 兜底。
 * 只锁移动端抽屉（inline 是桌面端常驻列，不该动 body）。
 */
$effect(() => {
	if (inline || !open) return;
	const prev = document.body.style.overflow;
	document.body.style.overflow = "hidden";
	return () => {
		document.body.style.overflow = prev;
	};
});
</script>

<svelte:window onkeydown={open || inline ? onKeydown : undefined} />

{#snippet body()}
	<div class="flex h-11 shrink-0 items-center gap-2 px-3">
		<ChatOrb size="sm" />
		<span class="min-w-0 flex-1 truncate text-[length:var(--chat-fs-title,0.85rem)] font-bold text-90">站内助手</span>
		<button
			class="chat-history-head-close flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-black/40 transition hover:bg-black/[0.06] hover:text-black/70 dark:text-white/40 dark:hover:bg-white/10 dark:hover:text-[var(--primary)]"
			aria-label="关闭会话列表"
			onclick={close}
		>
			<Icon icon={inline ? "material-symbols:left-panel-close-outline-rounded" : "material-symbols:close-rounded"} class="text-[length:var(--chat-fs-icon-lg,1.1rem)]" />
		</button>
	</div>

	<div class="px-3 pb-2">
		<button
			class="flex w-full items-center gap-2 rounded-full bg-[var(--btn-regular-bg)] px-3.5 py-2.5 text-[length:var(--chat-fs-ui,0.8rem)] font-medium text-[var(--btn-content)] transition hover:bg-[var(--btn-regular-bg-hover)] disabled:opacity-50"
			onclick={() => {
				select("");
				// 抽屉点完就收起来；桌面端的常驻侧栏保持打开
				if (!inline) close();
			}}
		>
			<Icon icon="material-symbols:edit-square-outline-rounded" class="text-[length:var(--chat-fs-icon,1.05rem)]" />
			新对话
		</button>
	</div>

	<div class="chat-history-list min-h-0 flex-1 overflow-y-auto px-2 pb-3">
		<!-- 空态要等最后一条退场播完再出现，否则「条目塌着、文字已经压上来」 -->
		{#if !rows.length && !removing}
			<p class="mx-1 rounded-xl bg-black/[0.03] px-3 py-4 text-[length:var(--chat-fs-meta,0.72rem)] leading-relaxed text-black/40 dark:bg-white/[0.05] dark:text-white/40">
				还没有历史会话。聊过几轮之后，这里会按时间列出来。
			</p>
		{/if}

		<!--
			**一层** keyed each：分组在 utils/chat-history-rows 里拍平成「标题行 + 会话行」。
			两层时要靠内层条目的 out 过渡，而它所在的分组一空就被外层摘掉，动画被父节点一起带走；
			`animate:flip` 也只能补同一组内的位，跨组补位完全不动。标题行不挂 flip（位置很碎）。
		-->
		{#each rows as row (row.key)}
			<!--
				单根 + 一层 keyed each：`animate:` 只能挂在 keyed each 的直接子元素上，
				所以标题行和会话行共用这个 wrapper（标题行的 flip 时长给 0，位置变动很碎，不补位）。
				会话行的三个兄弟节点（按钮 / 分享面板 / 确认条）原来直接摊在 each 里，
				`transition:` 只作用于第一个 —— 另外两个退场时会被瞬间摘掉或残留成孤儿。
				组合过渡只能写成一个函数（collapseOut）：两个 `out:` 后一个会覆盖前一个。
			-->
			<svelte:element
				this={row.kind === "label" ? "p" : "div"}
				class={row.kind === "label"
					? "px-3 pb-1 pt-3 text-[length:var(--chat-fs-caption,0.68rem)] font-medium text-black/35 dark:text-white/35"
					: "group relative"}
				animate:flip={{ duration: row.kind === "label" ? 0 : motionMs(FLIP_MS, reduced) }}
				out:collapseOut={{ duration: ROW_OUT_MS, reduced }}
			>
				{#if row.kind === "label"}
					{row.label}
				{:else}
					{@const c = row.item}
					{@const busy = working?.id === c.id}
					{#if editingId === c.id}
						<input
							bind:this={editEl}
							class="chat-history-rename w-full rounded-full border border-[var(--primary)]/50 bg-white/70 px-3 py-2 text-[length:var(--chat-fs-ui,0.78rem)] text-90 outline-none dark:bg-black/30"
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
							disabled={!selectableView(c.id)}
							onclick={() => pick(c.id)}
							title={c.title}
						>
							<span class="chat-history-title min-w-0 flex-1 truncate text-[length:var(--chat-fs-ui,0.78rem)] {c.id === currentId ? 'font-medium' : ''}">
								{c.title}
							</span>
							<!-- 运行态 / 未读 / 出错：三种都用一个小指示灯表示，转圈表示这条路真的在跑 -->
							{#if isRunning(c.id)}
								<span
									class="chat-history-spin h-3 w-3 shrink-0 rounded-full border-2 border-[var(--primary)]/25 border-t-[var(--primary)]"
									aria-label="正在回答"
									title="正在回答"
								></span>
							{:else if hasError(c.id)}
								<!-- 失败排在未读前面：红的比「答完了」更需要一眼看到 -->
								<span
									class="h-1.5 w-1.5 shrink-0 rounded-full bg-red-500"
									aria-label="上次回答失败"
									title="上次回答失败"
								></span>
							{:else if unreadOf(c.id)}
								<span
									class="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--primary)]"
									aria-label="已答完，未查看"
									title="已答完，未查看"
								></span>
							{:else if c.id === currentId}
								<span class="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--primary)]" aria-label="当前会话"></span>
							{/if}
						</button>
						<!-- 请求期间这一行整条动作条全灰，正在做的那一个换成小转圈 -->
						<div
							class="chat-history-actions absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5 transition"
							class:is-working={busy}
						>
							<button
								class="flex h-6 w-6 items-center justify-center rounded-full bg-[var(--card-bg)] text-black/40 shadow-sm transition hover:text-[var(--primary)] dark:text-white/40"
								title="分享 / 导出这条会话（可能含个人信息）"
								aria-label="分享或导出会话"
								aria-expanded={sharing?.id === c.id}
								disabled={busy}
								onclick={() => askShare(c.id)}
							>
								<Icon icon="material-symbols:download-rounded" class="text-[length:var(--chat-fs-icon-sm,0.9rem)]" />
							</button>
							<button
								class="flex h-6 w-6 items-center justify-center rounded-full bg-[var(--card-bg)] text-black/40 shadow-sm transition hover:text-[var(--primary)] dark:text-white/40"
								title="重命名"
								aria-label="重命名会话"
								disabled={!mutableView(c.id)}
								onclick={() => beginRename(c.id, c.title)}
							>
								<Icon icon="material-symbols:edit-outline-rounded" class="text-[length:var(--chat-fs-icon-sm,0.9rem)]" />
							</button>
							<button
								class="flex h-6 w-6 items-center justify-center rounded-full bg-[var(--card-bg)] text-black/40 shadow-sm transition hover:text-amber-500 dark:text-white/40"
								title={busy && working?.action === "clear"
									? "正在清空…"
									: confirming?.id === c.id && confirming.action === "clear"
										? "再点一次确认清空"
										: "清空消息（保留会话）"}
								aria-label={busy && working?.action === "clear" ? "正在清空" : "清空会话消息"}
								disabled={!mutableView(c.id)}
								onclick={() => askConfirm(c.id, "clear")}
							>
								{#if busy && working?.action === "clear"}
									<span class="chat-history-spin h-3 w-3 rounded-full border-2 border-amber-500/25 border-t-amber-500"></span>
								{:else}
									<Icon icon="material-symbols:delete-sweep-outline-rounded" class="text-[length:var(--chat-fs-icon-sm,0.9rem)]" />
								{/if}
							</button>
							<button
								class="flex h-6 w-6 items-center justify-center rounded-full bg-[var(--card-bg)] text-black/40 shadow-sm transition hover:text-red-500 dark:text-white/40"
								title={busy && working?.action === "delete"
									? "正在删除…"
									: isRunning(c.id)
										? "这条正在回答，先点「停止」再删除"
										: confirming?.id === c.id && confirming.action === "delete"
											? "再点一次确认删除"
											: "删除"}
								aria-label={busy && working?.action === "delete" ? "正在删除" : "删除会话"}
								disabled={!mutableView(c.id)}
								onclick={() => askConfirm(c.id, "delete")}
							>
								{#if busy && working?.action === "delete"}
									<span class="chat-history-spin h-3 w-3 rounded-full border-2 border-red-500/25 border-t-red-500"></span>
								{:else}
									<Icon icon="material-symbols:delete-outline-rounded" class="text-[length:var(--chat-fs-icon-sm,0.9rem)]" />
								{/if}
							</button>
						</div>
					{/if}

					{#if sharing?.id === c.id}
						<!-- 按会话的分享 / 导出。先露隐私提示再给按钮：会话里可能有人名、
						     住址、内部链接，导出去就是一份可以随便转发的文件 -->
						<div class="chat-share-panel mx-1 mb-1 mt-1 rounded-xl px-2.5 py-2">
							<p class="text-[length:var(--chat-fs-caption,0.68rem)] leading-snug text-black/55 dark:text-white/60">
								会话可能含个人信息，导出的文件由你自己保管。会话只在这台设备的浏览器里，
								<span class="text-black/45 dark:text-white/45">没有可分享的链接</span>。
							</p>
							<div class="mt-1.5 flex items-center gap-1.5 text-[length:var(--chat-fs-caption,0.68rem)]">
								<button
									class="flex flex-1 items-center justify-center gap-1 rounded-full bg-[var(--primary)] px-2 py-1 font-medium text-white transition hover:opacity-90 dark:text-black/70"
									title="下载成 .md 文件（图片不导出；可能含个人信息）"
									onclick={() => runShare(c.id, "markdown")}
								>
									<Icon icon="material-symbols:file-save-outline-rounded" class="text-[length:var(--chat-fs-icon-sm,0.85rem)]" />
									导出 Markdown
								</button>
								<button
									class="flex flex-1 items-center justify-center gap-1 rounded-full bg-black/[0.08] px-2 py-1 font-medium text-black/70 transition hover:bg-black/[0.14] dark:bg-white/[0.12] dark:text-white/75 dark:hover:bg-white/[0.18]"
									title="用会话标题生成一张分享卡片图（卡片上只有标题、工具与日期）"
									onclick={() => runShare(c.id, "card")}
								>
									<Icon icon="material-symbols:image-outline-rounded" class="text-[length:var(--chat-fs-icon-sm,0.85rem)]" />
									生成分享图
								</button>
							</div>
						</div>
					{/if}

					{#if confirming?.id === c.id}
						<div
							class="mx-1 mb-1 mt-1 flex items-center gap-2 rounded-xl px-2.5 py-2 text-[length:var(--chat-fs-caption,0.68rem)] {confirming.action === 'delete'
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
				{/if}
			</svelte:element>
		{/each}
	</div>

	<div class="border-t border-black/5 px-3 py-2.5 dark:border-white/10">
		<p class="text-[length:var(--chat-fs-caption,0.66rem)] leading-relaxed text-black/35 dark:text-white/35">
			会话只保存在这台设备的浏览器里；别的会话在跑也能随时切过去。
		</p>
	</div>
{/snippet}

{#if inline}
	{#if open}
		<aside
			class="chat-rail hidden h-full shrink-0 flex-col border-r border-black/[0.05] xl:flex dark:border-white/[0.06]"
			class:is-resizing={resizing}
			style="width: {railWidth}rem"
			aria-label="历史会话"
		>
			{@render body()}
			<!-- 拖拽条：平时完全看不见，指上去 / 拖动 / 键盘聚焦才浮出一条主线 -->
			<div
				class="chat-rail-handle"
				class:is-active={resizing}
				role="separator"
				aria-orientation="vertical"
				aria-label="调整会话列表宽度"
				aria-valuenow={railWidth}
				aria-valuemin={RAIL_MIN_REM}
				aria-valuemax={RAIL_MAX_REM}
				aria-valuetext="{railWidth.toFixed(1)}rem"
				tabindex="0"
				title="拖动调宽 · 双击恢复默认"
				onpointerdown={onResizeStart}
				onpointermove={onResizeMove}
				onpointerup={onResizeEnd}
				onpointercancel={onResizeEnd}
				onlostpointercapture={onResizeEnd}
				onkeydown={onHandleKeydown}
				ondblclick={resetRailWidth}
			></div>
		</aside>
	{/if}
{:else if open}
	<div class="chat-history-mask" role="presentation" onclick={close}></div>
	<aside class="chat-history" aria-label="历史会话">
		{@render body()}
	</aside>
{/if}

<style>
	/* ── 会话条目上的三个动作 ─────────────────────────────────────
	   触摸屏没有 hover：原来那套 opacity-0 + group-hover 在手机上等于三个
	   「看不见但能点到」的误触区。这里反过来写 —— 默认常显，只在真能 hover 的
	   设备上收起、悬浮/聚焦时再露出来。触屏下同时给标题让出按钮的宽度，
	   不然长了按钮会盖住标题尾巴。 */
	.chat-history-actions {
		opacity: 1;
	}

	/* 给四个动作按钮让位：桌面 24px + 2px 间隙 + right-1 4px = 110px；
	   触屏下按钮 (ChatPanel 的 pointer: coarse 规则) 撑到 36px，这里按 152px 留出宽度，
	   标题末尾才不会被按钮盖住。写 px 不写 rem，不受 12px 根字号影响。 */
	.chat-history-title {
		padding-right: 152px;
	}

	@media (hover: hover) and (pointer: fine) {
		.chat-history-actions {
			opacity: 0;
		}

		.group:hover .chat-history-actions,
		.group:focus-within .chat-history-actions {
			opacity: 1;
		}

		.chat-history-title {
			padding-right: 0;
		}
	}

	/* 请求期间这一行整条动作条压灰 + 关掉 hover 变色：
	   按钮各自还有 disabled，这里只是让「在忙」这件事一眼看得出来。
	   hover 抬色是写在按钮上的 tailwind 类，靠优先级压不住，用 filter 整体压。 */
	.chat-history-actions.is-working {
		opacity: 0.55;
		filter: grayscale(1);
		pointer-events: none;
	}

	/* 重命名时是行内输入框，没有按钮要让位 */
	.group:has(.chat-history-rename) .chat-history-title {
		padding-right: 0;
	}

	/* iOS 对 font-size < 16px 的输入框会在聚焦时整页放大且不缩回。
	   重命名框只在会话抽屉里出现，判据和面板输入框保持一致（pointer: coarse）。
	   必须写 px：<html> 在移动端是 text-[12px]，1rem 只有 12px。

	   同一段里把触屏上的行内动作按钮与抽屉按钮撑到 36–40px：
	   h-6 w-6 在 12px 根字号下只有 18px，按不准。 */
	@media (pointer: coarse) {
		.chat-history-rename {
			font-size: 16px;
		}

		.chat-history-actions button {
			width: 36px;
			height: 36px;
		}

		.chat-history-actions button :global(svg) {
			width: 18px;
			height: 18px;
		}

		.chat-history-head-close {
			width: 38px;
			height: 38px;
		}
	}

	.chat-history-list {
		overscroll-behavior: contain;
	}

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
		/* 写 px 不写 rem：<html> 在移动端是 text-[12px]，17rem 只剩 204px，
		   比 iPad 竖屏的抽屉该有的宽度窄一大截。272px 就是 17rem 在 16px 根字号下的原尺寸。 */
		width: 272px;
		max-width: 86%;
		overflow: hidden;
		background: var(--page-bg);
		box-shadow: 12px 0 40px -24px rgba(0, 0, 0, 0.45);
		animation: chat-history-in 0.2s cubic-bezier(0.22, 1, 0.36, 1);
	}

	/* 小屏（≤ 480px，覆盖 375 / 320）直接铺满：留 14% 的遮罩在这点宽度上只剩
	   40~53px，既点不准关闭，也让会话标题没地方放。
	   注意 width 也要跟着改 —— 17rem 在移动端只有 204px（<html> 是 text-[12px]），
	   只放 max-width 是放不宽的。 */
	@media (max-width: 30rem) {
		.chat-history {
			width: 100%;
			max-width: 100%;
		}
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
		position: relative;
		background: var(--page-bg);
		/* 双击 / 方向键之后宽度是跳的，给一点点缓动让眼睛跟得上；
		   拖动中要关掉（见 .is-resizing），否则分隔线永远追不上指针。 */
		transition: width 0.18s cubic-bezier(0.22, 1, 0.36, 1);
	}

	.chat-rail.is-resizing {
		transition: none;
	}

	.chat-rail-handle {
		position: absolute;
		inset-block: 0;
		right: -4px;
		z-index: 2;
		width: 9px;
		cursor: col-resize;
		/* 触屏 / 手写笔：别把拖动当成滚动或长按菜单 */
		touch-action: none;
		-webkit-tap-highlight-color: transparent;
	}

	/* 提示线本身：默认透明，只在需要的时候浮出来 */
	.chat-rail-handle::after {
		content: "";
		position: absolute;
		inset-block: 0;
		left: 50%;
		width: 1px;
		transform: translateX(-50%);
		background: var(--primary);
		opacity: 0;
		transition:
			opacity 0.16s ease,
			width 0.16s ease;
	}

	.chat-rail-handle:hover,
	.chat-rail-handle.is-active {
		background: color-mix(in oklch, var(--primary) 9%, transparent);
	}

	.chat-rail-handle:hover::after,
	.chat-rail-handle:focus-visible::after,
	.chat-rail-handle.is-active::after {
		width: 2px;
		opacity: 0.5;
	}

	.chat-rail-handle:focus-visible {
		outline: 2px solid color-mix(in oklch, var(--primary) 55%, transparent);
		outline-offset: -2px;
	}

	/* 分享面板的底色：`bg-[var(--primary)]/[0.07]` 在 Tailwind 里对这种 CSS 变量
	   算不出透明度，落成透明 —— 用 color-mix 显式调一档主题色。 */
	.chat-share-panel {
		background: color-mix(in oklch, var(--primary) 8%, transparent);
		box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--primary) 18%, transparent);
	}

	.chat-history-spin {
		animation: chat-history-spin 1.1s linear infinite;
	}

	@keyframes chat-history-spin {
		to {
			transform: rotate(360deg);
		}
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

		/* 关掉转圈就退成一个静态的实心点，运行态仍然看得出来 */
		.chat-history-spin {
			animation: none;
			border-color: var(--primary);
		}

		/* 调宽也不做缓动，松手即到 */
		.chat-rail {
			transition: none;
		}

		.chat-rail-handle::after {
			transition: none;
		}
	}
</style>
