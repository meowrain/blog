/**
 * 实况照片（Live Photo）客户端交互。
 *
 * 服务端由 rehype-live-photo 输出：
 *   <span class="live-photo" data-live-photo data-live-state="idle">
 *     <img class="live-photo-still" ...>
 *     <video class="live-photo-video" src="...mov" muted loop playsinline preload="metadata"></video>
 *     <span class="live-photo-badge">LIVE</span>
 *   </span>
 *
 * 行为：
 * - 桌面端（有 hover）：鼠标进入播放、离开暂停并回到静态帧；键盘聚焦按 Enter/Space 播放。
 * - 移动端 / 触屏（hover: none）：点按切换播放/暂停；同一时间只播一张，避免多张同时耗电。
 * - 无 JS 时：只有静态图，完整降级。
 * - 尊重 prefers-reduced-motion：不自动悬停播放，仍允许用户点击播放。
 *
 * 幂等：可反复调用（Swup 换页后重新扫描），已挂载节点不会重复绑定事件。
 */

const HOVER_QUERY = "(hover: hover) and (pointer: fine)";
const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

type LiveElement = HTMLElement & { __liveBound?: boolean };

/** 当前正在播放的实况 VIDEO；切到下一张时先停它 */
let activeVideo: HTMLVideoElement | null = null;
let hooksBound = false;

function canHover() {
	return typeof window.matchMedia !== "function"
		? true
		: window.matchMedia(HOVER_QUERY).matches;
}

function prefersReducedMotion() {
	return (
		typeof window.matchMedia === "function" &&
		window.matchMedia(REDUCED_MOTION_QUERY).matches
	);
}

function setState(root: HTMLElement, playing: boolean) {
	root.dataset.liveState = playing ? "playing" : "idle";
	root.classList.toggle("is-playing", playing);
	root.setAttribute("aria-pressed", playing ? "true" : "false");
}

function stopOthers(video: HTMLVideoElement) {
	if (activeVideo && activeVideo !== video) {
		activeVideo.pause();
		try {
			activeVideo.currentTime = 0;
		} catch {
			/* 元数据未就绪时可能抛错 */
		}
		const otherRoot = activeVideo.closest<HTMLElement>("[data-live-photo]");
		if (otherRoot) setState(otherRoot, false);
	}
	activeVideo = video;
}

function playVideo(root: HTMLElement, video: HTMLVideoElement) {
	if (!video.getAttribute("src")) return;
	stopOthers(video);
	setState(root, true);
	const p = video.play();
	if (p && typeof p.catch === "function") {
		p.catch(() => {
			// 自动播放被浏览器策略拒绝：回到静态帧
			setState(root, false);
		});
	}
}

function pauseVideo(root: HTMLElement, video: HTMLVideoElement) {
	video.pause();
	try {
		video.currentTime = 0;
	} catch {
		/* 忽略 */
	}
	if (activeVideo === video) activeVideo = null;
	setState(root, false);
}

function bind(root: LiveElement) {
	if (root.__liveBound) return;
	root.__liveBound = true;
	const video = root.querySelector<HTMLVideoElement>(".live-photo-video");
	if (!video) return;
	// 兜底：把属性补齐（旧数据 / 手工写的 data-live 场景）
	video.muted = true;
	video.loop = true;
	video.playsInline = true;
	if (!video.getAttribute("preload")) video.setAttribute("preload", "metadata");

	const isHoverDevice = canHover();
	const reduced = prefersReducedMotion();

	if (isHoverDevice && !reduced) {
		root.addEventListener("mouseenter", () => playVideo(root, video));
		root.addEventListener("mouseleave", () => pauseVideo(root, video));
	}

	// 点击 / 点按 / 键盘回车切换播放（键盘聚焦不自动播，避免与 click 冲突）
	root.addEventListener("click", (event) => {
		// 避免触发外层链接 / Fancybox
		event.preventDefault();
		event.stopPropagation();
		if (video.paused) playVideo(root, video);
		else pauseVideo(root, video);
	});

	root.tabIndex = root.tabIndex >= 0 ? root.tabIndex : 0;
	root.setAttribute("role", "button");
	root.setAttribute(
		"aria-label",
		`${root.querySelector("img")?.alt || "图片"}（实况照片，按回车或点击播放）`,
	);
	root.setAttribute("aria-pressed", "false");
	root.addEventListener("keydown", (event) => {
		if (event.key !== "Enter" && event.key !== " ") return;
		event.preventDefault();
		event.stopPropagation();
		if (video.paused) playVideo(root, video);
		else pauseVideo(root, video);
	});

	// 视频加载失败：隐藏 video 与角标，退回纯静态图
	video.addEventListener("error", () => {
		root.classList.add("live-photo-unavailable");
		setState(root, false);
	});
}

/** 扫描并挂载 root（默认 document）下所有尚未绑定的实况照片 */
export function mountLivePhotos(root: ParentNode = document) {
	const nodes = root.querySelectorAll<LiveElement>("[data-live-photo]");
	for (const node of nodes) bind(node);
}

function pauseAll() {
	if (activeVideo) {
		activeVideo.pause();
		activeVideo = null;
	}
}

/** Swup 换页：重新扫描；离开页面时暂停仍在播放的实况 */
export function initLivePhoto() {
	mountLivePhotos();
	if (hooksBound) return;
	hooksBound = true;
	const bindHooks = () => {
		if (!window.swup?.hooks) return;
		window.swup.hooks.on("page:view", () => {
			pauseAll();
			mountLivePhotos();
		});
		window.swup.hooks.on("visit:start", pauseAll);
	};
	if (window.swup?.hooks) {
		bindHooks();
	} else {
		document.addEventListener("swup:enable", bindHooks, { once: true });
	}
}
