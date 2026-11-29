/**
 * 会话列表与消息列的动效参数。
 *
 * 这里集中两件事：把「减少动效时等多久」收成一个入口（`motionMs`），以及给列表行
 * 写一个**组合**退场过渡（`collapseOut`）。
 *
 * 为什么组合过渡必须是一个函数：同一个元素上 `transition:` 只能有一个、`out:` 也只能
 * 有一个，`out:slide` 加 `out:fade` 叠着写后一个会把前一个覆盖掉 —— 编译不报错，
 * 但只有一个生效。所以「高度收拢 + 淡出」在同一个 `css(t)` 里出。
 */

/** 列表行退场（塌陷 + 淡出） */
export const ROW_OUT_MS = 200;
/** 相邻行补位 */
export const FLIP_MS = 180;
/** 消息列擦除（淡出 → 换内容 → 淡入） */
export const WIPE_MS = 180;

/**
 * 减少动效（`prefers-reduced-motion: reduce`）下所有时长归零。
 *
 * 调用方传 `prefersReducedMotion.current` 进来，CSS 侧另有 media query ——
 * 两处都要有：JS 这侧决定「要不要等」，CSS 那侧决定「要不要过渡」。
 */
export function motionMs(ms: number, reduced: boolean): number {
	return reduced ? 0 : ms;
}

/**
 * .chat-msg-in 那条曲线 `cubic-bezier(0.22, 1, 0.36, 1)`，写成 easing 函数。
 *
 * Svelte 的过渡只吃函数（它按 `easing(t)` 自己逐帧生成 keyframes），给不了 CSS 字符串；
 * svelte/easing 里现成那几档只能「接近」。x 方向单调，二分反解参数再取 y 就够用。
 */
function rowEase(t: number): number {
	if (t <= 0) return 0;
	if (t >= 1) return 1;
	const curve = (p: number, q: number, u: number) =>
		3 * (1 - u) * (1 - u) * u * p + 3 * (1 - u) * u * u * q + u * u * u;
	let lo = 0;
	let hi = 1;
	let u = t;
	for (let i = 0; i < 18; i++) {
		u = (lo + hi) / 2;
		if (curve(0.22, 0.36, u) < t) lo = u;
		else hi = u;
	}
	return curve(1, 1, u);
}

export type CollapseOutOptions = {
	duration: number;
	reduced: boolean;
};

export type CollapseOutConfig = {
	duration: number;
	easing: (t: number) => number;
	css: (t: number) => string;
	tick: (t: number) => void;
};

/**
 * 高度收拢 + 淡出，一次退场。
 *
 * 高度量不到（元素被 `display: none` 的祖先藏着、移动端抽屉收着）时退化成纯淡出：
 * 写一个 `height: 0px` 只会留下一个看不见却还在占位的盒子。
 *
 * 收尾在 `tick(0)` 里把内联样式还原 —— 节点随后会被 Svelte 摘掉，但还原能让
 * 复用同一份 DOM 的重新入场（同一个 key 再回来）从干净的状态开始。
 */
export function collapseOut(
	node: HTMLElement,
	{ duration, reduced }: CollapseOutOptions,
): CollapseOutConfig {
	const opacity = Number.parseFloat(getComputedStyle(node).opacity);
	const startOpacity = Number.isFinite(opacity) ? opacity : 1;
	const height = node.getBoundingClientRect().height;
	const solid = height > 0;
	const prev = {
		height: node.style.height,
		overflow: node.style.overflow,
		opacity: node.style.opacity,
	};

	return {
		duration: motionMs(duration, reduced),
		easing: rowEase,
		css: (t) => {
			const fade = `opacity: ${Math.max(0, startOpacity * t)}`;
			if (!solid) return fade;
			return `${fade}; height: ${Math.max(0, height * t)}px; overflow: hidden`;
		},
		tick: (t) => {
			if (t > 0) return;
			node.style.height = prev.height;
			node.style.overflow = prev.overflow;
			node.style.opacity = prev.opacity;
		},
	};
}
