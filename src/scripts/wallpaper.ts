/**
 * TG 风格封面 / 壁纸生成器的 DOM / Canvas 胶水。
 *
 * 纯逻辑（配色、断行、版面、校验、命名等）都在 `src/utils/wallpaper-core.ts`，
 * 这里只负责读控件 → 更新 config → 调 computeLayout → 画到 canvas → 导出。
 *
 * 挂载方式与其他交互页一致：由 Layout 在出现 `#wallpaper-page` 时调用
 * `initWallpaperPage()`；Swup 换页（visit:start）时清理监听，下次 page:view
 * 重新挂载。
 */

import { copyText } from "../utils/clipboard";
import {
	type ExportSnippets,
	MAX_DIMENSION,
	MIN_DIMENSION,
	SIZE_PRESETS,
	type TextStyle,
	WALLPAPER_STORAGE_KEY,
	type WallpaperBackgroundKind,
	type WallpaperConfig,
	type WallpaperLayout,
	alignedTextX,
	buildDotGrid,
	buildExportSnippets,
	buildFileName,
	buildGridLines,
	computeLayout,
	createDefaultConfig,
	createSeededRandom,
	hexToRgba,
	parseConfig,
	parseDimension,
	randomizeColors,
	randomizeLayout,
	resolvePalette,
	sanitizeConfig,
	serializeConfig,
} from "../utils/wallpaper-core";

const FONT_STACK =
	'"Noto Sans SC", "PingFang SC", "Microsoft YaHei", "Source Han Sans SC", "Hiragino Sans GB", "M PLUS Rounded 1c", Roboto, system-ui, sans-serif';
const ICON_FONT_STACK =
	'"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", "Segoe UI Symbol", sans-serif';
const RENDER_DEBOUNCE_MS = 120;
const PREVIEW_MAX_HEIGHT = 560;
const PHOTO_MAX_BYTES = 12 * 1024 * 1024;

interface WallpaperElements {
	root: HTMLElement;
	canvas: HTMLCanvasElement;
	previewFrame: HTMLElement;
	previewMeta: HTMLElement;
	title: HTMLInputElement;
	subtitle: HTMLInputElement;
	badge: HTMLInputElement;
	footer: HTMLInputElement;
	width: HTMLInputElement;
	height: HTMLInputElement;
	presetButtons: HTMLButtonElement[];
	paletteButtons: HTMLButtonElement[];
	backgroundSelect: HTMLSelectElement;
	customBackground: HTMLInputElement;
	customGlow: HTMLInputElement;
	customAccent: HTMLInputElement;
	customColorRow: HTMLElement;
	iconInput: HTMLInputElement;
	iconPresetButtons: HTMLButtonElement[];
	weightSelect: HTMLSelectElement;
	weightValue: HTMLElement;
	spacing: HTMLInputElement;
	spacingValue: HTMLElement;
	alignButtons: HTMLButtonElement[];
	toggleOutline: HTMLInputElement;
	toggleShadow: HTMLInputElement;
	toggleBottomBar: HTMLInputElement;
	toggleGrain: HTMLInputElement;
	photoInput: HTMLInputElement;
	photoName: HTMLElement;
	photoClearBtn: HTMLButtonElement;
	logoInput: HTMLInputElement;
	logoName: HTMLElement;
	logoClearBtn: HTMLButtonElement;
	randomColorsBtn: HTMLButtonElement;
	randomLayoutBtn: HTMLButtonElement;
	resetBtn: HTMLButtonElement;
	downloadPngBtn: HTMLButtonElement;
	downloadWebpBtn: HTMLButtonElement;
	exportUrl: HTMLInputElement;
	copyMarkdownBtn: HTMLButtonElement;
	copyFrontmatterBtn: HTMLButtonElement;
	copyHtmlBtn: HTMLButtonElement;
	toast: HTMLElement;
}

interface ActiveMount {
	root: HTMLElement;
	cleanup: () => void;
}

interface UploadedImage {
	image: HTMLImageElement;
	url: string;
	name: string;
}

let activeMount: ActiveMount | null = null;
let photoState: UploadedImage | null = null;
let logoState: UploadedImage | null = null;

function requireEl<T extends HTMLElement>(root: HTMLElement, id: string): T {
	const el = root.querySelector<T>(`#${id}`);
	if (!el) throw new Error(`[wallpaper] 缺少元素 #${id}`);
	return el;
}

function readElements(root: HTMLElement): WallpaperElements {
	return {
		root,
		canvas: requireEl<HTMLCanvasElement>(root, "wp-canvas"),
		previewFrame: requireEl<HTMLElement>(root, "wp-preview-frame"),
		previewMeta: requireEl<HTMLElement>(root, "wp-preview-meta"),
		title: requireEl<HTMLInputElement>(root, "wp-title"),
		subtitle: requireEl<HTMLInputElement>(root, "wp-subtitle"),
		badge: requireEl<HTMLInputElement>(root, "wp-badge"),
		footer: requireEl<HTMLInputElement>(root, "wp-footer"),
		width: requireEl<HTMLInputElement>(root, "wp-width"),
		height: requireEl<HTMLInputElement>(root, "wp-height"),
		presetButtons: Array.from(
			root.querySelectorAll<HTMLButtonElement>("[data-preset]"),
		),
		paletteButtons: Array.from(
			root.querySelectorAll<HTMLButtonElement>("[data-palette]"),
		),
		backgroundSelect: requireEl<HTMLSelectElement>(root, "wp-background"),
		customBackground: requireEl<HTMLInputElement>(root, "wp-custom-bg"),
		customGlow: requireEl<HTMLInputElement>(root, "wp-custom-glow"),
		customAccent: requireEl<HTMLInputElement>(root, "wp-custom-accent"),
		customColorRow: requireEl<HTMLElement>(root, "wp-custom-colors"),
		iconInput: requireEl<HTMLInputElement>(root, "wp-icon"),
		iconPresetButtons: Array.from(
			root.querySelectorAll<HTMLButtonElement>("[data-icon-preset]"),
		),
		weightSelect: requireEl<HTMLSelectElement>(root, "wp-weight"),
		weightValue: requireEl<HTMLElement>(root, "wp-weight-value"),
		spacing: requireEl<HTMLInputElement>(root, "wp-spacing"),
		spacingValue: requireEl<HTMLElement>(root, "wp-spacing-value"),
		alignButtons: Array.from(
			root.querySelectorAll<HTMLButtonElement>("[data-align]"),
		),
		toggleOutline: requireEl<HTMLInputElement>(root, "wp-outline"),
		toggleShadow: requireEl<HTMLInputElement>(root, "wp-shadow"),
		toggleBottomBar: requireEl<HTMLInputElement>(root, "wp-bottom-bar"),
		toggleGrain: requireEl<HTMLInputElement>(root, "wp-grain"),
		photoInput: requireEl<HTMLInputElement>(root, "wp-photo"),
		photoName: requireEl<HTMLElement>(root, "wp-photo-name"),
		photoClearBtn: requireEl<HTMLButtonElement>(root, "wp-photo-clear"),
		logoInput: requireEl<HTMLInputElement>(root, "wp-logo"),
		logoName: requireEl<HTMLElement>(root, "wp-logo-name"),
		logoClearBtn: requireEl<HTMLButtonElement>(root, "wp-logo-clear"),
		randomColorsBtn: requireEl<HTMLButtonElement>(root, "wp-random-colors"),
		randomLayoutBtn: requireEl<HTMLButtonElement>(root, "wp-random-layout"),
		resetBtn: requireEl<HTMLButtonElement>(root, "wp-reset"),
		downloadPngBtn: requireEl<HTMLButtonElement>(root, "wp-download-png"),
		downloadWebpBtn: requireEl<HTMLButtonElement>(root, "wp-download-webp"),
		exportUrl: requireEl<HTMLInputElement>(root, "wp-export-url"),
		copyMarkdownBtn: requireEl<HTMLButtonElement>(root, "wp-copy-markdown"),
		copyFrontmatterBtn: requireEl<HTMLButtonElement>(
			root,
			"wp-copy-frontmatter",
		),
		copyHtmlBtn: requireEl<HTMLButtonElement>(root, "wp-copy-html"),
		toast: requireEl<HTMLElement>(root, "wp-toast"),
	};
}

/* -------------------------------- 测量与绘制 ------------------------------- */

function fontString(style: TextStyle, family = FONT_STACK): string {
	return `${style.weight} ${style.fontSize}px ${family}`;
}

function measureWithContext(
	ctx: CanvasRenderingContext2D,
): (text: string, style: TextStyle) => number {
	return (text, style) => {
		ctx.font = fontString(style);
		ctx.letterSpacing = `${style.letterSpacingEm * style.fontSize}px`;
		const width = ctx.measureText(text).width;
		ctx.letterSpacing = "0px";
		return width;
	};
}

type Measure = (text: string, style: TextStyle) => number;

function drawBackground(
	ctx: CanvasRenderingContext2D,
	config: WallpaperConfig,
	layout: WallpaperLayout,
	palette: ReturnType<typeof resolvePalette>,
	photo: HTMLImageElement | null,
): void {
	const { width, height } = config;
	const minSide = Math.min(width, height);

	// 1) 底色三段渐变
	const gradient = ctx.createLinearGradient(0, 0, width, height);
	gradient.addColorStop(0, palette.background[0]);
	gradient.addColorStop(0.55, palette.background[1]);
	gradient.addColorStop(1, palette.background[2]);
	ctx.fillStyle = gradient;
	ctx.fillRect(0, 0, width, height);

	// 2) 程序化纹理
	ctx.save();
	ctx.strokeStyle = palette.accent;
	ctx.fillStyle = palette.accent;
	if (config.background === "grid") {
		const step = Math.max(24, Math.round(minSide / 16));
		const { vertical, horizontal } = buildGridLines(width, height, step);
		ctx.globalAlpha = 0.2;
		ctx.lineWidth = Math.max(1, minSide / 900);
		ctx.beginPath();
		for (const line of vertical) {
			ctx.moveTo(line.x1, line.y1);
			ctx.lineTo(line.x2, line.y2);
		}
		for (const line of horizontal) {
			ctx.moveTo(line.x1, line.y1);
			ctx.lineTo(line.x2, line.y2);
		}
		ctx.stroke();
	} else if (config.background === "dots") {
		const step = Math.max(28, Math.round(minSide / 22));
		const dots = buildDotGrid(width, height, step);
		const radius = Math.max(1.5, minSide / 420);
		ctx.globalAlpha = 0.28;
		ctx.beginPath();
		for (const dot of dots) {
			ctx.moveTo(dot.x + radius, dot.y);
			ctx.arc(dot.x, dot.y, radius, 0, Math.PI * 2);
		}
		ctx.fill();
	} else if (config.background === "stripes") {
		const step = Math.max(40, Math.round(minSide / 9));
		ctx.globalAlpha = 0.14;
		ctx.lineWidth = Math.max(6, Math.round(minSide / 90));
		ctx.beginPath();
		for (let offset = -height; offset < width + height; offset += step) {
			ctx.moveTo(offset, height);
			ctx.lineTo(offset + height, 0);
		}
		ctx.stroke();
	} else if (config.background === "rings") {
		const random = createSeededRandom(config.seed + 17);
		const cx = width * (0.78 + random() * 0.1);
		const cy = height * (0.24 + random() * 0.2);
		const ringStep = Math.max(28, Math.round(minSide / 14));
		ctx.lineWidth = Math.max(2, minSide / 380);
		ctx.globalAlpha = 0.16;
		for (
			let radius = ringStep;
			radius < Math.max(width, height) * 1.1;
			radius += ringStep
		) {
			ctx.beginPath();
			ctx.arc(cx, cy, radius, 0, Math.PI * 2);
			ctx.stroke();
		}
	}
	ctx.restore();

	// 3) 高饱和光晕（位于纹理之上、底图之下）
	ctx.save();
	ctx.globalCompositeOperation = "screen";
	for (const item of layout.decorations) {
		const color =
			palette.glow[item.colorIndex % palette.glow.length] ?? palette.glow[0];
		const halo = ctx.createRadialGradient(
			item.cx,
			item.cy,
			0,
			item.cx,
			item.cy,
			item.radius,
		);
		halo.addColorStop(0, hexToRgba(color, item.alpha));
		halo.addColorStop(0.55, hexToRgba(color, item.alpha * 0.35));
		halo.addColorStop(1, hexToRgba(color, 0));
		ctx.fillStyle = halo;
		ctx.fillRect(
			item.cx - item.radius,
			item.cy - item.radius,
			item.radius * 2,
			item.radius * 2,
		);
	}
	ctx.restore();

	// 4) 用户上传的背景图：cover 裁切 + 轻度模糊 + 压暗
	if (photo) {
		const scale = Math.max(
			width / photo.naturalWidth,
			height / photo.naturalHeight,
		);
		const drawWidth = photo.naturalWidth * scale;
		const drawHeight = photo.naturalHeight * scale;
		ctx.save();
		ctx.filter = `blur(${Math.max(0, minSide / 240)}px)`;
		ctx.drawImage(
			photo,
			(width - drawWidth) / 2,
			(height - drawHeight) / 2,
			drawWidth,
			drawHeight,
		);
		ctx.restore();

		const scrim = ctx.createLinearGradient(0, 0, width, height);
		scrim.addColorStop(0, "rgba(5, 6, 15, 0.72)");
		scrim.addColorStop(0.5, "rgba(8, 9, 22, 0.56)");
		scrim.addColorStop(1, "rgba(10, 8, 26, 0.72)");
		ctx.fillStyle = scrim;
		ctx.fillRect(0, 0, width, height);
	}

	// 5) 暗角 + 颗粒噪点
	const vignette = ctx.createRadialGradient(
		width / 2,
		height / 2,
		minSide * 0.3,
		width / 2,
		height / 2,
		Math.max(width, height) * 0.72,
	);
	vignette.addColorStop(0, "rgba(0, 0, 0, 0)");
	vignette.addColorStop(1, "rgba(0, 0, 0, 0.45)");
	ctx.fillStyle = vignette;
	ctx.fillRect(0, 0, width, height);

	if (config.grain) {
		const random = createSeededRandom(config.seed + 99);
		const count = Math.min(
			9000,
			Math.max(200, Math.floor((width * height) / 520)),
		);
		ctx.save();
		ctx.globalAlpha = 0.12;
		for (let index = 0; index < count; index += 1) {
			const x = random() * width;
			const y = random() * height;
			const size = 1 + random() * Math.max(1.5, minSide / 700);
			ctx.fillStyle = random() > 0.5 ? "#ffffff" : "#000000";
			ctx.fillRect(x, y, size, size);
		}
		ctx.restore();
	}
}

function measureLine(
	ctx: CanvasRenderingContext2D,
	text: string,
	style: TextStyle,
): number {
	ctx.font = fontString(style);
	ctx.letterSpacing = `${style.letterSpacingEm * style.fontSize}px`;
	const width = ctx.measureText(text).width;
	ctx.letterSpacing = "0px";
	return width;
}

function drawBadge(
	ctx: CanvasRenderingContext2D,
	layout: WallpaperLayout,
	palette: ReturnType<typeof resolvePalette>,
): void {
	const badge = layout.badge;
	if (!badge) return;
	const x = alignedTextX(
		badge.align,
		badge.x,
		layout.content.width,
		badge.width,
	);
	const y = badge.top;
	const radius = badge.height / 2;

	ctx.save();
	ctx.beginPath();
	ctx.roundRect(x, y, badge.width, badge.height, radius);
	ctx.fillStyle = hexToRgba(palette.glow[0], 0.24);
	ctx.fill();
	ctx.lineWidth = Math.max(1, badge.height * 0.04);
	ctx.strokeStyle = hexToRgba(palette.accent, 0.85);
	ctx.stroke();

	const style: TextStyle = {
		fontSize: badge.fontSize,
		weight: 700,
		letterSpacingEm: 0.04,
	};
	ctx.font = fontString(style);
	ctx.letterSpacing = `${0.04 * badge.fontSize}px`;
	ctx.fillStyle = palette.text;
	ctx.textAlign = "left";
	ctx.textBaseline = "middle";
	ctx.fillText(
		badge.text,
		x + badge.paddingX,
		y + badge.height / 2 + badge.fontSize * 0.04,
	);
	ctx.letterSpacing = "0px";
	ctx.restore();
}

function drawTitle(
	ctx: CanvasRenderingContext2D,
	layout: WallpaperLayout,
	config: WallpaperConfig,
	palette: ReturnType<typeof resolvePalette>,
): void {
	const block = layout.title;
	const shadowColor = "rgba(0, 0, 0, 0.55)";
	const outlineColor = "rgba(8, 8, 20, 0.88)";

	block.lines.forEach((line, index) => {
		const style: TextStyle = {
			fontSize: block.fontSize,
			weight: block.weight,
			letterSpacingEm: block.letterSpacingEm,
		};
		const width = measureLine(ctx, line, style);
		const x = alignedTextX(block.align, block.x, layout.content.width, width);
		const y = block.top + index * block.lineHeight + block.fontSize * 0.84;
		ctx.save();
		ctx.font = fontString(style);
		ctx.letterSpacing = `${style.letterSpacingEm * style.fontSize}px`;
		ctx.textAlign = "left";
		ctx.textBaseline = "alphabetic";
		ctx.lineJoin = "round";
		ctx.miterLimit = 2;

		if (config.shadow) {
			ctx.save();
			ctx.shadowColor = shadowColor;
			ctx.shadowBlur = block.fontSize * 0.12;
			ctx.shadowOffsetY = block.fontSize * 0.045;
			ctx.fillStyle = palette.text;
			ctx.fillText(line, x, y);
			ctx.restore();
		}
		if (config.outline) {
			ctx.lineWidth = Math.max(2, block.fontSize * 0.045);
			ctx.strokeStyle = outlineColor;
			ctx.strokeText(line, x, y);
		}
		if (!config.shadow) {
			ctx.fillStyle = palette.text;
			ctx.fillText(line, x, y);
		}
		ctx.restore();
	});
}

function drawParagraphs(
	ctx: CanvasRenderingContext2D,
	block: NonNullable<WallpaperLayout["subtitle"] | WallpaperLayout["footer"]>,
	layout: WallpaperLayout,
	color: string,
	shadow: boolean,
): void {
	block.lines.forEach((line, index) => {
		const style: TextStyle = {
			fontSize: block.fontSize,
			weight: block.weight,
			letterSpacingEm: block.letterSpacingEm,
		};
		const width = measureLine(ctx, line, style);
		const x = alignedTextX(block.align, block.x, layout.content.width, width);
		const y = block.top + index * block.lineHeight + block.fontSize * 0.82;
		ctx.save();
		ctx.font = fontString(style);
		ctx.letterSpacing = `${style.letterSpacingEm * style.fontSize}px`;
		ctx.textAlign = "left";
		ctx.textBaseline = "alphabetic";
		ctx.fillStyle = color;
		if (shadow) {
			ctx.shadowColor = "rgba(0, 0, 0, 0.4)";
			ctx.shadowBlur = block.fontSize * 0.15;
			ctx.shadowOffsetY = block.fontSize * 0.05;
		}
		ctx.fillText(line, x, y);
		ctx.restore();
	});
}

function drawIcon(
	ctx: CanvasRenderingContext2D,
	config: WallpaperConfig,
	layout: WallpaperLayout,
	logo: HTMLImageElement | null,
	palette: ReturnType<typeof resolvePalette>,
): void {
	const slot = layout.icon;
	if (!slot) return;
	const { cx, cy, size } = slot;

	// 淡淡的圆形光斑底盘，让图标从背景里浮出来
	ctx.save();
	const plate = ctx.createRadialGradient(
		cx,
		cy,
		size * 0.05,
		cx,
		cy,
		size * 0.62,
	);
	plate.addColorStop(0, hexToRgba(palette.glow[0], 0.4));
	plate.addColorStop(1, hexToRgba(palette.glow[1], 0));
	ctx.fillStyle = plate;
	ctx.beginPath();
	ctx.arc(cx, cy, size * 0.62, 0, Math.PI * 2);
	ctx.fill();
	ctx.restore();

	if (logo) {
		const ratio = Math.min(size / logo.naturalWidth, size / logo.naturalHeight);
		const drawWidth = logo.naturalWidth * ratio;
		const drawHeight = logo.naturalHeight * ratio;
		ctx.save();
		ctx.shadowColor = "rgba(0, 0, 0, 0.4)";
		ctx.shadowBlur = size * 0.08;
		ctx.shadowOffsetY = size * 0.03;
		ctx.drawImage(
			logo,
			cx - drawWidth / 2,
			cy - drawHeight / 2,
			drawWidth,
			drawHeight,
		);
		ctx.restore();
		return;
	}

	const icon = config.icon.trim();
	if (!icon) return;
	ctx.save();
	ctx.font = `${Math.round(size * 0.78)}px ${ICON_FONT_STACK}`;
	ctx.textAlign = "center";
	ctx.textBaseline = "middle";
	ctx.shadowColor = hexToRgba(palette.glow[0], 0.75);
	ctx.shadowBlur = size * 0.28;
	ctx.fillStyle = palette.text;
	ctx.fillText(icon, cx, cy + size * 0.02);
	ctx.restore();
}

function drawBottomBarAndAccent(
	ctx: CanvasRenderingContext2D,
	layout: WallpaperLayout,
	palette: ReturnType<typeof resolvePalette>,
): void {
	// 左上角一条短发光细线，增加版面层次
	const lineHeight = Math.max(2, Math.min(layout.width, layout.height) / 600);
	ctx.save();
	ctx.fillStyle = palette.accent;
	ctx.globalAlpha = 0.55;
	ctx.fillRect(
		layout.padding,
		layout.padding * 0.42,
		layout.width * 0.06,
		lineHeight,
	);
	ctx.restore();

	if (!layout.bottomBar) return;
	const bar = layout.bottomBar;
	const gradient = ctx.createLinearGradient(
		bar.x,
		bar.y,
		bar.x + bar.width,
		bar.y,
	);
	gradient.addColorStop(0, palette.glow[0]);
	gradient.addColorStop(0.5, palette.accent);
	gradient.addColorStop(1, palette.glow[1]);
	ctx.fillStyle = gradient;
	ctx.fillRect(bar.x, bar.y, bar.width, bar.height);
}

function drawWallpaper(
	ctx: CanvasRenderingContext2D,
	config: WallpaperConfig,
	measure: Measure,
	assets: { photo: HTMLImageElement | null; logo: HTMLImageElement | null },
): WallpaperLayout {
	const layout = computeLayout(config, measure, {
		hasLogo: Boolean(assets.logo),
	});
	const palette = resolvePalette(config);
	const scale = ctx.canvas.width / config.width;
	ctx.save();
	ctx.setTransform(scale, 0, 0, scale, 0, 0);
	ctx.clearRect(0, 0, config.width, config.height);

	drawBackground(ctx, config, layout, palette, assets.photo);
	drawBadge(ctx, layout, palette);
	drawTitle(ctx, layout, config, palette);
	if (layout.subtitle) {
		drawParagraphs(ctx, layout.subtitle, layout, palette.muted, config.shadow);
	}
	if (layout.footer) {
		drawParagraphs(ctx, layout.footer, layout, palette.muted, false);
	}
	drawBottomBarAndAccent(ctx, layout, palette);
	drawIcon(ctx, config, layout, assets.logo, palette);
	ctx.restore();
	return layout;
}

/* -------------------------------- 图片上传 -------------------------------- */

function disposeUpload(state: UploadedImage | null): null {
	if (state) URL.revokeObjectURL(state.url);
	return null;
}

function loadImageFile(file: File): Promise<UploadedImage> {
	return new Promise((resolve, reject) => {
		const url = URL.createObjectURL(file);
		const image = new Image();
		image.onload = () => resolve({ image, url, name: file.name });
		image.onerror = () => {
			URL.revokeObjectURL(url);
			reject(new Error("图片无法解码"));
		};
		image.src = url;
	});
}

/* -------------------------------- 页面挂载 -------------------------------- */

/** 首次进入页面时调用：优先 localStorage，坏数据回退页面默认值 / 内置默认 */
function loadInitialConfig(root: HTMLElement): WallpaperConfig {
	let fallback = createDefaultConfig();
	if (root.dataset.defaultConfig) {
		try {
			fallback = sanitizeConfig(JSON.parse(root.dataset.defaultConfig));
		} catch {
			fallback = createDefaultConfig();
		}
	}
	try {
		const raw = localStorage.getItem(WALLPAPER_STORAGE_KEY);
		if (raw === null) return fallback;
		return parseConfig(raw);
	} catch {
		return fallback;
	}
}

function toggleClass(button: HTMLButtonElement, active: boolean): void {
	button.classList.toggle("is-active", active);
	button.setAttribute("aria-pressed", String(active));
}

export function initWallpaperPage(): void {
	const root = document.getElementById("wallpaper-page");
	if (!root) {
		activeMount?.cleanup();
		activeMount = null;
		return;
	}
	// Swup 偶发重复触发 page:view，同一个挂载点不要挂两套监听
	if (activeMount?.root === root) return;
	activeMount?.cleanup();

	const els = readElements(root);
	const canvas = els.canvas;
	const previewCtx = canvas.getContext("2d");
	if (!previewCtx) return;

	let config: WallpaperConfig = loadInitialConfig(root);
	let toastTimer: ReturnType<typeof setTimeout> | undefined;
	let renderTimer: ReturnType<typeof setTimeout> | undefined;
	const previewMeasure = measureWithContext(previewCtx);

	const showToast = (message: string): void => {
		els.toast.textContent = message;
		els.toast.classList.add("is-visible");
		clearTimeout(toastTimer);
		toastTimer = setTimeout(() => {
			els.toast.classList.remove("is-visible");
		}, 2200);
	};

	const persist = (): void => {
		try {
			localStorage.setItem(WALLPAPER_STORAGE_KEY, serializeConfig(config));
		} catch {
			// 隐私模式 / 存储配额已满：忽略，不影响当前会话
		}
	};

	const spacingLabel = (value: number): string =>
		`${value > 0 ? "+" : ""}${value.toFixed(2)} em`;

	const fillControls = (): void => {
		els.title.value = config.title;
		els.subtitle.value = config.subtitle;
		els.badge.value = config.badge;
		els.footer.value = config.footer;
		els.iconInput.value = config.icon;
		els.width.value = String(config.width);
		els.height.value = String(config.height);
		els.backgroundSelect.value = config.background;
		els.weightSelect.value = String(config.titleWeight);
		els.weightValue.textContent = String(config.titleWeight);
		els.spacing.value = String(config.letterSpacing);
		els.spacingValue.textContent = spacingLabel(config.letterSpacing);
		els.toggleOutline.checked = config.outline;
		els.toggleShadow.checked = config.shadow;
		els.toggleBottomBar.checked = config.bottomBar;
		els.toggleGrain.checked = config.grain;
		els.customBackground.value = config.customColors.background;
		els.customGlow.value = config.customColors.glow;
		els.customAccent.value = config.customColors.accent;
		syncDynamic();
	};

	/** 只同步动态状态与只读展示，不覆盖用户正在输入的文字，避免光标跳动 */
	const syncDynamic = (): void => {
		for (const button of els.presetButtons) {
			toggleClass(button, button.dataset.preset === config.presetId);
		}
		for (const button of els.paletteButtons) {
			toggleClass(button, button.dataset.palette === config.paletteId);
		}
		els.customColorRow.hidden = config.paletteId !== "custom";
		for (const button of els.alignButtons) {
			toggleClass(button, button.dataset.align === config.align);
		}
		for (const button of els.iconPresetButtons) {
			toggleClass(button, button.dataset.iconPreset === config.icon);
		}
		els.photoClearBtn.hidden = !photoState;
		els.photoName.textContent = photoState
			? photoState.name
			: "未选择背景图（使用程序化背景）";
		els.logoClearBtn.hidden = !logoState;
		els.logoName.textContent = logoState
			? logoState.name
			: "未上传 Logo（使用 emoji / 字形）";
	};

	const resizePreview = (): void => {
		const frameWidth = els.previewFrame.clientWidth || 640;
		const ratio = config.width / config.height;
		let cssWidth = Math.max(120, Math.floor(frameWidth - 2));
		let cssHeight = Math.round(cssWidth / ratio);
		if (cssHeight > PREVIEW_MAX_HEIGHT) {
			cssHeight = PREVIEW_MAX_HEIGHT;
			cssWidth = Math.round(cssHeight * ratio);
		}
		const dpr = Math.min(2, window.devicePixelRatio || 1);
		canvas.width = Math.max(32, Math.round(cssWidth * dpr));
		canvas.height = Math.max(32, Math.round(cssHeight * dpr));
		canvas.style.width = `${cssWidth}px`;
		canvas.style.height = `${cssHeight}px`;
	};

	const render = (): void => {
		if (canvas.width === 0 || canvas.height === 0) resizePreview();
		drawWallpaper(previewCtx, config, previewMeasure, {
			photo: photoState?.image ?? null,
			logo: logoState?.image ?? null,
		});
		syncDynamic();
		const preset = SIZE_PRESETS.find((item) => item.id === config.presetId);
		els.previewMeta.textContent = `${config.width} × ${config.height} · ${preset ? preset.label : "自定义尺寸"}`;
		persist();
	};

	const scheduleRender = (): void => {
		syncDynamic();
		els.previewMeta.textContent = `${config.width} × ${config.height} · 正在渲染…`;
		clearTimeout(renderTimer);
		renderTimer = setTimeout(render, RENDER_DEBOUNCE_MS);
	};

	const update = (patch: Partial<WallpaperConfig>): void => {
		config = sanitizeConfig({ ...config, ...patch });
		scheduleRender();
	};

	const applySize = (width: number, height: number): void => {
		update({ width, height });
		resizePreview();
	};

	/* ------------------------------ 事件处理 ------------------------------ */

	const onTitle = (): void => update({ title: els.title.value });
	const onSubtitle = (): void => update({ subtitle: els.subtitle.value });
	const onBadge = (): void => update({ badge: els.badge.value });
	const onFooter = (): void => update({ footer: els.footer.value });
	const onIcon = (): void => update({ icon: els.iconInput.value });

	const onWidthChange = (): void => {
		const parsed = parseDimension(els.width.value);
		if (parsed === null) {
			els.width.value = String(config.width);
			showToast(`宽度需为 ${MIN_DIMENSION}–${MAX_DIMENSION} 的整数`);
			return;
		}
		if (parsed !== config.width) applySize(parsed, config.height);
	};

	const onHeightChange = (): void => {
		const parsed = parseDimension(els.height.value);
		if (parsed === null) {
			els.height.value = String(config.height);
			showToast(`高度需为 ${MIN_DIMENSION}–${MAX_DIMENSION} 的整数`);
			return;
		}
		if (parsed !== config.height) applySize(config.width, parsed);
	};

	const onPresetClick = (event: Event): void => {
		const id = (event.currentTarget as HTMLButtonElement).dataset.preset;
		const preset = SIZE_PRESETS.find((item) => item.id === id);
		if (!preset) return;
		applySize(preset.width, preset.height);
		els.width.value = String(preset.width);
		els.height.value = String(preset.height);
	};

	const onPaletteClick = (event: Event): void => {
		const id = (event.currentTarget as HTMLButtonElement).dataset.palette;
		if (!id) return;
		if (id === "custom") {
			update({ paletteId: "custom" });
		} else {
			update({ paletteId: id });
		}
	};

	const onCustomColor = (): void => {
		update({
			paletteId: "custom",
			customColors: {
				background: els.customBackground.value,
				glow: els.customGlow.value,
				accent: els.customAccent.value,
			},
		});
	};

	const onBackground = (): void => {
		update({
			background: els.backgroundSelect.value as WallpaperBackgroundKind,
		});
	};

	const onWeight = (): void => {
		update({ titleWeight: Number(els.weightSelect.value) });
	};

	const onSpacing = (): void => {
		const value = Number(els.spacing.value);
		els.spacingValue.textContent = spacingLabel(value);
		update({ letterSpacing: value });
	};

	const onAlignClick = (event: Event): void => {
		const align = (event.currentTarget as HTMLButtonElement).dataset.align;
		if (align !== "left" && align !== "center") return;
		update({ align });
	};

	const onToggle = (): void => {
		update({
			outline: els.toggleOutline.checked,
			shadow: els.toggleShadow.checked,
			bottomBar: els.toggleBottomBar.checked,
			grain: els.toggleGrain.checked,
		});
	};

	const onIconPresetClick = (event: Event): void => {
		const icon =
			(event.currentTarget as HTMLButtonElement).dataset.iconPreset ?? "";
		const next = config.icon === icon ? "" : icon;
		els.iconInput.value = next;
		update({ icon: next });
	};

	const onReset = (): void => {
		photoState = disposeUpload(photoState);
		logoState = disposeUpload(logoState);
		els.photoInput.value = "";
		els.logoInput.value = "";
		els.exportUrl.value = "";
		config = createDefaultConfig();
		fillControls();
		resizePreview();
		scheduleRender();
		showToast("已恢复默认设置");
	};

	const onRandomColors = (): void => {
		config = randomizeColors(config);
		syncDynamic();
		scheduleRender();
	};

	const onRandomLayout = (): void => {
		config = randomizeLayout(config);
		fillControls();
		scheduleRender();
	};

	const acceptImage = async (
		input: HTMLInputElement,
		apply: (uploaded: UploadedImage) => void,
	): Promise<void> => {
		const file = input.files?.[0];
		if (!file) return;
		if (!file.type.startsWith("image/")) {
			showToast("请选择图片文件");
			input.value = "";
			return;
		}
		if (file.size > PHOTO_MAX_BYTES) {
			showToast("图片过大，请控制在 12MB 以内");
			input.value = "";
			return;
		}
		try {
			apply(await loadImageFile(file));
			scheduleRender();
		} catch {
			showToast("图片无法解析，换一张试试");
			input.value = "";
		}
	};

	const onPhotoChange = (): void => {
		void acceptImage(els.photoInput, (uploaded) => {
			photoState = disposeUpload(photoState);
			photoState = uploaded;
			showToast("已应用背景图");
		});
	};

	const onPhotoClear = (): void => {
		photoState = disposeUpload(photoState);
		els.photoInput.value = "";
		scheduleRender();
	};

	const onLogoChange = (): void => {
		void acceptImage(els.logoInput, (uploaded) => {
			logoState = disposeUpload(logoState);
			logoState = uploaded;
			showToast("已应用 Logo");
		});
	};

	const onLogoClear = (): void => {
		logoState = disposeUpload(logoState);
		els.logoInput.value = "";
		scheduleRender();
	};

	const onDownload = (mime: "image/png" | "image/webp"): void => {
		const exportCanvas = document.createElement("canvas");
		exportCanvas.width = config.width;
		exportCanvas.height = config.height;
		const ctx = exportCanvas.getContext("2d");
		if (!ctx) return;
		drawWallpaper(ctx, config, measureWithContext(ctx), {
			photo: photoState?.image ?? null,
			logo: logoState?.image ?? null,
		});
		const extension = mime === "image/webp" ? "webp" : "png";
		exportCanvas.toBlob(
			(blob) => {
				if (!blob) {
					showToast("导出失败，请重试");
					return;
				}
				const fileName = buildFileName(config, { extension });
				const url = URL.createObjectURL(blob);
				const link = document.createElement("a");
				link.href = url;
				link.download = fileName;
				link.rel = "noopener";
				document.body.appendChild(link);
				link.click();
				link.remove();
				setTimeout(() => URL.revokeObjectURL(url), 1000);
				showToast(`已生成 ${fileName}`);
			},
			mime,
			0.92,
		);
	};

	const onDownloadPng = (): void => onDownload("image/png");
	const onDownloadWebp = (): void => onDownload("image/webp");

	const copySnippet = (kind: keyof ExportSnippets, label: string): void => {
		const snippets = buildExportSnippets(config, els.exportUrl.value);
		void copyText(snippets[kind]).then((ok) => {
			showToast(ok ? `已复制${label}` : "复制失败，请手动选择复制");
		});
	};
	const onCopyMarkdown = (): void =>
		copySnippet("markdown", " Markdown 图片语法");
	const onCopyFrontmatter = (): void =>
		copySnippet("frontmatter", " frontmatter image 字段");
	const onCopyHtml = (): void => copySnippet("html", " HTML 图片标签");

	const onFrameResize = (): void => {
		if (!els.previewFrame.isConnected) return;
		resizePreview();
		render();
	};

	/* ------------------------------ 绑定与清理 ------------------------------ */

	const disposers: Array<() => void> = [];
	const listen = <K extends keyof HTMLElementEventMap>(
		target: EventTarget,
		type: K | string,
		handler: EventListener,
	): void => {
		target.addEventListener(type, handler);
		disposers.push(() => target.removeEventListener(type, handler));
	};

	listen(els.title, "input", onTitle);
	listen(els.subtitle, "input", onSubtitle);
	listen(els.badge, "input", onBadge);
	listen(els.footer, "input", onFooter);
	listen(els.iconInput, "input", onIcon);
	listen(els.width, "change", onWidthChange);
	listen(els.height, "change", onHeightChange);
	for (const button of els.presetButtons) {
		listen(button, "click", onPresetClick);
	}
	for (const button of els.paletteButtons) {
		listen(button, "click", onPaletteClick);
	}
	for (const input of [
		els.customBackground,
		els.customGlow,
		els.customAccent,
	]) {
		listen(input, "input", onCustomColor);
		listen(input, "change", onCustomColor);
	}
	listen(els.backgroundSelect, "change", onBackground);
	listen(els.weightSelect, "change", onWeight);
	listen(els.spacing, "input", onSpacing);
	for (const button of els.alignButtons) {
		listen(button, "click", onAlignClick);
	}
	for (const input of [
		els.toggleOutline,
		els.toggleShadow,
		els.toggleBottomBar,
		els.toggleGrain,
	]) {
		listen(input, "change", onToggle);
	}
	for (const button of els.iconPresetButtons) {
		listen(button, "click", onIconPresetClick);
	}
	listen(els.randomColorsBtn, "click", onRandomColors);
	listen(els.randomLayoutBtn, "click", onRandomLayout);
	listen(els.resetBtn, "click", onReset);
	listen(els.downloadPngBtn, "click", onDownloadPng);
	listen(els.downloadWebpBtn, "click", onDownloadWebp);
	listen(els.photoInput, "change", onPhotoChange);
	listen(els.photoClearBtn, "click", onPhotoClear);
	listen(els.logoInput, "change", onLogoChange);
	listen(els.logoClearBtn, "click", onLogoClear);
	listen(els.copyMarkdownBtn, "click", onCopyMarkdown);
	listen(els.copyFrontmatterBtn, "click", onCopyFrontmatter);
	listen(els.copyHtmlBtn, "click", onCopyHtml);

	let resizeObserver: ResizeObserver | null = null;
	if (typeof ResizeObserver !== "undefined") {
		let firstObserve = true;
		resizeObserver = new ResizeObserver(() => {
			// ResizeObserver 创建时会立刻触发一次，初始渲染已在下方完成，跳过首条
			if (firstObserve) {
				firstObserve = false;
				return;
			}
			onFrameResize();
		});
		resizeObserver.observe(els.previewFrame);
	}
	listen(window, "resize", onFrameResize);

	const cleanup = (): void => {
		clearTimeout(renderTimer);
		clearTimeout(toastTimer);
		resizeObserver?.disconnect();
		for (const dispose of disposers) dispose();
		disposers.length = 0;
		photoState = disposeUpload(photoState);
		logoState = disposeUpload(logoState);
		delete els.root.dataset.ready;
		if (activeMount?.root === root) activeMount = null;
	};

	fillControls();
	resizePreview();
	render();
	els.root.dataset.ready = "true";

	activeMount = { root, cleanup };
}

/* Swup 离开页面时清理上一页留下的监听与图片对象 */
function bindSwupCleanup(): void {
	window.swup?.hooks?.on("visit:start", () => {
		activeMount?.cleanup();
	});
}

if (window.swup) {
	bindSwupCleanup();
} else {
	document.addEventListener("swup:enable", bindSwupCleanup, { once: true });
}

// 首次整页加载（非 Swup 跳转）直接挂载
if (document.readyState === "loading") {
	document.addEventListener(
		"DOMContentLoaded",
		() => {
			if (document.getElementById("wallpaper-page")) initWallpaperPage();
		},
		{ once: true },
	);
} else if (document.getElementById("wallpaper-page")) {
	initWallpaperPage();
}
