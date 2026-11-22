<script lang="ts">
/**
 * 助手标记：一枚四角星光。
 *
 * 三档尺寸共用同一个造型 —— `lg`（空态主视觉，带柔和辉光和浮动）、`md`（消息头像）、
 * `sm`（侧栏标题）。之前是「渐变小球」，缩到 1rem 上下就只剩一团糊色、也没有辨识度；
 * 换成纯星光之后，任何尺寸都清楚，而且和常见的 AI 标识对得上。
 *
 * 填充色取自 `--primary`，跟随站点主题色；渐变 id 用 `$props.id()` 保证多实例不串色。
 */
interface Props {
	size?: "lg" | "md" | "sm";
	class?: string;
}
let { size = "md", class: className = "" }: Props = $props();
const uid = $props.id();
</script>

<span class="chat-mark chat-mark-{size} {className}" aria-hidden="true">
	<svg class="chat-mark-svg" viewBox="0 0 100 100" fill="none">
		<defs>
			<linearGradient id="{uid}-star" x1="22%" y1="2%" x2="78%" y2="98%">
				<stop offset="0%" style="stop-color: color-mix(in oklch, var(--primary) 52%, white)" />
				<stop offset="48%" style="stop-color: var(--primary)" />
				<stop offset="100%" style="stop-color: color-mix(in oklch, var(--primary) 78%, oklch(0.45 0.16 var(--hue)))" />
			</linearGradient>
		</defs>
		<path
			d="M50 0C55.6 31.4 68.6 44.4 100 50 68.6 55.6 55.6 68.6 50 100 44.4 68.6 31.4 55.6 0 50 31.4 44.4 44.4 31.4 50 0Z"
			fill="url(#{uid}-star)"
		/>
	</svg>
</span>

<style>
	.chat-mark {
		position: relative;
		display: inline-flex;
		flex-shrink: 0;
		align-items: center;
		justify-content: center;
	}

	.chat-mark-svg {
		position: relative;
		display: block;
		width: 100%;
		height: 100%;
		overflow: visible;
	}

	/* ── 尺寸 ─────────────────────────────────────────────────── */
	.chat-mark-sm {
		width: 1.05rem;
		height: 1.05rem;
	}

	.chat-mark-md {
		width: 1.25rem;
		height: 1.25rem;
	}

	/* 头像和标题上的星光稍微加一点重影，避免细尖处在线条上发虚 */
	.chat-mark-sm .chat-mark-svg,
	.chat-mark-md .chat-mark-svg {
		filter: drop-shadow(0 1px 1px rgba(0, 0, 0, 0.18));
	}

	.chat-mark-lg {
		width: 3.5rem;
		height: 3.5rem;
		animation: mark-float 6.5s ease-in-out infinite;
	}

	/* 主视觉后面垫一层同色辉光，星光才不会像是贴上去的。
	   亮色主题下同样的透明度会变成一块脏粉雾，所以单独压淡。 */
	.chat-mark-lg::before {
		content: "";
		position: absolute;
		inset: -70%;
		border-radius: 999px;
		background: radial-gradient(
			closest-side,
			color-mix(in oklch, var(--primary) 30%, transparent),
			color-mix(in oklch, var(--primary) 9%, transparent) 54%,
			transparent 76%
		);
		filter: blur(8px);
		opacity: 0.6;
		animation: mark-glow 6.5s ease-in-out infinite;
	}

	:global(:root.dark) .chat-mark-lg::before {
		background: radial-gradient(
			closest-side,
			color-mix(in oklch, var(--primary) 52%, transparent),
			color-mix(in oklch, var(--primary) 18%, transparent) 52%,
			transparent 76%
		);
		opacity: 0.75;
	}

	.chat-mark-lg .chat-mark-svg {
		animation: mark-twinkle 4.5s ease-in-out infinite;
	}

	@keyframes mark-float {
		0%,
		100% {
			transform: translateY(0);
		}
		50% {
			transform: translateY(-4px);
		}
	}

	@keyframes mark-glow {
		0%,
		100% {
			opacity: 0.65;
			transform: scale(0.96);
		}
		50% {
			opacity: 0.9;
			transform: scale(1.04);
		}
	}

	@keyframes mark-twinkle {
		0%,
		100% {
			opacity: 0.92;
			transform: rotate(0deg) scale(1);
		}
		50% {
			opacity: 1;
			transform: rotate(4deg) scale(1.04);
		}
	}

	@media (max-width: 640px) {
		.chat-mark-lg {
			width: 2.9rem;
			height: 2.9rem;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.chat-mark-lg,
		.chat-mark-lg::before,
		.chat-mark-lg .chat-mark-svg {
			animation: none;
		}
	}
</style>
