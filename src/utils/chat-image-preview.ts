/**
 * /chat/ 图片全屏预览的纯逻辑：能不能预览、是不是外链、翻到第几张、计数器写什么。
 *
 * 零依赖、无 DOM，方便在 Node 里直接跑单测（见 tests/chat-image-preview.test.ts）。
 * 组件（`components/chat/ImagePreview.svelte`）里不再写这些判断 —— 判定散在模板里
 * 既测不到，也容易和按钮的 `disabled` 对不上。
 *
 * 这里只管「看」：缩放 / 拖动 / 下载分享是相册查看器（`scripts/gallery.ts`）那套，
 * 不在本轮范围。
 */

/** 这张图能不能进预览：得是一段非空字符串（data URL、blob URL、http 链接都算） */
export function isPreviewable(src: unknown): boolean {
	return typeof src === "string" && src.length > 0;
}

/**
 * 是不是外链图。只认 `http://` / `https://`：
 * `data:` 是浏览器直传的 base64（新会话都走这条），`blob:` 是处理中的本地 objectURL，
 * 它们都没有「原图地址」可开，也不该长出「原图」按钮。
 */
export function isExternalImage(src: string): boolean {
	return /^https?:\/\//i.test(src);
}

/**
 * 往前后翻一张，钳制在 `[0, total-1]`：到头就停，不循环（跟相册查看器一致）。
 * 坏输入一律回 0 —— 空组、单张、NaN 下标就别让调用方再写一遍守卫。
 */
export function stepPreviewIndex(
	index: number,
	delta: number,
	total: number,
): number {
	if (!Number.isFinite(total) || total <= 0) return 0;
	if (!Number.isFinite(index) || !Number.isFinite(delta)) return 0;
	const next = Math.trunc(index) + Math.trunc(delta);
	if (next <= 0) return 0;
	if (next >= total) return total - 1;
	return next;
}

/**
 * 底部计数器文案：多张才写 `1 / 3`，单张返回空串（不渲染）。
 * 下标跟 `stepPreviewIndex` 一样钳制，免得状态错位时显示 `6 / 3` 这种鬼话。
 */
export function previewLabel(index: number, total: number): string {
	if (!Number.isFinite(total) || total <= 1) return "";
	if (!Number.isFinite(index)) return "";
	const count = Math.trunc(total);
	const at = Math.min(Math.max(Math.trunc(index), 0), count - 1) + 1;
	return `${at} / ${count}`;
}
