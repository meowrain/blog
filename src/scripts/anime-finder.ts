/**
 * 追番页「找资源」搜索框的挂载器。
 *
 * 为什么不直接用 Astro 的 `<AnimeFinder client:load />`：追番页在 swup 容器
 * （`main`）里，客户端跳转时整块 DOM 被换掉，而 Astro 的岛只在整页加载时水合一次
 * —— 换进来 / 换出去再回来，搜索框就是死的。这个仓库里同类交互（相册、监控、
 * 统计）都走「Layout 按 marker 挂载」这条路（见 src/layouts/Layout.astro 的 pages 数组），
 * 这里照同一套来：每次 page:view 找到挂载点、mount 一个，离开时 unmount。
 *
 * 组件从 @components/anime/AnimeFinder.svelte 动态 import，所以这一页没访问时
 * 不会把搜索逻辑打进首屏包。
 */
import { mount, unmount } from "svelte";

/** 挂载点 id，必须与 bangumi.astro 里那块容器的 id 一致 */
const MARKER = "anime-finder-root";

let instance: Record<string, unknown> | null = null;
let mountedOn: HTMLElement | null = null;

/** 换页时先拆掉旧的：swup 换掉 DOM 后旧组件还挂着事件监听，不拆会漏 */
export function cleanupAnimeFinder(): void {
	if (instance) {
		unmount(instance);
		instance = null;
	}
	mountedOn = null;
}

/** 由 Layout 在每次 page:view 时调用；页面上没有挂载点就直接返回 */
export function mountAnimeFinder(): void {
	const slot = document.getElementById(MARKER);
	if (!slot) {
		// 已经离开了追番页：把上一页的实例拆掉
		cleanupAnimeFinder();
		return;
	}
	// 同一个挂载点重复 mount 会叠出两个搜索框（swup 有时会补发 page:view）
	if (mountedOn === slot) return;
	cleanupAnimeFinder();
	mountedOn = slot;

	void import("@components/anime/AnimeFinder.svelte").then((module) => {
		// import 是异步的，期间可能又换页了：挂载点没了、或者已经换成另一个页面
		// （cleanup 把 mountedOn 置空了）就别挂，否则会挂到一个已经离开的 DOM 上。
		if (!slot.isConnected || mountedOn !== slot) return;
		instance = mount(module.default, { target: slot }) as Record<
			string,
			unknown
		>;
	});
}
