import { visit } from "unist-util-visit";

/**
 * 实况照片（Live Photo）Markdown 渲染：
 * 把带「实况标记」的 <img> 包成 <span class="live-photo" data-live-photo>：
 *   - 静态帧 <img class="live-photo-still">（无 JS 时正常显示）
 *   - 伴生短视频 <video class="live-photo-video" muted loop playsinline preload="metadata">
 *   - 角标 LIVE
 * 播放交互由客户端脚本 src/scripts/live-photo.ts 挂载（悬停/点击播放）。
 *
 * 标记写法（按优先级）：
 *   1. 原始 HTML：<img src="..." data-live data-live-video="...">（可省略 data-live-video，按约定推导）
 *   2. Markdown 图片 title 为 `live`：![alt](/api/i/2026/12/28/abc.jpg "live")
 *      —— 与图床约定一致：静态帧 abc.jpg 的伴生视频是同目录同名的 abc.mov
 *   3. Markdown 图片 title 为 `live:<视频地址>`：显式指定伴生视频地址
 *
 * 约定推导：去掉静态图 URL 的 query/hash，把扩展名换为 .mov；非图片扩展名不处理。
 */

/** 可从约定推导出 .mov 伴生视频的静帧扩展名 */
const STILL_EXTENSIONS = new Set([
	".jpg",
	".jpeg",
	".png",
	".webp",
	".gif",
	".avif",
	".heic",
	".heif",
]);

/**
 * 从图片地址推导同目录同名 .mov 地址；推不出返回 null。
 * 保留协议与目录，去掉 query/hash。
 */
export function deriveLiveVideoUrl(src) {
	if (typeof src !== "string" || !src.trim()) return null;
	// 去掉 #hash 与 ?query（视频地址不带静态图的查询参数）
	const clean = src.split("#")[0].split("?")[0];
	const match = clean.match(/^(.*)(\.[A-Za-z0-9]+)$/);
	if (!match) return null;
	const [, base, ext] = match;
	if (!STILL_EXTENSIONS.has(ext.toLowerCase())) return null;
	return `${base}.mov`;
}

/** 判断 title 是否实况标记：`live` / `live:<url>`（忽略大小写与首尾空白） */
export function parseLiveTitle(title) {
	if (typeof title !== "string") return null;
	const text = title.trim();
	if (/^live$/i.test(text)) return { video: null };
	const match = text.match(/^live\s*:\s*(.+)$/i);
	if (match) return { video: match[1].trim() || null };
	return null;
}

/** 是否为带实况标记的图片节点，返回 { video } 或 null */
export function matchLiveImage(node) {
	if (node?.type !== "element" || node.tagName !== "img") return null;
	const props = node.properties ?? {};
	const src = props.src;
	// 已处理过（避免重复包裹）
	if (
		typeof props.className === "string" &&
		props.className.includes("live-photo-still")
	) {
		return null;
	}
	const titleMark = parseLiveTitle(props.title);
	if (titleMark) {
		if (titleMark.video) return { video: titleMark.video, fromTitle: true };
		const derived = deriveLiveVideoUrl(src);
		return derived ? { video: derived, fromTitle: true } : null;
	}
	// 原始 HTML 的 data-live 标记
	if (props["data-live"] !== undefined) {
		const explicit = props["data-live-video"];
		if (typeof explicit === "string" && explicit)
			return { video: explicit, fromTitle: false };
		const derived = deriveLiveVideoUrl(src);
		return derived ? { video: derived, fromTitle: false } : null;
	}
	return null;
}

/** 把单张图片节点包成实况照片结构 */
export function createLivePhoto(img, videoUrl) {
	const imgProps = { ...(img.properties ?? {}) };
	// title 只是实况标记，不留在图片上当 tooltip；data-live 标记也不再留着
	imgProps.title = undefined;
	imgProps["data-live"] = undefined;
	imgProps["data-live-video"] = undefined;
	const existingClass = imgProps.className;
	imgProps.className = [
		...(Array.isArray(existingClass)
			? existingClass
			: existingClass
				? [existingClass]
				: []),
		"live-photo-still",
	];
	const still = { ...img, properties: imgProps };

	const video = {
		type: "element",
		tagName: "video",
		properties: {
			src: videoUrl,
			className: ["live-photo-video"],
			muted: true,
			loop: true,
			playsinline: true,
			preload: "metadata",
			tabindex: "-1",
			"aria-hidden": "true",
		},
		children: [],
	};

	const badge = {
		type: "element",
		tagName: "span",
		properties: {
			className: ["live-photo-badge"],
			"aria-hidden": "true",
		},
		children: [{ type: "text", value: "LIVE" }],
	};

	return {
		type: "element",
		tagName: "span",
		properties: {
			className: ["live-photo"],
			"data-live-photo": "",
			"data-live-video": videoUrl,
			"data-live-state": "idle",
		},
		children: [still, video, badge],
	};
}

/**
 * 改写 hast 树：把所有带实况标记的图片替换为 live-photo 结构。
 * 导出便于单测（不依赖 Astro / unified）。
 */
export function transformLivePhotos(tree) {
	visit(tree, "element", (node, index, parent) => {
		const hit = matchLiveImage(node);
		if (!hit || !parent || index === undefined) return;
		parent.children.splice(index, 1, createLivePhoto(node, hit.video));
		// 跳过刚插入的节点（返回下一个兄弟的下标），避免重复访问
		return index + 1;
	});
	return tree;
}

export default function rehypeLivePhoto() {
	return (tree) => {
		transformLivePhotos(tree);
	};
}
