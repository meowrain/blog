<script lang="ts">
import ChatPanel from "@components/chat/ChatPanel.svelte";
import Icon from "@iconify/svelte";
import { tick } from "svelte";
import { chatConfig, ogImageBase } from "@/config";

/**
 * 全站右下角的悬浮助手 —— **只是 /chat/ 那个 ChatPanel 的外壳**。
 *
 * 为什么这样拆：以前这里是一份独立的精简实现（/find + 自己的 SSE 解析 + 自己的消息结构），
 * 结果 /chat/ 每加一个功能（图片、语音、会话列表、导出、朗读、追问、KaTeX……）这里都要
 * 再抄一遍，两份代码注定越走越远。现在两边共用同一个组件、同一个后端（/assistant）、
 * 同一份会话索引，**新增能力只写一遍就同时出现在两处**。
 *
 * 外壳只负责三件事：
 * 1. 右下角那个入口按钮（开 / 合）；
 * 2. 打开时的浮层尺寸与位置（桌面贴右下，手机占大半屏）；
 * 3. 把面板打开时让开「回到顶部」按钮。
 *
 * 文章页的「讲解 / 出题 / 批改」在 ChatPanel 内部：它会从页面 DOM 抽正文一起递上去，
 * 后端用 read_article 工具读它（见 utils/article-context.ts）。
 */
let open = $state(false);
let mounted = $state(false);
let panelEl = $state<HTMLDivElement | null>(null);

/**
 * 打开后把焦点交给 ChatPanel 的输入框：外壳只派发事件，不直接摸组件内部 DOM。
 * 首次打开是「挂载 + 派发」，ChatPanel 的 mount effect 之后才有输入框，
 * 所以挂载路径那边也有一份 focus（见 ChatPanel 里 embedded 的 focus effect）。
 */
function toggle() {
	open = !open;
	// 第一次点开才挂载 ChatPanel：它一挂载就会去 /history 恢复会话，
	// 不在每次进站时白发一个请求，也把整份聊天依赖的加载推迟到真正打开时。
	if (open) {
		mounted = true;
		void tick().then(() => {
			window.dispatchEvent(new CustomEvent("chat-panel-open"));
		});
	}
}

function close() {
	open = false;
}

// 面板打开时把右下角的回到顶部按钮让开：两个固定元素别叠在一起
$effect(() => {
	document.body.classList.toggle("find-panel-open", open);
	return () => document.body.classList.remove("find-panel-open");
});

// 浮层里点 Esc 收起。只在面板是「弹出态」时生效 —— 会话抽屉自己会先处理 Esc
// （它调用 stopPropagation），所以两个不会抢。
$effect(() => {
	if (!open) return;
	function onKeydown(e: KeyboardEvent) {
		if (e.key === "Escape" && !e.defaultPrevented) close();
	}
	window.addEventListener("keydown", onKeydown);
	return () => window.removeEventListener("keydown", onKeydown);
});

/**
 * 全局快捷键（mod+j，注册在 src/scripts/shortcuts.ts）：外部通过 `toggle-assistant`
 * 事件唤起 / 收起悬浮助手。派发方用 `document.dispatchEvent`，这里在 window 上听。
 */
$effect(() => {
	function onToggle() {
		toggle();
	}
	window.addEventListener("toggle-assistant", onToggle);
	return () => window.removeEventListener("toggle-assistant", onToggle);
});
</script>

<!-- 入口按钮（手机 bottom sheet 打开时隐藏，不压在面板上；桌面仍可点击收起） -->
<div class="find-fab-wrap fixed right-4 bottom-4 z-40 lg:right-8 lg:bottom-8" class:is-open={open}>
	<button
		class="find-fab group flex h-14 w-14 items-center justify-center rounded-full text-white shadow-lg transition hover:scale-105 active:scale-95"
		aria-label={open ? "收起 AI 助手" : "打开 AI 助手"}
		title="AI 助手"
		onclick={toggle}
	>
		<Icon
			icon={open ? "material-symbols:close-rounded" : "material-symbols:smart-toy-outline-rounded"}
			class="text-[1.75rem]"
		/>
	</button>
</div>

{#if mounted}
	<!--
		浮层：桌面贴右下（25rem 宽 / 34rem 高）；手机贴底做成 bottom sheet
		（左右贴边、圆角上缘、高度 min(88dvh, 640px)），键盘弹起时跟着
		--chat-visible-h 缩，输入框不会被压在键盘下面。
		用 hidden 而不是 {#if open} 切掉 ChatPanel：收起再打开时消息、正在跑的流、
		输入框草稿都还在，和「换页不丢对话」是同一个诉求。
	-->
	<div
		bind:this={panelEl}
		class="find-panel fixed z-40 flex flex-col overflow-hidden shadow-2xl transition-[opacity,transform] duration-200
		inset-x-0 bottom-0 h-[min(88dvh,640px)] max-h-[var(--chat-visible-h,88dvh)] rounded-t-[1.4rem]
		md:inset-x-auto md:right-8 md:bottom-24 md:h-[34rem] md:w-[25rem] md:max-h-none md:rounded-[var(--radius-large)]
		{open ? 'find-panel-in' : 'find-panel-out pointer-events-none'}"
		aria-hidden={!open}
	>
		<div class="min-h-0 flex-1">
			<ChatPanel
				embedded
				usage={chatConfig.usage}
				ogImageBase={ogImageBase}
				onclose={close}
			/>
		</div>
	</div>
{/if}

<style>
	.find-fab {
		background-color: var(--primary);
	}

	/* 手机 bottom sheet 打开时把入口按钮藏起来，避免压在面板 / 输入区上 */
	@media (max-width: 767px) {
		.find-fab-wrap.is-open {
			opacity: 0;
			pointer-events: none;
		}
	}

	.find-panel {
		background-color: var(--float-panel-bg);
	}

	/* 出场：手机从底部滑上来（bottom sheet），桌面从右下角轻轻推上来；
	   减少动效时直接显示（transition 在样式表里统一降级） */
	.find-panel-in {
		opacity: 1;
		transform: translateY(0) scale(1);
	}

	.find-panel-out {
		opacity: 0;
		transform: translateY(24px) scale(0.98);
	}

	/* 手机端 bottom sheet 是从屏幕底边升起，不要缩放（缩放会让圆角上缘看着在抖） */
	@media (max-width: 767px) {
		.find-panel-out {
			transform: translateY(100%);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.find-panel {
			transition: none !important;
		}
	}

	/* 面板打开时让开右下角的回到顶部按钮（它在 MainGridLayout 里，只能用全局选择器） */
	:global(body.find-panel-open .back-to-top-wrapper) {
		opacity: 0;
		pointer-events: none;
		transition: opacity 0.2s;
	}
</style>