<script lang="ts">
import Icon from "@iconify/svelte";
import {
	isExternalImage,
	isPreviewable,
	previewLabel,
	stepPreviewIndex,
} from "@utils/chat-image-preview";
import { tick } from "svelte";

/**
 * 聊天图片的全屏预览：点缩略图看完整大图，同组内可切换，Esc / 点黑边关闭。
 *
 * ## 为什么必须是 `<dialog>` + `showModal()`
 *
 * ChatPanel 活在 `#content-wrapper` 里，那一层带 `.onload-animation`
 * （`src/styles/transition.css`，`animation-fill-mode: forwards`），动画结束后永久留着
 * `transform`，于是成为 `position: fixed` 的包含块；再外层 `#swup-container` 还是
 * `overflow-hidden`。普通 `fixed inset-0` 的 div 会被裁进聊天区，盖不住会话栏和顶栏。
 * top layer 元素的包含块是初始包含块，不受祖先 transform / overflow 影响。
 *
 * ## 只管「看」
 *
 * 缩放 / 拖动 / 下载分享是相册查看器（`scripts/gallery.ts`）那套，不在本轮范围；
 * 这里也不往 window 上挂常驻 keydown（站级快捷键认 `dialog[open]` 会自动让路）。
 */

type Props = {
	/** 是否展开；父组件用一个 $state 控制 */
	open: boolean;
	/** 同一组的图（用户消息的 images / 输入区待发的 preview） */
	images: string[];
	/** 当前看第几张，0 基 */
	index: number;
	onclose: () => void;
	onindexchange: (next: number) => void;
};

let { open, images, index, onclose, onindexchange }: Props = $props();

let dialogEl = $state<HTMLDialogElement | null>(null);
let stageEl = $state<HTMLDivElement | null>(null);
let closeBtn = $state<HTMLButtonElement | null>(null);

/** 按下时落在哪儿：只在「按下和松开都在背景上」时关，防止在图上拖到黑边松手误关 */
let pressedOnBackdrop = false;

const total = $derived(images.length);
/** 下标钳制一次，父组件传坏了也不会取到 undefined */
const current = $derived(stepPreviewIndex(index, 0, total));
const src = $derived(images[current] ?? "");
const label = $derived(previewLabel(current, total));
/** 多张才有箭头和计数器：直接看 label —— 单张它返回空串，别再写一份 `total > 1` */
const multi = $derived(label !== "");
/** 到头了没：拿 stepPreviewIndex 自己问，别在模板里再抄一遍钳制条件 */
const atStart = $derived(stepPreviewIndex(current, -1, total) === current);
const atEnd = $derived(stepPreviewIndex(current, 1, total) === current);
const external = $derived(isExternalImage(src));

/** 进 showModal() 前存下的 body overflow，关闭 / 卸载时还原（iOS 上背景仍会跟着滚） */
let savedOverflow: string | null = null;

function lockScroll(): void {
	if (savedOverflow !== null) return;
	savedOverflow = document.body.style.overflow;
	document.body.style.overflow = "hidden";
}

function unlockScroll(): void {
	if (savedOverflow === null) return;
	document.body.style.overflow = savedOverflow;
	savedOverflow = null;
}

/**
 * 落点算不算「背景」：dialog 本体、中间那几层纯布局容器都算，
 * 图片 / 按钮 / 链接不算（它们的 `closest` 会命中自己）。
 * 只认 `click` 的话，在图上按下、拖到黑边松手会误关。
 */
function isBackdrop(target: EventTarget | null): boolean {
	if (!(target instanceof Element)) return false;
	if (target === dialogEl || target === stageEl) return true;
	return target.closest("img, button, a") === null;
}

function onPointerDown(e: PointerEvent): void {
	pressedOnBackdrop = isBackdrop(e.target);
}

function onClick(e: MouseEvent): void {
	const wasBackdrop = pressedOnBackdrop;
	pressedOnBackdrop = false;
	if (wasBackdrop && isBackdrop(e.target)) onclose();
}

function go(delta: number): void {
	const next = stepPreviewIndex(current, delta, total);
	if (next !== current) onindexchange(next);
}

function onKeyDown(e: KeyboardEvent): void {
	if (e.key === "ArrowLeft") {
		e.preventDefault();
		go(-1);
	} else if (e.key === "ArrowRight") {
		e.preventDefault();
		go(1);
	}
}

/** 原生 Esc：拦下来自己关，否则 dialog 先关掉、父组件的 open 还停在 true，状态就错位了 */
function onCancel(e: Event): void {
	e.preventDefault();
	onclose();
}

/** 兜底：其它途径（如浏览器强制关闭）导致的 native close 也要同步父组件 */
function onNativeClose(): void {
	unlockScroll();
	if (open) onclose();
}

$effect(() => {
	const el = dialogEl;
	if (!el) return;
	if (open) {
		if (!el.open) {
			// 锁在 showModal 之前：进 top layer 后再改 body overflow 在 iOS 上会跳一下
			lockScroll();
			el.showModal();
		}
		void tick().then(() => closeBtn?.focus());
	} else if (el.open) {
		el.close();
	}
});

// 组件卸载（切会话 / 换页）也要还原，别留一个锁死的 body
$effect(() => () => unlockScroll());
</script>

<dialog
	bind:this={dialogEl}
	aria-label="图片预览"
	class="inset-0 m-0 h-[100dvh] w-full max-h-none max-w-none overflow-hidden border-0 bg-black/90 p-0"
	onpointerdown={onPointerDown}
	onclick={onClick}
	onkeydown={onKeyDown}
	oncancel={onCancel}
	onclose={onNativeClose}
>
	<div class="flex h-full w-full flex-col items-center justify-center">
		<!--
			按钮尺寸一律写 px（44px 触屏最小热区）。Layout 的 <html> 是 text-[12px] md:text-[16px]，
			移动端 h-11 只有 33px，跟 ChatPanel 里那条 pointer: coarse 的 16px 规则同一个坑。
		-->
		<!-- 右上角：原图（只有老会话的 http 图才有）+ 关闭 -->
		<div class="pointer-events-none absolute right-2 top-2 z-10 flex items-center gap-2">
			{#if external}
				<a
					href={src}
					target="_blank"
					rel="noopener noreferrer"
					class="pointer-events-auto flex h-[44px] items-center gap-1.5 rounded-full bg-white/15 px-3.5 text-[length:var(--chat-fs-ui,0.8rem)] font-medium text-white transition hover:bg-white/25"
				>
					<Icon icon="material-symbols:open-in-new-rounded" class="text-[length:var(--chat-fs-icon,1.05rem)]" />
					原图
				</a>
			{/if}
			<button
				bind:this={closeBtn}
				type="button"
				aria-label="关闭预览"
				title="关闭预览（Esc）"
				onclick={onclose}
				class="pointer-events-auto flex h-[44px] w-[44px] items-center justify-center rounded-full bg-white/15 text-white transition hover:bg-white/25"
			>
				<Icon icon="material-symbols:close-rounded" class="text-[length:var(--chat-fs-icon-xl,1.4rem)]" />
			</button>
		</div>

		<!-- 舞台：图片居中，左右箭头贴着两侧 -->
		<div
			bind:this={stageEl}
			class="relative flex h-full w-full items-center justify-center"
		>
			{#if isPreviewable(src)}
				<img
					{src}
					alt="图片预览"
					draggable="false"
					decoding="async"
					class="max-h-[88dvh] max-w-[92vw] object-contain select-none"
				/>
			{/if}

			{#if multi}
				<button
					type="button"
					aria-label="上一张"
					title="上一张（←）"
					disabled={atStart}
					onclick={() => go(-1)}
					class="absolute left-2 flex h-[44px] w-[44px] items-center justify-center rounded-full bg-white/15 text-white transition hover:bg-white/25 disabled:opacity-25 disabled:hover:bg-white/15"
				>
					<Icon icon="material-symbols:chevron-left-rounded" class="text-[length:var(--chat-fs-icon-xl,1.6rem)]" />
				</button>
				<button
					type="button"
					aria-label="下一张"
					title="下一张（→）"
					disabled={atEnd}
					onclick={() => go(1)}
					class="absolute right-2 flex h-[44px] w-[44px] items-center justify-center rounded-full bg-white/15 text-white transition hover:bg-white/25 disabled:opacity-25 disabled:hover:bg-white/15"
				>
					<Icon icon="material-symbols:chevron-right-rounded" class="text-[length:var(--chat-fs-icon-xl,1.6rem)]" />
				</button>
			{/if}
		</div>

		{#if label}
			<p class="pointer-events-none absolute bottom-4 text-[length:var(--chat-fs-ui,0.78rem)] font-medium tabular-nums text-white/80">
				{label}
			</p>
		{/if}
	</div>
</dialog>

<style>
	/* 只在 dialog 本体上铺一层黑：::backdrop 保持透明，两层黑叠起来会糊成纯黑 */
	dialog::backdrop {
		background: transparent;
	}
	dialog[open] {
		animation: preview-in 160ms ease-out;
	}
	@keyframes preview-in {
		from {
			opacity: 0;
		}
		to {
			opacity: 1;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		dialog[open] {
			animation: none;
		}
	}
</style>
