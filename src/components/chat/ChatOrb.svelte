<script lang="ts">
/**
 * 助手标记：一枚四角星光。
 *
 * 三档尺寸共用同一个造型 —— `lg`（空态主视觉）、`md`（消息头像）、`sm`（侧栏标题）。
 * 之前是「渐变小球」，缩到 1rem 上下就只剩一团糊色、也没有辨识度；
 * 换成纯星光之后，任何尺寸都清楚，而且和常见的 AI 标识对得上。
 *
 * 动效全部只用 transform / opacity（合成器上跑，不触发重排），三档都有：
 *   - 星芒呼吸：周期性地亮一下、放大一点点，是「它活着」的基础节奏；
 *   - 扫光：一道白光斜着掠过星面，每次呼吸高点同步到达，最像「AI 在闪」的一下；
 *   - 星屑：只有 `lg` 的三颗小亮点点缀在星芒外侧，错峰眨眼（小尺寸下会变成噪点，不给）。
 * `busy` 时所有节奏提频、幅度加大，当作「这一轮正在生成」的指示。
 *
 * 填充色取自 `--primary`，跟随站点主题色；渐变 / 裁切 id 用 `$props.id()` 保证多实例不串色。
 */
interface Props {
	size?: "lg" | "md" | "sm";
	/** 正在生成回答：星光闪烁变快、辉光更亮，当作「在干活」的指示 */
	busy?: boolean;
	class?: string;
}
let { size = "md", busy = false, class: className = "" }: Props = $props();
const uid = $props.id();

/** 四角星：四个尖落在上下左右的中点。星面、扫光裁切、辉光都基于它 */
const STAR =
	"M50 0C55.6 31.4 68.6 44.4 100 50 68.6 55.6 55.6 68.6 50 100 44.4 68.6 31.4 55.6 0 50 31.4 44.4 44.4 31.4 50 0Z";
</script>

<span class="chat-mark chat-mark-{size} {className}" class:is-busy={busy} aria-hidden="true">
	<svg class="chat-mark-svg" viewBox="0 0 100 100" fill="none">
		<defs>
			<linearGradient id="{uid}-star" x1="22%" y1="2%" x2="78%" y2="98%">
				<stop offset="0%" style="stop-color: color-mix(in oklch, var(--primary) 52%, white)" />
				<stop offset="48%" style="stop-color: var(--primary)" />
				<stop offset="100%" style="stop-color: color-mix(in oklch, var(--primary) 78%, oklch(0.45 0.16 var(--hue)))" />
			</linearGradient>
			<linearGradient id="{uid}-glint" x1="0%" y1="0%" x2="100%" y2="0%">
				<stop offset="0%" stop-color="#fff" stop-opacity="0" />
				<stop offset="50%" stop-color="#fff" stop-opacity="0.7" />
				<stop offset="100%" stop-color="#fff" stop-opacity="0" />
			</linearGradient>
			<!-- 扫光必须被星面裁掉，否则就是一条横穿过去的白带 -->
			<clipPath id="{uid}-clip">
				<path d={STAR} />
			</clipPath>
		</defs>

		<path d={STAR} fill="url(#{uid}-star)" />

		<g clip-path="url(#{uid}-clip)">
			<g class="chat-mark-glint">
				<g transform="rotate(-24 50 50)">
					<rect x="33" y="-40" width="34" height="180" fill="url(#{uid}-glint)" />
				</g>
			</g>
		</g>

		{#if size === "lg"}
			<circle class="chat-mark-spark" cx="86" cy="18" r="3.2" />
			<circle class="chat-mark-spark" cx="13" cy="78" r="2.4" />
			<circle class="chat-mark-spark" cx="72" cy="90" r="1.8" />
		{/if}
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
		transform-origin: center;
		/* 三档共用一个循环：扫光、辉光、星芒的高点都落在同一拍，
		   看起来是「闪了一下」，而不是几个各走各的动画 */
		animation: mark-twinkle 5.6s ease-in-out infinite;
	}

	/* 历史消息里每条回答都挂着一个小头像，它们的呼吸得压得很轻，
	   否则滚动时一排图标跟着一起跳 */
	.chat-mark-sm .chat-mark-svg,
	.chat-mark-md .chat-mark-svg {
		animation: mark-breathe 5.6s ease-in-out infinite;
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
		/* 浮动单独放外层：svg 上的 transform 已经被呼吸占满 */
		animation: mark-float 7s ease-in-out infinite;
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
		animation: mark-glow 5.6s ease-in-out infinite;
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

	/* 生成中的小头像也垫一层薄辉光：整屏只有它一个在动，够醒目但不刺眼 */
	.chat-mark-md.is-busy::before,
	.chat-mark-sm.is-busy::before {
		content: "";
		position: absolute;
		inset: -55%;
		border-radius: 999px;
		background: radial-gradient(
			closest-side,
			color-mix(in oklch, var(--primary) 42%, transparent),
			transparent 74%
		);
		animation: mark-glow 1.6s ease-in-out infinite;
	}

	/* ── 星芒呼吸 ─────────────────────────────────────────────── */
	@keyframes mark-twinkle {
		0%,
		100% {
			opacity: 0.88;
			transform: scale(1) rotate(0deg);
		}
		30% {
			opacity: 0.97;
			transform: scale(1.02) rotate(1.5deg);
		}
		/* 高点和扫光同时到达：这一下最亮、稍微一胀，就是「闪了一下」 */
		46% {
			opacity: 1;
			transform: scale(1.08) rotate(3.5deg);
		}
		62% {
			opacity: 0.94;
			transform: scale(1.01) rotate(1deg);
		}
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

	/* 小尺寸用轻呼吸：只改一点点透明度和缩放，远看是「在发光」而不是「在跳」 */
	@keyframes mark-breathe {
		0%,
		100% {
			opacity: 0.86;
			transform: scale(0.97);
		}
		46% {
			opacity: 1;
			transform: scale(1.03);
		}
	}

	/* 辉光和扫光同周期，辉光在高点微微撑开 */
	@keyframes mark-glow {
		0%,
		100% {
			opacity: 0.6;
			transform: scale(0.97);
		}
		46% {
			opacity: 0.95;
			transform: scale(1.06);
		}
	}

	/* ── 扫光 ─────────────────────────────────────────────────── */
	.chat-mark-glint {
		opacity: 0;
		animation: mark-glint 5.6s ease-in-out infinite;
	}

	@keyframes mark-glint {
		0%,
		34% {
			opacity: 0;
			transform: translateX(-70px);
		}
		40% {
			opacity: 0.95;
		}
		52% {
			opacity: 0.95;
		}
		64% {
			opacity: 0;
			transform: translateX(70px);
		}
		100% {
			opacity: 0;
			transform: translateX(70px);
		}
	}

	/* ── 星屑（仅主视觉） ───────────────────────────────────────── */
	.chat-mark-spark {
		fill: color-mix(in oklch, var(--primary) 34%, white);
		opacity: 0;
		transform-box: fill-box;
		transform-origin: center;
		animation: mark-spark 5.6s ease-in-out infinite;
	}

	.chat-mark-spark:nth-of-type(2) {
		animation-delay: 1.1s;
	}

	.chat-mark-spark:nth-of-type(3) {
		animation-delay: 2.3s;
	}

	@keyframes mark-spark {
		0%,
		52%,
		100% {
			opacity: 0;
			transform: scale(0.15);
		}
		62% {
			opacity: 1;
			transform: scale(1.15);
		}
		78% {
			opacity: 0;
			transform: scale(0.75);
		}
	}

	/* ── 生成中：整体提频、加大幅度 ─────────────────────────────── */
	.chat-mark.is-busy .chat-mark-svg {
		animation: mark-busy 1.6s ease-in-out infinite;
	}

	.chat-mark.is-busy .chat-mark-glint {
		animation: mark-glint-busy 1.6s linear infinite;
	}

	.chat-mark.is-busy .chat-mark-spark {
		animation-duration: 1.6s;
	}

	.chat-mark.is-busy .chat-mark-spark:nth-of-type(2) {
		animation-delay: 0.35s;
	}

	.chat-mark.is-busy .chat-mark-spark:nth-of-type(3) {
		animation-delay: 0.7s;
	}

	.chat-mark-lg.is-busy::before {
		animation-duration: 1.6s;
	}

	@keyframes mark-busy {
		0%,
		100% {
			opacity: 0.92;
			transform: scale(1) rotate(0deg);
		}
		40% {
			opacity: 1;
			transform: scale(1.12) rotate(7deg);
		}
		70% {
			opacity: 0.96;
			transform: scale(0.98) rotate(-4deg);
		}
	}

	@keyframes mark-glint-busy {
		0% {
			opacity: 0;
			transform: translateX(-70px);
		}
		35% {
			opacity: 0.9;
		}
		60% {
			opacity: 0;
			transform: translateX(70px);
		}
		100% {
			opacity: 0;
			transform: translateX(70px);
		}
	}

	@media (max-width: 640px) {
		.chat-mark-lg {
			width: 2.9rem;
			height: 2.9rem;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.chat-mark,
		.chat-mark::before,
		.chat-mark-svg,
		.chat-mark-glint,
		.chat-mark-spark {
			animation: none;
		}
		/* 关掉动效后星屑固定在原位，留一点光斑，不至于完全没细节 */
		.chat-mark-glint {
			opacity: 0;
		}
		.chat-mark-spark {
			opacity: 0.5;
		}
	}
</style>
