/**
 * TG 风格涂鸦壁纸生成器的 DOM / Canvas 胶水。
 *
 * 纯逻辑（线稿图标库、配色 / 底色 / 方向、种子 PRNG、散布布局、校验、命名）
 * 都在 `src/utils/wallpaper-core.ts`；这里只负责读控件 → 更新 config →
 * 调 generateLayout → 用 Canvas 2D 画线稿 → 导出 PNG / WebP。
 *
 * 挂载方式与其他交互页一致：由 Layout 在出现 `#wallpaper-page` 时调用
 * `initWallpaperPage()`；Swup 换页（visit:start）时清理监听，下次 page:view
 * 重新挂载。
 */

import {
	ICON_VIEWBOX,
	MAX_DIMENSION,
	MIN_DIMENSION,
	WALLPAPER_ICONS,
	WALLPAPER_STORAGE_KEY,
	type WallpaperConfig,
	type WallpaperDensity,
	type WallpaperDirection,
	type WallpaperLayout,
	type WallpaperLineWeight,
	buildFileName,
	colorAtPosition,
	createDefaultConfig,
	fitPreviewScale,
	generateLayout,
	getBackground,
	getPalette,
	hexLuminance,
	hexToRgba,
	parseDimension,
	parseSeedInput,
	randomizeConfig,
	resolveBackgroundColors,
	resolveGradientStops,
	resolveLineWidth,
	sanitizeConfig,
	serializeConfig,
} from "../utils/wallpaper-core";

const RENDER_DEBOUNCE_MS = 110;
const PREVIEW_MAX_HEIGHT = 620;
const LIGHTBOX_MAX_DIMENSION = 2048;

interface WallpaperElements {
	root: HTMLElement;
	canvas: HTMLCanvasElement;
	previewFrame: HTMLElement;
	previewMeta: HTMLElement;
	width: HTMLInputElement;
	height: HTMLInputElement;
	sizeButtons: HTMLButtonElement[];
	paletteButtons: HTMLButtonElement[];
	customPaletteRow: HTMLElement;
	customStart: HTMLInputElement;
	customEnd: HTMLInputElement;
	backgroundButtons: HTMLButtonElement[];
	customBackgroundRow: HTMLElement;
	customBackground: HTMLInputElement;
	directionButtons: HTMLButtonElement[];
	densityButtons: HTMLButtonElement[];
	weightButtons: HTMLButtonElement[];
	minSize: HTMLInputElement;
	maxSize: HTMLInputElement;
	minSizeValue: HTMLElement;
	maxSizeValue: HTMLElement;
	seedInput: HTMLInputElement;
	glowToggle: HTMLInputElement;
	particlesToggle: HTMLInputElement;
	randomBtn: HTMLButtonElement;
	resetBtn: HTMLButtonElement;
	downloadPngBtn: HTMLButtonElement;
	downloadWebpBtn: HTMLButtonElement;
	openLightboxBtn: HTMLButtonElement;
	lightbox: HTMLElement;
	lightboxCanvas: HTMLCanvasElement;
	lightboxCloseBtn: HTMLButtonElement;
	toast: HTMLElement;
}

interface ActiveMount {
	root: HTMLElement;
	cleanup: () => void;
}

let activeMount: ActiveMount | null = null;

/** Path2D 缓存：每种图标只解析一次 SVG path 字符串 */
const path2dCache = new Map<number, Path2D[]>();

function getIconPaths(iconIndex: number): Path2D[] {
	const icon = WALLPAPER_ICONS[iconIndex];
	if (!icon) return [];
	const cached = path2dCache.get(iconIndex);
	if (cached) return cached;
	const paths = icon.paths.map((d) => new Path2D(d));
	path2dCache.set(iconIndex, paths);
	return paths;
}

function requireEl<T extends HTMLElement>(root: HTMLElement, id: string): T {
	const el = root.querySelector<T>(`#${id}`);
	if (!el) throw new Error(`[wallpaper] 缺少元素 #${id}`);
	return el;
}

function queryAll<T extends HTMLElement>(
	root: HTMLElement,
	selector: string,
): T[] {
	return Array.from(root.querySelectorAll<T>(selector));
}

function readElements(root: HTMLElement): WallpaperElements {
	return {
		root,
		canvas: requireEl<HTMLCanvasElement>(root, "wp-canvas"),
		previewFrame: requireEl<HTMLElement>(root, "wp-preview-frame"),
		previewMeta: requireEl<HTMLElement>(root, "wp-preview-meta"),
		width: requireEl<HTMLInputElement>(root, "wp-width"),
		height: requireEl<HTMLInputElement>(root, "wp-height"),
		sizeButtons: queryAll<HTMLButtonElement>(root, "[data-preset]"),
		paletteButtons: queryAll<HTMLButtonElement>(root, "[data-palette]"),
		customPaletteRow: requireEl<HTMLElement>(root, "wp-custom-palette"),
		customStart: requireEl<HTMLInputElement>(root, "wp-custom-start"),
		customEnd: requireEl<HTMLInputElement>(root, "wp-custom-end"),
		backgroundButtons: queryAll<HTMLButtonElement>(root, "[data-background]"),
		customBackgroundRow: requireEl<HTMLElement>(root, "wp-custom-bg-row"),
		customBackground: requireEl<HTMLInputElement>(root, "wp-custom-bg"),
		directionButtons: queryAll<HTMLButtonElement>(root, "[data-direction]"),
		densityButtons: queryAll<HTMLButtonElement>(root, "[data-density]"),
		weightButtons: queryAll<HTMLButtonElement>(root, "[data-weight-opt]"),
		minSize: requireEl<HTMLInputElement>(root, "wp-min-size"),
		maxSize: requireEl<HTMLInputElement>(root, "wp-max-size"),
		minSizeValue: requireEl<HTMLElement>(root, "wp-min-size-value"),
		maxSizeValue: requireEl<HTMLElement>(root, "wp-max-size-value"),
		seedInput: requireEl<HTMLInputElement>(root, "wp-seed"),
		glowToggle: requireEl<HTMLInputElement>(root, "wp-glow"),
		particlesToggle: requireEl<HTMLInputElement>(root, "wp-particles"),
		randomBtn: requireEl<HTMLButtonElement>(root, "wp-random"),
		resetBtn: requireEl<HTMLButtonElement>(root, "wp-reset"),
		downloadPngBtn: requireEl<HTMLButtonElement>(root, "wp-download-png"),
		downloadWebpBtn: requireEl<HTMLButtonElement>(root, "wp-download-webp"),
		openLightboxBtn: requireEl<HTMLButtonElement>(root, "wp-open-lightbox"),
		lightbox: requireEl<HTMLElement>(root, "wp-lightbox"),
		lightboxCanvas: requireEl<HTMLCanvasElement>(root, "wp-lightbox-canvas"),
		lightboxCloseBtn: requireEl<HTMLButtonElement>(root, "wp-lightbox-close"),
		toast: requireEl<HTMLElement>(root, "wp-toast"),
	};
}

/* -------------------------------- 绘制逻辑 ------------------------------- */

/**
 * 创建覆盖整张壁纸的线条渐变（在调用方当前用户坐标系下创建，坐标系即壁纸逻辑坐标）。
 * 纯单色时首尾复制为同色，Canvas 也接受多 stop。
 */
function createStrokeGradient(
	ctx: CanvasRenderingContext2D,
	config: WallpaperConfig,
	stops: string[],
): string | CanvasGradient {
	if (stops.length <= 1) return stops[0] ?? "#ffffff";
	const { width, height } = config;
	const list = stops;
	let gradient: CanvasGradient;
	if (config.direction === "vertical") {
		gradient = ctx.createLinearGradient(0, 0, 0, height);
	} else if (config.direction === "radial") {
		const cx = width / 2;
		const cy = height / 2;
		const radius = Math.hypot(width / 2, height / 2);
		gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
	} else {
		gradient = ctx.createLinearGradient(0, 0, width, 0);
	}
	const last = list.length - 1;
	list.forEach((color, index) => {
		gradient.addColorStop(index / last, color);
	});
	return gradient;
}

function drawBackground(
	ctx: CanvasRenderingContext2D,
	config: WallpaperConfig,
	stops: string[],
	bgColors: [string, string],
	light: boolean,
): void {
	const { width, height } = config;
	// 1) 底色微渐变
	const base = ctx.createLinearGradient(0, 0, width, height);
	base.addColorStop(0, bgColors[0]);
	base.addColorStop(1, bgColors[1]);
	ctx.fillStyle = base;
	ctx.fillRect(0, 0, width, height);

	// 2) 极淡的环境光晕，让深色底不死黑；浅色底用普通叠加保持柔和
	ctx.save();
	ctx.globalCompositeOperation = light ? "source-over" : "screen";
	const glowA = ctx.createRadialGradient(
		width * 0.5,
		height * 0.5,
		0,
		width * 0.5,
		height * 0.5,
		Math.max(width, height) * 0.75,
	);
	glowA.addColorStop(0, hexToRgba(stops[0] ?? "#2ee6c5", light ? 0.07 : 0.12));
	glowA.addColorStop(
		0.55,
		hexToRgba(stops[Math.floor(stops.length / 2)] ?? "#a855f7", 0.05),
	);
	glowA.addColorStop(1, hexToRgba("#000000", 0));
	ctx.fillStyle = glowA;
	ctx.fillRect(0, 0, width, height);
	ctx.restore();

	// 3) 暗角（浅色底不需要）
	if (!light) {
		const vignette = ctx.createRadialGradient(
			width / 2,
			height / 2,
			Math.min(width, height) * 0.3,
			width / 2,
			height / 2,
			Math.max(width, height) * 0.75,
		);
		vignette.addColorStop(0, "rgba(0, 0, 0, 0)");
		vignette.addColorStop(1, "rgba(0, 0, 0, 0.32)");
		ctx.fillStyle = vignette;
		ctx.fillRect(0, 0, width, height);
	}
}

function drawParticles(
	ctx: CanvasRenderingContext2D,
	config: WallpaperConfig,
	layout: WallpaperLayout,
	stops: string[],
	deviceScale: number,
): void {
	const { width, height } = config;
	for (const particle of layout.particles) {
		const color = colorAtPosition(
			stops,
			particle.x,
			particle.y,
			width,
			height,
			config.direction,
		);
		if (particle.kind === "spark") {
			const r = particle.radius;
			ctx.save();
			ctx.beginPath();
			ctx.moveTo(particle.x, particle.y - r);
			ctx.quadraticCurveTo(particle.x, particle.y, particle.x + r, particle.y);
			ctx.quadraticCurveTo(particle.x, particle.y, particle.x, particle.y + r);
			ctx.quadraticCurveTo(particle.x, particle.y, particle.x - r, particle.y);
			ctx.quadraticCurveTo(particle.x, particle.y, particle.x, particle.y - r);
			ctx.closePath();
			ctx.fillStyle = hexToRgba(color, particle.alpha);
			if (config.glow) {
				ctx.shadowColor = hexToRgba(color, particle.alpha * 0.8);
				ctx.shadowBlur = r * 2.2 * deviceScale;
			}
			ctx.fill();
			ctx.restore();
		} else {
			ctx.save();
			ctx.beginPath();
			ctx.arc(particle.x, particle.y, particle.radius, 0, Math.PI * 2);
			ctx.fillStyle = hexToRgba(color, particle.alpha);
			if (config.glow) {
				ctx.shadowColor = hexToRgba(color, particle.alpha * 0.7);
				ctx.shadowBlur = particle.radius * 2.6 * deviceScale;
			}
			ctx.fill();
			ctx.restore();
		}
	}
}

function drawIcons(
	ctx: CanvasRenderingContext2D,
	config: WallpaperConfig,
	layout: WallpaperLayout,
	stops: string[],
	deviceScale: number,
): void {
	const { width, height } = config;
	const strokeWidth = resolveLineWidth(config.lineWeight);
	const scale = ICON_VIEWBOX;
	const half = scale / 2;
	// 在逻辑全局坐标系下创建一次渐变；图标只变换 Path2D 本身、不改变 ctx 变换，
	// 这样渐变不会被图标的局部旋转 / 缩放带偏。
	const strokeStyle = createStrokeGradient(ctx, config, stops);

	for (const placement of layout.icons) {
		const paths = getIconPaths(placement.iconIndex);
		if (paths.length === 0) continue;
		const color = colorAtPosition(
			stops,
			placement.x,
			placement.y,
			width,
			height,
			config.direction,
		);
		const iconScale = placement.size / scale;
		const matrix = new DOMMatrix()
			.translateSelf(placement.x, placement.y)
			.rotateSelf(placement.rotation)
			.scaleSelf(iconScale)
			.translateSelf(-half, -half);
		const transformed = new Path2D();
		for (const path of paths) {
			transformed.addPath(path, matrix);
		}

		ctx.save();
		// 视口线宽换算成逻辑像素
		ctx.lineWidth = strokeWidth * iconScale;
		ctx.lineCap = "round";
		ctx.lineJoin = "round";
		ctx.strokeStyle = strokeStyle;
		ctx.globalAlpha = 0.95;
		if (config.glow) {
			ctx.shadowColor = hexToRgba(color, 0.8);
			// shadowBlur 不受 CTM 缩放影响（按设备像素计）
			ctx.shadowBlur = placement.size * 0.24 * deviceScale;
		}
		ctx.stroke(transformed);
		ctx.restore();
	}
}

/**
 * 把整张壁纸画到 canvas 上。
 * canvas 物理像素尺寸可以小于 config 逻辑尺寸——按 canvas.width / config.width 统一缩放。
 */
function renderWallpaper(
	canvas: HTMLCanvasElement,
	config: WallpaperConfig,
	layout: WallpaperLayout,
): void {
	const ctx = canvas.getContext("2d");
	if (!ctx) return;
	const stops = resolveGradientStops(config);
	const bgColors = resolveBackgroundColors(config);
	const light = hexLuminance(bgColors[0]) > 0.55;

	const deviceScale = canvas.width / config.width;
	ctx.save();
	ctx.setTransform(deviceScale, 0, 0, deviceScale, 0, 0);
	ctx.clearRect(0, 0, config.width, config.height);

	drawBackground(ctx, config, stops, bgColors, light);
	drawParticles(ctx, config, layout, stops, deviceScale);
	drawIcons(ctx, config, layout, stops, deviceScale);

	ctx.restore();
}

/* -------------------------------- 页面挂载 ------------------------------- */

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
		if (raw === null || raw.trim() === "") return fallback;
		// 损坏的 JSON 回退到页面默认值（fallback），字段损坏则由 sanitizeConfig 逐项容错
		return sanitizeConfig(JSON.parse(raw));
	} catch {
		return fallback;
	}
}

function toggleClass(button: HTMLButtonElement, active: boolean): void {
	button.classList.toggle("is-active", active);
	button.setAttribute("aria-pressed", String(active));
}

function setButtonGroup(
	buttons: HTMLButtonElement[],
	attr: string,
	value: string,
): void {
	for (const button of buttons) {
		toggleClass(button, button.dataset[attr] === value);
	}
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
	if (!canvas.getContext("2d")) return;

	let config: WallpaperConfig = loadInitialConfig(root);
	let layout: WallpaperLayout = generateLayout(config);
	let renderTimer: ReturnType<typeof setTimeout> | undefined;
	let toastTimer: ReturnType<typeof setTimeout> | undefined;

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
			// 隐私模式 / 存储配额已满：忽略
		}
	};

	const syncControls = (): void => {
		els.width.value = String(config.width);
		els.height.value = String(config.height);
		setButtonGroup(els.sizeButtons, "preset", config.presetId);
		setButtonGroup(els.paletteButtons, "palette", config.paletteId);
		els.customPaletteRow.hidden = config.paletteId !== "custom";
		els.customStart.value = config.customStart;
		els.customEnd.value = config.customEnd;
		setButtonGroup(els.backgroundButtons, "background", config.backgroundId);
		els.customBackgroundRow.hidden = config.backgroundId !== "custom";
		els.customBackground.value = config.customBackground;
		setButtonGroup(els.directionButtons, "direction", config.direction);
		setButtonGroup(els.densityButtons, "density", config.density);
		setButtonGroup(els.weightButtons, "weightOpt", config.lineWeight);
		els.minSize.value = String(config.minSize);
		els.maxSize.value = String(config.maxSize);
		els.minSizeValue.textContent = `${config.minSize} px`;
		els.maxSizeValue.textContent = `${config.maxSize} px`;
		els.seedInput.value = String(config.seed);
		els.glowToggle.checked = config.glow;
		els.particlesToggle.checked = config.particles;
	};

	const resizePreview = (): void => {
		const frameWidth = els.previewFrame.clientWidth || 640;
		const available = Math.max(160, frameWidth - 8);
		const scale = fitPreviewScale(
			config.width,
			config.height,
			available,
			PREVIEW_MAX_HEIGHT,
		);
		const cssWidth = Math.max(120, Math.round(config.width * scale));
		const cssHeight = Math.max(80, Math.round(config.height * scale));
		const dpr = Math.min(2, window.devicePixelRatio || 1);
		// 预览 canvas 不追求超过 1920 的物理宽度，绘制开销可控
		const pixelWidth = Math.min(1920, Math.max(32, Math.round(cssWidth * dpr)));
		const pixelHeight = Math.max(
			32,
			Math.round((pixelWidth * config.height) / config.width),
		);
		canvas.width = pixelWidth;
		canvas.height = pixelHeight;
		canvas.style.width = `${cssWidth}px`;
		canvas.style.height = `${cssHeight}px`;
	};

	const updateMeta = (): void => {
		const preset = config.presetId;
		const presetLabel =
			preset === "custom"
				? "自定义尺寸"
				: (els.sizeButtons.find((btn) => btn.dataset.preset === preset)?.dataset
						.label ?? "自定义尺寸");
		els.previewMeta.textContent = `${config.width} × ${config.height} · ${presetLabel} · ${layout.icons.length} 个图标`;
	};

	const render = (): void => {
		layout = generateLayout(config);
		resizePreview();
		renderWallpaper(canvas, config, layout);
		syncControls();
		updateMeta();
		persist();
		if (els.lightbox.classList.contains("is-open")) {
			renderLightbox();
		}
	};

	const scheduleRender = (): void => {
		els.previewMeta.textContent = "正在渲染…";
		clearTimeout(renderTimer);
		renderTimer = setTimeout(render, RENDER_DEBOUNCE_MS);
	};

	const update = (patch: Partial<WallpaperConfig>): void => {
		config = sanitizeConfig({ ...config, ...patch });
		scheduleRender();
	};

	const applySize = (width: number, height: number): void => {
		update({ width, height });
	};

	/* ---------------------------- 大图预览（灯箱） ---------------------------- */

	const renderLightbox = (): void => {
		const maxSide = Math.max(config.width, config.height);
		const ratio = Math.min(1, LIGHTBOX_MAX_DIMENSION / maxSide);
		const lbCanvas = els.lightboxCanvas;
		lbCanvas.width = Math.round(config.width * ratio);
		lbCanvas.height = Math.round(config.height * ratio);
		renderWallpaper(lbCanvas, config, layout);
	};

	const openLightbox = (): void => {
		layout = generateLayout(config);
		els.lightbox.classList.add("is-open");
		els.lightbox.setAttribute("aria-hidden", "false");
		document.body.style.overflow = "hidden";
		renderLightbox();
		els.lightboxCloseBtn.focus();
	};

	const closeLightbox = (): void => {
		if (!els.lightbox.classList.contains("is-open")) return;
		els.lightbox.classList.remove("is-open");
		els.lightbox.setAttribute("aria-hidden", "true");
		document.body.style.overflow = "";
		els.openLightboxBtn.focus();
	};

	/* ------------------------------ 事件处理 ------------------------------ */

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

	const onSizePresetClick = (event: Event): void => {
		const id = (event.currentTarget as HTMLButtonElement).dataset.preset;
		const button = els.sizeButtons.find((btn) => btn.dataset.preset === id);
		const width = Number(button?.dataset.width);
		const height = Number(button?.dataset.height);
		if (!Number.isFinite(width) || !Number.isFinite(height)) return;
		applySize(width, height);
	};

	const onPaletteClick = (event: Event): void => {
		const id = (event.currentTarget as HTMLButtonElement).dataset.palette;
		if (!id) return;
		if (id === "custom") {
			update({
				paletteId: "custom",
				customStart:
					config.paletteId === "custom"
						? config.customStart
						: (getPalette(config.paletteId).stops[0] ?? config.customStart),
				customEnd:
					config.paletteId === "custom"
						? config.customEnd
						: (getPalette(config.paletteId).stops.at(-1) ?? config.customEnd),
			});
		} else {
			update({ paletteId: id });
		}
	};

	const onCustomPalette = (): void => {
		update({
			paletteId: "custom",
			customStart: els.customStart.value,
			customEnd: els.customEnd.value,
		});
	};

	const onBackgroundClick = (event: Event): void => {
		const id = (event.currentTarget as HTMLButtonElement).dataset.background;
		if (!id) return;
		if (id === "custom") {
			update({
				backgroundId: "custom",
				customBackground:
					config.backgroundId === "custom"
						? config.customBackground
						: getBackground(config.backgroundId).colors[0],
			});
		} else {
			update({ backgroundId: id });
		}
	};

	const onCustomBackground = (): void => {
		update({
			backgroundId: "custom",
			customBackground: els.customBackground.value,
		});
	};

	const onDirectionClick = (event: Event): void => {
		const value = (event.currentTarget as HTMLButtonElement).dataset.direction;
		if (value === "horizontal" || value === "vertical" || value === "radial") {
			update({ direction: value as WallpaperDirection });
		}
	};

	const onDensityClick = (event: Event): void => {
		const value = (event.currentTarget as HTMLButtonElement).dataset.density;
		if (value === "low" || value === "medium" || value === "high") {
			update({ density: value as WallpaperDensity });
		}
	};

	const onWeightClick = (event: Event): void => {
		const value = (event.currentTarget as HTMLButtonElement).dataset.weightOpt;
		if (value === "thin" || value === "medium" || value === "thick") {
			update({ lineWeight: value as WallpaperLineWeight });
		}
	};

	const onMinSizeInput = (): void => {
		const value = Number(els.minSize.value);
		if (!Number.isFinite(value)) return;
		const nextMax = Math.max(config.maxSize, value);
		update({ minSize: value, maxSize: nextMax });
	};

	const onMaxSizeInput = (): void => {
		const value = Number(els.maxSize.value);
		if (!Number.isFinite(value)) return;
		const nextMin = Math.min(config.minSize, value);
		update({ minSize: nextMin, maxSize: value });
	};

	const onSeedChange = (): void => {
		const parsed = parseSeedInput(els.seedInput.value);
		if (parsed === null) {
			els.seedInput.value = String(config.seed);
			showToast("种子需为 0–4294967295 的整数");
			return;
		}
		if (parsed !== config.seed) update({ seed: parsed });
	};

	const onToggle = (): void => {
		update({
			glow: els.glowToggle.checked,
			particles: els.particlesToggle.checked,
		});
	};

	const onRandom = (): void => {
		config = randomizeConfig(config);
		els.seedInput.value = String(config.seed);
		scheduleRender();
		showToast(`已换一组：种子 ${config.seed}`);
	};

	const onReset = (): void => {
		config = createDefaultConfig();
		scheduleRender();
		showToast("已恢复默认设置");
	};

	const onDownload = (mime: "image/png" | "image/webp"): void => {
		const extension = mime === "image/webp" ? "webp" : "png";
		const exportCanvas = document.createElement("canvas");
		exportCanvas.width = config.width;
		exportCanvas.height = config.height;
		// 导出时按当前配置重新计算布局，确保与预览一致
		renderWallpaper(exportCanvas, config, generateLayout(config));
		els.downloadPngBtn.disabled = true;
		els.downloadWebpBtn.disabled = true;
		exportCanvas.toBlob(
			(blob) => {
				els.downloadPngBtn.disabled = false;
				els.downloadWebpBtn.disabled = false;
				if (!blob) {
					showToast("导出失败，请重试");
					return;
				}
				// 浏览器不支持 WebP 时 toBlob 会回退成 PNG
				const finalExt = blob.type === "image/png" ? "png" : extension;
				const fileName = buildFileName(config, finalExt as "png" | "webp");
				const url = URL.createObjectURL(blob);
				const link = document.createElement("a");
				link.href = url;
				link.download = fileName;
				link.rel = "noopener";
				document.body.appendChild(link);
				link.click();
				link.remove();
				setTimeout(() => URL.revokeObjectURL(url), 1500);
				showToast(`已生成 ${fileName}`);
			},
			mime,
			mime === "image/webp" ? 0.92 : undefined,
		);
	};

	const onDownloadPng = (): void => onDownload("image/png");
	const onDownloadWebp = (): void => onDownload("image/webp");

	const onPreviewClick = (): void => openLightbox();
	const onPreviewKeyDown = (event: Event): void => {
		const key = (event as KeyboardEvent).key;
		if (key === "Enter" || key === " ") {
			event.preventDefault();
			openLightbox();
		}
	};

	const onKeyDown = (event: Event): void => {
		if (
			(event as KeyboardEvent).key === "Escape" &&
			els.lightbox.classList.contains("is-open")
		) {
			closeLightbox();
		}
	};

	const onFrameResize = (): void => {
		if (!els.previewFrame.isConnected) return;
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

	listen(els.width, "change", onWidthChange);
	listen(els.height, "change", onHeightChange);
	for (const button of els.sizeButtons) {
		listen(button, "click", onSizePresetClick);
	}
	for (const button of els.paletteButtons) {
		listen(button, "click", onPaletteClick);
	}
	for (const input of [els.customStart, els.customEnd]) {
		listen(input, "input", onCustomPalette);
		listen(input, "change", onCustomPalette);
	}
	for (const button of els.backgroundButtons) {
		listen(button, "click", onBackgroundClick);
	}
	listen(els.customBackground, "input", onCustomBackground);
	listen(els.customBackground, "change", onCustomBackground);
	for (const button of els.directionButtons) {
		listen(button, "click", onDirectionClick);
	}
	for (const button of els.densityButtons) {
		listen(button, "click", onDensityClick);
	}
	for (const button of els.weightButtons) {
		listen(button, "click", onWeightClick);
	}
	listen(els.minSize, "input", onMinSizeInput);
	listen(els.maxSize, "input", onMaxSizeInput);
	listen(els.seedInput, "change", onSeedChange);
	listen(els.glowToggle, "change", onToggle);
	listen(els.particlesToggle, "change", onToggle);
	listen(els.randomBtn, "click", onRandom);
	listen(els.resetBtn, "click", onReset);
	listen(els.downloadPngBtn, "click", onDownloadPng);
	listen(els.downloadWebpBtn, "click", onDownloadWebp);
	listen(els.openLightboxBtn, "click", openLightbox);
	listen(els.previewFrame, "click", onPreviewClick);
	listen(els.previewFrame, "keydown", onPreviewKeyDown);
	listen(els.lightboxCloseBtn, "click", closeLightbox);
	listen(els.lightbox, "click", (event) => {
		if (event.target === els.lightbox) closeLightbox();
	});
	listen(document, "keydown", onKeyDown);

	let resizeObserver: ResizeObserver | null = null;
	if (typeof ResizeObserver !== "undefined") {
		let firstObserve = true;
		resizeObserver = new ResizeObserver(() => {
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
		if (els.lightbox.classList.contains("is-open")) {
			document.body.style.overflow = "";
		}
		delete els.root.dataset.ready;
		if (activeMount?.root === root) activeMount = null;
	};

	render();
	els.root.dataset.ready = "true";

	activeMount = { root, cleanup };
}

/* Swup 离开页面时清理上一页留下的监听 */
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
