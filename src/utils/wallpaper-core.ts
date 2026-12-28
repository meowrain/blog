/**
 * TG 风格封面 / 壁纸生成器的纯逻辑。
 *
 * 这里只负责数据定义、配置校验、配色 / 随机辅助、文字断行、
 * 版面计算、装饰几何、命名与导出片段等与 DOM / Canvas 无关的部分，
 * 方便 `tests/wallpaper-core.test.ts` 直接单测；绘制与交互在
 * `src/scripts/wallpaper.ts`。
 *
 * 注意：测试会用 Node 直接导入 `.ts`（类型擦除），
 * 不要使用 enum / namespace / 参数属性等不可擦除语法。
 */

export type WallpaperAlign = "left" | "center";
export type WallpaperBackgroundKind =
	| "glow"
	| "grid"
	| "dots"
	| "stripes"
	| "rings";

export interface WallpaperSizePreset {
	id: string;
	label: string;
	width: number;
	height: number;
	/** 一行说明，如「3:1 · 博客 Hero 横幅」 */
	note: string;
}

export interface WallpaperBackgroundOption {
	id: WallpaperBackgroundKind;
	label: string;
	description: string;
}

export interface WallpaperPalette {
	id: string;
	name: string;
	/** 底色三段渐变（深 → 中 → 浅），均为 #rrggbb */
	background: readonly [string, string, string];
	/** 两枚高饱和光晕主色 */
	glow: readonly [string, string];
	/** 强调色：标签药丸、底栏点缀等 */
	accent: string;
	/** 主文字色 */
	text: string;
	/** 副标题 / 底栏等次要文字色 */
	muted: string;
}

export interface WallpaperCustomColors {
	background: string;
	glow: string;
	accent: string;
}

export interface WallpaperConfig {
	title: string;
	subtitle: string;
	badge: string;
	footer: string;
	width: number;
	height: number;
	/** 命中的尺寸预设 id；自定义尺寸为 "custom" */
	presetId: string;
	/** 命中的配色预设 id；自定义配色为 "custom" */
	paletteId: string;
	customColors: WallpaperCustomColors;
	background: WallpaperBackgroundKind;
	/** emoji / 字形；为空串时不显示图标。上传的 Logo 由页面脚本单独持有 */
	icon: string;
	titleWeight: number;
	/** 字距，单位 em */
	letterSpacing: number;
	align: WallpaperAlign;
	outline: boolean;
	shadow: boolean;
	bottomBar: boolean;
	grain: boolean;
	/** 程序化背景 / 光斑的随机种子 */
	seed: number;
}

export interface TextStyle {
	fontSize: number;
	weight: number;
	letterSpacingEm: number;
}

/** 测量一段文字在当前样式下的宽度（含字距），由 Canvas 或测试替身提供 */
export type TextMeasurer = (text: string, style: TextStyle) => number;

export interface FitTitleResult {
	fontSize: number;
	lines: string[];
	lineHeight: number;
	weight: number;
	letterSpacingEm: number;
}

export interface WallpaperDecoration {
	cx: number;
	cy: number;
	radius: number;
	/** 0 或 1，对应 palette.glow 的两枚颜色 */
	colorIndex: number;
	alpha: number;
}

export interface WallpaperIconSlot {
	mode: "side" | "top" | "corner";
	x: number;
	y: number;
	size: number;
	/** 中心点，便于脚本绘制 emoji / Logo */
	cx: number;
	cy: number;
}

export interface WallpaperTextBlock {
	lines: string[];
	x: number;
	/** 文本块顶部 y 坐标 */
	top: number;
	fontSize: number;
	lineHeight: number;
	weight: number;
	letterSpacingEm: number;
	align: WallpaperAlign;
}

export interface WallpaperBadgeBlock {
	text: string;
	x: number;
	top: number;
	height: number;
	width: number;
	fontSize: number;
	paddingX: number;
	align: WallpaperAlign;
}

export interface WallpaperFooterBlock {
	text: string;
	lines: string[];
	x: number;
	top: number;
	height: number;
	fontSize: number;
	lineHeight: number;
	weight: number;
	letterSpacingEm: number;
	align: WallpaperAlign;
}

export interface WallpaperBarBlock {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface WallpaperLayout {
	width: number;
	height: number;
	padding: number;
	/** 文字可用区域（已扣除内边距、底栏、侧边图标） */
	content: { x: number; y: number; width: number; height: number };
	badge: WallpaperBadgeBlock | null;
	title: WallpaperTextBlock;
	subtitle: WallpaperTextBlock | null;
	footer: WallpaperFooterBlock | null;
	bottomBar: WallpaperBarBlock | null;
	icon: WallpaperIconSlot | null;
	decorations: WallpaperDecoration[];
}

export interface WallpaperLayoutOptions {
	/** 是否上传了自定义 Logo（与 config.icon 二选一，同时存在时 Logo 优先） */
	hasLogo?: boolean;
}

/* --------------------------------- 常量 --------------------------------- */

export const WALLPAPER_STORAGE_KEY = "meowrain.wallpaper.v1";

export const MIN_DIMENSION = 64;
export const MAX_DIMENSION = 4096;

export const SIZE_PRESETS: readonly WallpaperSizePreset[] = [
	{
		id: "hero",
		label: "博客 Hero 横幅",
		width: 2400,
		height: 800,
		note: "3:1 · Dusklight bannerCover 规范",
	},
	{
		id: "og",
		label: "OG 分享卡",
		width: 1200,
		height: 630,
		note: "1.91:1 · 社交平台分享封面",
	},
	{
		id: "desktop",
		label: "桌面壁纸",
		width: 1920,
		height: 1080,
		note: "16:9 · 桌面 / 视频封面",
	},
	{
		id: "mobile",
		label: "手机壁纸",
		width: 1440,
		height: 2560,
		note: "9:16 · 竖屏手机壁纸",
	},
	{
		id: "square",
		label: "社交方图",
		width: 1080,
		height: 1080,
		note: "1:1 · 社交平台方图",
	},
];

export const BACKGROUND_OPTIONS: readonly WallpaperBackgroundOption[] = [
	{
		id: "glow",
		label: "光晕",
		description: "深色底 + 高饱和光斑",
	},
	{
		id: "grid",
		label: "网格",
		description: "细线网格 + 透视感",
	},
	{
		id: "dots",
		label: "点阵",
		description: "规则点阵底纹",
	},
	{
		id: "stripes",
		label: "斜纹",
		description: "斜向速度线",
	},
	{
		id: "rings",
		label: "同心圆",
		description: "雷达式圆环",
	},
];

export const PALETTES: readonly WallpaperPalette[] = [
	{
		id: "violet",
		name: "蓝紫霓虹",
		background: ["#090a1a", "#11133a", "#1c1458"],
		glow: ["#4f6bff", "#b34dff"],
		accent: "#a78bfa",
		text: "#ffffff",
		muted: "#c9ccf5",
	},
	{
		id: "cyan",
		name: "青绿荧光",
		background: ["#041414", "#062a2a", "#0a3d3a"],
		glow: ["#00e5c3", "#18a4ff"],
		accent: "#5ef2d6",
		text: "#ffffff",
		muted: "#bdeee6",
	},
	{
		id: "ember",
		name: "橙红熔岩",
		background: ["#170806", "#33100b", "#521a0c"],
		glow: ["#ff5a1f", "#ff2d7a"],
		accent: "#ffb347",
		text: "#fff7f0",
		muted: "#ffd3ba",
	},
	{
		id: "sakura",
		name: "粉紫晚霞",
		background: ["#160814", "#3a1030", "#521444"],
		glow: ["#ff4fb8", "#7b5cff"],
		accent: "#ff9bd2",
		text: "#ffffff",
		muted: "#f6c7e8",
	},
	{
		id: "ocean",
		name: "深蓝极光",
		background: ["#04101f", "#082340", "#0c335c"],
		glow: ["#2f8fff", "#00d4ff"],
		accent: "#66d9ff",
		text: "#ffffff",
		muted: "#b8dcf5",
	},
	{
		id: "lime",
		name: "黄绿电光",
		background: ["#0c1404", "#1b2b08", "#283d0c"],
		glow: ["#a3f019", "#22d3a5"],
		accent: "#d4ff5e",
		text: "#f9ffe8",
		muted: "#d3e8a8",
	},
];

export const ICON_PRESETS: readonly string[] = [
	"🌌",
	"✨",
	"⚡",
	"🔥",
	"🚀",
	"💻",
	"🧠",
	"🎧",
	"📷",
	"🌸",
	"🐱",
	"★",
];

export const WEIGHT_OPTIONS: readonly number[] = [500, 700, 800, 900];

const DEFAULT_PALETTE_ID = "violet";
const HEX_COLOR_RE = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

/* ------------------------------ 颜色与配置 ------------------------------ */

export function isHexColor(value: unknown): value is string {
	return typeof value === "string" && HEX_COLOR_RE.test(value.trim());
}

/** 归一化 #rgb / #rrggbb 为小写 #rrggbb；非法返回 null */
export function normalizeHex(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const match = HEX_COLOR_RE.exec(value.trim());
	if (!match) return null;
	const body = match[1].toLowerCase();
	if (body.length === 6) return `#${body}`;
	return `#${body[0]}${body[0]}${body[1]}${body[1]}${body[2]}${body[2]}`;
}

function hexToRgb(hex: string): [number, number, number] {
	const normalized = normalizeHex(hex) ?? "#000000";
	return [
		Number.parseInt(normalized.slice(1, 3), 16),
		Number.parseInt(normalized.slice(3, 5), 16),
		Number.parseInt(normalized.slice(5, 7), 16),
	];
}

function rgbToHex(r: number, g: number, b: number): string {
	const toHex = (value: number) =>
		Math.round(Math.max(0, Math.min(255, value)))
			.toString(16)
			.padStart(2, "0");
	return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/** 按比例混合两种颜色，t=0 返回 a，t=1 返回 b */
export function mixHex(a: string, b: string, t: number): string {
	const ratio = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 0));
	const [ar, ag, ab] = hexToRgb(a);
	const [br, bg, bb] = hexToRgb(b);
	return rgbToHex(
		ar + (br - ar) * ratio,
		ag + (bg - ag) * ratio,
		ab + (bb - ab) * ratio,
	);
}

/** 把 #rrggbb 转成带透明度的 rgba() 字符串，便于 Canvas 渐变使用 */
export function hexToRgba(hex: string, alpha: number): string {
	const normalized = normalizeHex(hex) ?? "#000000";
	const r = Number.parseInt(normalized.slice(1, 3), 16);
	const g = Number.parseInt(normalized.slice(3, 5), 16);
	const b = Number.parseInt(normalized.slice(5, 7), 16);
	const safeAlpha = Math.max(
		0,
		Math.min(1, Number.isFinite(alpha) ? alpha : 0),
	);
	return `rgba(${r}, ${g}, ${b}, ${safeAlpha.toFixed(3)})`;
}

/** sRGB 相对亮度，0（黑）~ 1（白） */
export function hexLuminance(hex: string): number {
	const [r, g, b] = hexToRgb(hex).map((channel) => {
		const value = channel / 255;
		return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function clampNumber(
	value: unknown,
	min: number,
	max: number,
	fallback: number,
): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
	return Math.max(min, Math.min(max, value));
}

function clampInt(
	value: unknown,
	min: number,
	max: number,
	fallback: number,
): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
	return Math.round(Math.max(min, Math.min(max, value)));
}

function cleanString(
	value: unknown,
	fallback: string,
	maxLength: number,
): string {
	if (typeof value !== "string") return fallback;
	const trimmed = value.replace(/\r\n?/g, "\n").trim();
	if (trimmed.length <= maxLength) return trimmed;
	return trimmed.slice(0, maxLength);
}

function pickString<T extends string>(
	value: unknown,
	allowed: readonly T[],
	fallback: T,
): T {
	return typeof value === "string" &&
		(allowed as readonly string[]).includes(value)
		? (value as T)
		: fallback;
}

function boolOr(value: unknown, fallback: boolean): boolean {
	return typeof value === "boolean" ? value : fallback;
}

export function getPalette(id: string): WallpaperPalette {
	return (
		PALETTES.find((palette) => palette.id === id) ??
		(PALETTES[0] as WallpaperPalette)
	);
}

export function findPresetBySize(
	width: number,
	height: number,
): WallpaperSizePreset | null {
	return (
		SIZE_PRESETS.find(
			(preset) => preset.width === width && preset.height === height,
		) ?? null
	);
}

export function resolvePresetId(width: number, height: number): string {
	return findPresetBySize(width, height)?.id ?? "custom";
}

export function createDefaultConfig(): WallpaperConfig {
	const palette = getPalette(DEFAULT_PALETTE_ID);
	const size = SIZE_PRESETS[0] as WallpaperSizePreset;
	return {
		title: "MeowRain 的技术博客",
		subtitle: "记录学习、代码与折腾的日常",
		badge: "★ 全站推荐",
		footer: "meowrain.cn · 2026",
		width: size.width,
		height: size.height,
		presetId: size.id,
		paletteId: palette.id,
		customColors: {
			background: palette.background[1],
			glow: palette.glow[0],
			accent: palette.accent,
		},
		background: "glow",
		icon: "🌌",
		titleWeight: 900,
		letterSpacing: 0,
		align: "left",
		outline: false,
		shadow: true,
		bottomBar: true,
		grain: true,
		seed: 20260101,
	};
}

/** 容错校验：任何字段坏了都回退到默认值，绝不抛错 */
export function sanitizeConfig(input: unknown): WallpaperConfig {
	const defaults = createDefaultConfig();
	if (typeof input !== "object" || input === null || Array.isArray(input)) {
		return defaults;
	}
	const record = input as Record<string, unknown>;

	const width = clampInt(
		record.width,
		MIN_DIMENSION,
		MAX_DIMENSION,
		defaults.width,
	);
	const height = clampInt(
		record.height,
		MIN_DIMENSION,
		MAX_DIMENSION,
		defaults.height,
	);

	const paletteIds = PALETTES.map((palette) => palette.id);
	const rawPaletteId =
		typeof record.paletteId === "string" && record.paletteId === "custom"
			? "custom"
			: pickString(record.paletteId, paletteIds, defaults.paletteId);
	const fallbackPalette = getPalette(
		rawPaletteId === "custom" ? DEFAULT_PALETTE_ID : rawPaletteId,
	);

	const rawColors =
		typeof record.customColors === "object" && record.customColors !== null
			? (record.customColors as Record<string, unknown>)
			: {};
	const customColors: WallpaperCustomColors = {
		background:
			normalizeHex(rawColors.background) ??
			normalizeHex(defaults.customColors.background) ??
			fallbackPalette.background[1],
		glow:
			normalizeHex(rawColors.glow) ??
			normalizeHex(defaults.customColors.glow) ??
			fallbackPalette.glow[0],
		accent:
			normalizeHex(rawColors.accent) ??
			normalizeHex(defaults.customColors.accent) ??
			fallbackPalette.accent,
	};

	const backgroundIds = BACKGROUND_OPTIONS.map((option) => option.id);
	const iconRaw =
		typeof record.icon === "string" ? record.icon.trim() : defaults.icon;
	const icon = Array.from(iconRaw).slice(0, 8).join("");

	const rawSeed = record.seed;
	const seed =
		typeof rawSeed === "number" && Number.isFinite(rawSeed)
			? Math.floor(rawSeed) >>> 0
			: defaults.seed;

	return {
		title: cleanString(record.title, defaults.title, 80),
		subtitle: cleanString(record.subtitle, defaults.subtitle, 120),
		badge: cleanString(record.badge, defaults.badge, 24),
		footer: cleanString(record.footer, defaults.footer, 60),
		width,
		height,
		presetId: resolvePresetId(width, height),
		paletteId: rawPaletteId,
		customColors,
		background: pickString(
			record.background,
			backgroundIds,
			defaults.background,
		),
		icon,
		titleWeight: Math.round(
			clampNumber(record.titleWeight, 100, 900, defaults.titleWeight),
		),
		letterSpacing: clampNumber(
			record.letterSpacing,
			-0.05,
			0.25,
			defaults.letterSpacing,
		),
		align: pickString(
			record.align,
			["left", "center"] as const,
			defaults.align,
		),
		outline: boolOr(record.outline, defaults.outline),
		shadow: boolOr(record.shadow, defaults.shadow),
		bottomBar: boolOr(record.bottomBar, defaults.bottomBar),
		grain: boolOr(record.grain, defaults.grain),
		seed,
	};
}

/** 解析 localStorage 里存的 JSON；空值 / 损坏一律回退默认 */
export function parseConfig(raw: string | null | undefined): WallpaperConfig {
	if (typeof raw !== "string" || raw.trim() === "")
		return createDefaultConfig();
	try {
		return sanitizeConfig(JSON.parse(raw) as unknown);
	} catch {
		return createDefaultConfig();
	}
}

export function serializeConfig(config: WallpaperConfig): string {
	return JSON.stringify(sanitizeConfig(config));
}

/** 解析自定义配色，生成完整调色板（含自动推导的渐变 / 文字色） */
export function resolvePalette(
	config: Pick<WallpaperConfig, "paletteId" | "customColors">,
): WallpaperPalette {
	if (config.paletteId !== "custom") return getPalette(config.paletteId);

	const fallback = getPalette(DEFAULT_PALETTE_ID);
	const background =
		normalizeHex(config.customColors?.background) ?? fallback.background[1];
	const glow = normalizeHex(config.customColors?.glow) ?? fallback.glow[0];
	const accent = normalizeHex(config.customColors?.accent) ?? fallback.accent;
	const text = hexLuminance(background) > 0.55 ? "#0b0b12" : "#ffffff";
	return {
		id: "custom",
		name: "自定义",
		background: [
			background,
			mixHex(background, glow, 0.14),
			mixHex(background, glow, 0.28),
		],
		glow: [glow, mixHex(glow, accent, 0.5)],
		accent,
		text,
		muted: mixHex(text, background, 0.25),
	};
}

/* ------------------------------ 随机与分组 ------------------------------ */

/** mulberry32：可复现的伪随机数生成器，返回 [0, 1) */
export function createSeededRandom(seed: number): () => number {
	let state = Math.floor(seed) >>> 0 || 0x9e3779b9;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function pickExcept<T extends string>(
	options: readonly T[],
	current: T,
	random: () => number,
): T {
	const pool =
		options.length > 1 ? options.filter((item) => item !== current) : options;
	const index = Math.min(pool.length - 1, Math.floor(random() * pool.length));
	return pool[Math.max(0, index)] as T;
}

/** 随机换一套配色（当前配色的不同预设优先，避免点了没变化） */
export function randomizeColors(
	config: WallpaperConfig,
	random: () => number = Math.random,
): WallpaperConfig {
	const paletteIds = PALETTES.map((palette) => palette.id);
	const current = config.paletteId === "custom" ? "" : config.paletteId;
	const next = pickExcept(
		paletteIds,
		current as (typeof paletteIds)[number],
		random,
	);
	return sanitizeConfig({
		...config,
		paletteId: next,
		seed: randomSeed(random),
	});
}

/** 随机换一套版面（背景纹理、对齐、字重、字距、描边 / 阴影 / 底栏 / 颗粒、光斑种子） */
export function randomizeLayout(
	config: WallpaperConfig,
	random: () => number = Math.random,
): WallpaperConfig {
	const backgroundIds = BACKGROUND_OPTIONS.map((option) => option.id);
	const weights = [700, 800, 900] as const;
	const spacings = [0, 0.02, 0.04] as const;
	const nextBackground = pickExcept(backgroundIds, config.background, random);
	const nextAlign = pickExcept(
		["left", "center"] as const,
		config.align,
		random,
	);
	const nextWeight =
		weights[
			Math.min(weights.length - 1, Math.floor(random() * weights.length))
		] ?? 900;
	const nextSpacing =
		spacings[
			Math.min(spacings.length - 1, Math.floor(random() * spacings.length))
		] ?? 0;
	return sanitizeConfig({
		...config,
		background: nextBackground,
		align: nextAlign,
		titleWeight: nextWeight,
		letterSpacing: nextSpacing,
		outline: random() < 0.4,
		shadow: random() < 0.8,
		bottomBar: random() < 0.75,
		grain: random() < 0.6,
		seed: randomSeed(random),
	});
}

function randomSeed(random: () => number): number {
	const value = random();
	return Math.floor((Number.isFinite(value) ? value : 0) * 0xffffffff) >>> 0;
}

/* --------------------------------- 文字 --------------------------------- */

const NO_LINE_START = /[，。、；：！？）》】」』”’!?,.;:)\]}%…—]/;
const NO_LINE_END = /[（《【「『“‘(\[{]/;
const LATIN_WORD_RE = /[A-Za-z0-9_@#&+.'/-]/;

function charWeight(char: string): number {
	const code = char.codePointAt(0) ?? 0x3000;
	if (/\s/.test(char)) return 0.35;
	if (code <= 0xff) return 0.58;
	return 1;
}

/**
 * 不依赖 Canvas 的粗略文字宽度估算（单位：em）。
 * 仅用于测试替身与极端兜底；正常渲染用 canvas measureText。
 */
export function estimateTextWidth(text: string, style: TextStyle): number {
	let em = 0;
	for (const char of text) em += charWeight(char);
	return (
		em * style.fontSize +
		Math.max(0, [...text].length - 1) * style.letterSpacingEm * style.fontSize
	);
}

function hasCjk(text: string): boolean {
	return /[\u2e80-\u9fff\u3000-\u303f\uf900-\ufaff\uff00-\uffef]/.test(text);
}

/** 把一段按分隔符断开的片段拆成可断行单元：中文逐字、英文按单词、空格独立 */
function splitUnits(segment: string): string[] {
	const units: string[] = [];
	let word = "";
	for (const char of segment) {
		if (/\s/.test(char)) {
			if (word) {
				units.push(word);
				word = "";
			}
			units.push(char);
		} else if (hasCjk(char)) {
			if (word) {
				units.push(word);
				word = "";
			}
			units.push(char);
		} else if (LATIN_WORD_RE.test(char)) {
			word += char;
		} else {
			if (word) {
				units.push(word);
				word = "";
			}
			units.push(char);
		}
	}
	if (word) units.push(word);
	return units;
}

/**
 * 把标题断成不超过 maxWidth 的多行。
 *
 * - 先按用户输入的换行符（\\n 或字面量 /）切开；
 * - 每段再按中文逐字 / 英文单词拆成单元贪心排布；
 * - 避免行首出现收尾标点（把上一行最后一个字一起带下来）；
 * - 单个超长英文单词放不下时按字符硬拆；
 * - 没有任何空格 / 标点的超长中文串在部分浏览器里不会主动断行，这里逐字硬拆兜底。
 */
export function wrapText(
	text: string,
	style: TextStyle,
	maxWidth: number,
	measure: TextMeasurer,
): string[] {
	const normalized = text.replace(/\r\n?/g, "\n").trim();
	if (!normalized) return [];
	const limit = Math.max(1, maxWidth);
	const paragraphs = normalized
		.split(/\n|\s*\/\s*/)
		.map((part) => part.trim())
		.filter((part) => part !== "");

	const lines: string[] = [];

	for (const paragraph of paragraphs) {
		if (!paragraph) {
			lines.push("");
			continue;
		}
		const units: string[] = [];
		for (const segment of paragraph.split(/(\s+)/)) {
			if (!segment) continue;
			for (const unit of splitUnits(segment)) units.push(unit);
		}

		let current = "";
		const pushLine = () => {
			const trimmed = current.replace(/\s+$/g, "");
			if (trimmed) lines.push(trimmed);
			current = "";
		};

		for (const rawUnit of units) {
			const unit = rawUnit;
			if (!current && /^\s+$/.test(unit)) continue;
			const candidate = current + unit;
			if (measure(candidate, style) <= limit) {
				current = candidate;
				continue;
			}
			if (!current) {
				// 单个单元本身就超宽：中文逐字、英文按字符硬拆
				const chars = [...unit];
				let chunk = "";
				for (const char of chars) {
					if (chunk && measure(chunk + char, style) > limit) {
						lines.push(chunk);
						chunk = char;
					} else {
						chunk += char;
					}
				}
				current = chunk;
				continue;
			}
			// 换行前处理避头标点：把上一行最后一个单元一起挪到下一行
			if (NO_LINE_START.test(unit)) {
				const chars = [...current];
				const tail = chars.pop() ?? "";
				if (tail && !NO_LINE_END.test(tail) && chars.length > 0) {
					const head = chars.join("").replace(/\s+$/g, "");
					if (head) lines.push(head);
					const moved = tail + unit;
					if (measure(moved, style) <= limit) {
						current = moved;
					} else {
						lines.push(...hardSplit(moved, style, limit, measure));
						current = "";
					}
					continue;
				}
			}
			if (/^\s+$/.test(unit)) {
				pushLine();
				continue;
			}
			pushLine();
			current = unit;
		}
		if (current.trim()) pushLine();
	}

	return lines;
}

function hardSplit(
	text: string,
	style: TextStyle,
	limit: number,
	measure: TextMeasurer,
): string[] {
	const result: string[] = [];
	let chunk = "";
	for (const char of text) {
		if (chunk && measure(chunk + char, style) > limit) {
			result.push(chunk);
			chunk = char;
		} else {
			chunk += char;
		}
	}
	if (chunk) result.push(chunk);
	return result;
}

const TITLE_LINE_HEIGHT = 1.12;

/**
 * 为标题选择字号并断行：在不超过 maxWidth × maxHeight、且行数不超过
 * maxLines 的前提下尽量取大字号；放不下时一路缩小到可读下限。
 */
export function fitTitle(
	text: string,
	options: {
		maxWidth: number;
		maxHeight: number;
		maxLines: number;
		weight: number;
		letterSpacingEm: number;
		measure: TextMeasurer;
		minFontSize?: number;
	},
): FitTitleResult {
	const trimmed = (text || "").trim();
	const minFontSize = options.minFontSize ?? 24;
	const maxLines = Math.max(1, options.maxLines);
	const baseStyle: TextStyle = {
		fontSize: 100,
		weight: options.weight,
		letterSpacingEm: options.letterSpacingEm,
	};
	const glyphRatio = (() => {
		const width = options.measure("国", baseStyle);
		const height = options.measure("Ag", baseStyle);
		const ratio = Math.max(width, height) / 100;
		return Number.isFinite(ratio) && ratio > 0.2 ? ratio : 1;
	})();

	if (!trimmed) {
		const fontSize = Math.min(
			96,
			Math.floor(options.maxHeight / (TITLE_LINE_HEIGHT * 2)) || 48,
		);
		return {
			fontSize,
			lines: [],
			lineHeight: Math.round(fontSize * TITLE_LINE_HEIGHT),
			weight: options.weight,
			letterSpacingEm: options.letterSpacingEm,
		};
	}

	// 字号上限：按可用高度的 1 / 2 且不超过宽度能放下一行的高度估算
	const heightCap = Math.floor(options.maxHeight / (TITLE_LINE_HEIGHT * 1.6));
	const widthCap = Math.floor(options.maxWidth / Math.max(glyphRatio, 1.2));
	const startSize = Math.max(minFontSize, Math.min(400, heightCap, widthCap));

	let chosen: FitTitleResult | null = null;
	for (let size = startSize; size >= minFontSize; size -= 2) {
		const style: TextStyle = {
			fontSize: size,
			weight: options.weight,
			letterSpacingEm: options.letterSpacingEm,
		};
		const lines = wrapText(trimmed, style, options.maxWidth, options.measure);
		const lineHeight = size * TITLE_LINE_HEIGHT;
		const totalHeight = lines.length * lineHeight;
		if (lines.length <= maxLines && totalHeight <= options.maxHeight + 0.5) {
			chosen = {
				fontSize: size,
				lines,
				lineHeight,
				weight: options.weight,
				letterSpacingEm: options.letterSpacingEm,
			};
			break;
		}
	}

	if (!chosen) {
		const style: TextStyle = {
			fontSize: minFontSize,
			weight: options.weight,
			letterSpacingEm: options.letterSpacingEm,
		};
		let lines = wrapText(trimmed, style, options.maxWidth, options.measure);
		if (lines.length > maxLines) {
			const kept = lines.slice(0, maxLines);
			const last = kept[maxLines - 1] ?? "";
			kept[maxLines - 1] = `${last}…`;
			lines = kept;
		}
		chosen = {
			fontSize: minFontSize,
			lines,
			lineHeight: minFontSize * TITLE_LINE_HEIGHT,
			weight: options.weight,
			letterSpacingEm: options.letterSpacingEm,
		};
	}

	void TITLE_LINE_HEIGHT;
	return chosen;
}

/* ------------------------------ 装饰与光斑 ------------------------------ */

/** 按固定种子生成 3 枚光斑，位置/大小/透明度都在画布内且带一定随机性 */
export function generateDecorations(
	seed: number,
	width: number,
	height: number,
	count = 3,
): WallpaperDecoration[] {
	const random = createSeededRandom(seed);
	const minSide = Math.min(width, height);
	const decorations: WallpaperDecoration[] = [];
	for (let index = 0; index < count; index += 1) {
		const anchor = index === 0 ? 0.78 : index === 1 ? 0.18 : 0.55;
		const cx = width * (anchor + (random() - 0.5) * 0.22);
		const cy =
			height *
			(index === 0
				? 0.22 + random() * 0.18
				: index === 1
					? 0.72 + random() * 0.16
					: 0.35 + random() * 0.3);
		const radius =
			minSide * (index === 0 ? 0.36 : 0.22) * (0.82 + random() * 0.36);
		decorations.push({
			cx,
			cy,
			radius,
			colorIndex: index % 2,
			alpha: index === 0 ? 0.55 : 0.36 + random() * 0.12,
		});
	}
	return decorations;
}

/* --------------------------------- 版面 --------------------------------- */

interface ResolvedMetrics {
	padding: number;
	footerHeight: number;
	contentTop: number;
	contentBottom: number;
	contentLeft: number;
	contentWidth: number;
	badgeHeight: number;
	gapBadge: number;
	gapTitleSubtitle: number;
	gapSubtitleFooter: number;
	icon: WallpaperIconSlot | null;
}

function slotForIcon(
	config: Pick<WallpaperConfig, "align" | "width" | "height" | "icon">,
	options: WallpaperLayoutOptions,
): WallpaperIconSlot | null {
	const hasIcon = Boolean(config.icon) || Boolean(options.hasLogo);
	if (!hasIcon) return null;
	const { width, height } = config;
	const minSide = Math.min(width, height);
	const ratio = width / height;

	// 竖屏 / 近方图：图标放在标题上方居中
	if (ratio <= 1.2) {
		const size = Math.round(minSide * 0.28);
		return {
			mode: "top",
			x: Math.round((width - size) / 2),
			y: Math.round(height * 0.14),
			size,
			cx: Math.round(width / 2),
			cy: Math.round(height * 0.14 + size / 2),
		};
	}

	const size = Math.round(minSide * 0.56);
	if (config.align === "left") {
		const margin = Math.round(width * 0.06);
		const x = width - size - margin;
		const y = Math.round((height - size) / 2);
		return {
			mode: "corner",
			x,
			y,
			size,
			cx: x + Math.round(size / 2),
			cy: y + Math.round(size / 2),
		};
	}
	// 居中排版时图标放在右上角，避免压住居中大字
	const margin = Math.round(minSide * 0.06);
	const cornerSize = Math.round(minSide * 0.32);
	const x = width - cornerSize - margin;
	const y = margin;
	return {
		mode: "corner",
		x,
		y,
		size: cornerSize,
		cx: x + Math.round(cornerSize / 2),
		cy: y + Math.round(cornerSize / 2),
	};
}

function resolveMetrics(
	config: WallpaperConfig,
	options: WallpaperLayoutOptions,
): ResolvedMetrics {
	const { width, height } = config;
	const minSide = Math.min(width, height);
	const padding = Math.round(Math.max(24, minSide * 0.075));
	const footerHeight = Math.round(minSide * 0.036);
	const bottomBarHeight = config.bottomBar
		? Math.round(Math.max(10, minSide * 0.022))
		: 0;
	let contentTop = padding + Math.round(minSide * 0.01);
	const contentBottom =
		height -
		padding -
		bottomBarHeight -
		(config.footer.trim() ? footerHeight + Math.round(minSide * 0.02) : 0);

	const icon = slotForIcon(config, options);
	const contentLeft = padding;
	let contentRight = width - padding;
	if (icon && icon.mode === "corner" && config.align === "left") {
		contentRight = Math.max(
			contentLeft + 80,
			icon.x - Math.round(minSide * 0.045),
		);
	}
	if (icon && icon.mode === "top") {
		contentTop = Math.max(
			contentTop,
			icon.y + icon.size + Math.round(minSide * 0.03),
		);
	}
	const contentWidth = Math.max(60, contentRight - contentLeft);
	return {
		padding,
		footerHeight,
		contentTop,
		contentBottom,
		contentLeft,
		contentWidth,
		badgeHeight: Math.round(Math.max(28, minSide * 0.052)),
		gapBadge: Math.round(minSide * 0.032),
		gapTitleSubtitle: Math.round(minSide * 0.036),
		gapSubtitleFooter: Math.round(minSide * 0.04),
		icon,
	};
}

function subtitleStyle(fontSize: number): TextStyle {
	return {
		fontSize,
		weight: 500,
		letterSpacingEm: 0.02,
	};
}

export function computeLayout(
	config: WallpaperConfig,
	measure: TextMeasurer,
	options: WallpaperLayoutOptions = {},
): WallpaperLayout {
	const { width, height } = config;
	const metrics = resolveMetrics(config, options);
	const align = config.align;
	const textX = metrics.contentLeft;
	const minSide = Math.min(width, height);
	const maxTextWidth = metrics.contentWidth;
	const blockWidth = maxTextWidth;

	const badgeText = config.badge.trim();
	const badge: WallpaperBadgeBlock | null = badgeText
		? {
				text: badgeText,
				x: textX,
				top: metrics.contentTop,
				height: metrics.badgeHeight,
				width: Math.min(
					blockWidth,
					measure(badgeText, {
						fontSize: Math.round(metrics.badgeHeight * 0.42),
						weight: 700,
						letterSpacingEm: 0.04,
					}) +
						metrics.badgeHeight * 1.3,
				),
				fontSize: Math.round(metrics.badgeHeight * 0.42),
				paddingX: Math.round(metrics.badgeHeight * 0.65),
				align,
			}
		: null;

	const cursorY =
		metrics.contentTop + (badge ? metrics.badgeHeight + metrics.gapBadge : 0);
	const subtitleText = config.subtitle.trim();
	let subtitleFontSize = Math.round(minSide * 0.045);
	let subtitleLines: string[] = [];
	let subtitleLineHeight = 0;

	// 先给标题留出估算空间，副标题按剩余高度与宽度自适应
	const footerFontSize = Math.round(metrics.footerHeight * 0.72);
	const footerLines = wrapText(
		config.footer,
		{ fontSize: footerFontSize, weight: 500, letterSpacingEm: 0.02 },
		blockWidth,
		measure,
	);
	const footerBlock: WallpaperFooterBlock | null =
		footerLines.length > 0
			? {
					text: config.footer.trim(),
					lines: footerLines,
					x: textX,
					top:
						height -
						metrics.padding -
						(config.bottomBar ? Math.round(Math.max(10, minSide * 0.022)) : 0) -
						metrics.footerHeight,
					height: metrics.footerHeight,
					fontSize: footerFontSize,
					lineHeight: Math.round(footerFontSize * 1.25),
					weight: 500,
					letterSpacingEm: 0.02,
					align,
				}
			: null;

	const footerTop = footerBlock
		? footerBlock.top - metrics.gapSubtitleFooter
		: height -
			metrics.padding -
			(config.bottomBar ? Math.round(Math.max(10, minSide * 0.022)) : 0);

	if (subtitleText) {
		const maxSubtitleLines = width >= height ? 2 : 3;
		for (let attempt = 0; attempt < 3; attempt += 1) {
			subtitleLines = wrapText(
				subtitleText,
				subtitleStyle(subtitleFontSize),
				blockWidth,
				measure,
			);
			subtitleLineHeight = Math.round(subtitleFontSize * 1.35);
			const subtitleHeight = subtitleLines.length * subtitleLineHeight;
			const remaining =
				footerTop - metrics.gapTitleSubtitle - cursorY - subtitleHeight;
			if (remaining >= minSide * 0.16 || subtitleFontSize <= 18) break;
			subtitleFontSize = Math.max(18, Math.round(subtitleFontSize * 0.8));
		}
	}

	const subtitleHeight = subtitleLines.length * subtitleLineHeight;
	const titleBottomLimit =
		footerTop -
		(subtitleLines.length > 0 ? metrics.gapTitleSubtitle + subtitleHeight : 0);
	const titleMaxHeight = Math.max(60, titleBottomLimit - cursorY);
	const titleMaxLines = width >= height ? 2 : 4;
	const fit = fitTitle(config.title, {
		maxWidth: blockWidth,
		maxHeight: titleMaxHeight,
		maxLines: titleMaxLines,
		weight: config.titleWeight,
		letterSpacingEm: config.letterSpacing,
		measure,
		minFontSize: Math.max(20, Math.round(minSide * 0.028)),
	});

	const titleBlockHeight = fit.lines.length * fit.lineHeight;
	// 内容整体在竖直方向稍偏上 / 居中：剩余空间在标题块前分一半
	const blockTotal =
		titleBlockHeight +
		(subtitleLines.length > 0 ? metrics.gapTitleSubtitle + subtitleHeight : 0);
	const available = footerTop - cursorY;
	const slack = Math.max(0, available - blockTotal);
	const titleTop =
		cursorY +
		(align === "center" ? slack * 0.38 : Math.min(slack * 0.32, minSide * 0.1));

	const title: WallpaperTextBlock = {
		lines: fit.lines,
		x: textX,
		top: Math.round(titleTop),
		fontSize: fit.fontSize,
		lineHeight: fit.lineHeight,
		weight: fit.weight,
		letterSpacingEm: fit.letterSpacingEm,
		align,
	};

	let subtitle: WallpaperTextBlock | null = null;
	if (subtitleLines.length > 0) {
		subtitle = {
			lines: subtitleLines,
			x: textX,
			top: Math.round(titleTop + titleBlockHeight + metrics.gapTitleSubtitle),
			fontSize: subtitleFontSize,
			lineHeight: subtitleLineHeight,
			weight: 500,
			letterSpacingEm: 0.02,
			align,
		};
	}

	const bottomBar: WallpaperBarBlock | null = config.bottomBar
		? {
				x: 0,
				y: height - Math.round(Math.max(10, minSide * 0.022)),
				width,
				height: Math.round(Math.max(10, minSide * 0.022)),
			}
		: null;

	return {
		width,
		height,
		padding: metrics.padding,
		content: {
			x: textX,
			y: metrics.contentTop,
			width: maxTextWidth,
			height: Math.max(0, metrics.contentBottom - metrics.contentTop),
		},
		badge,
		title,
		subtitle,
		footer: footerBlock,
		bottomBar,
		icon: metrics.icon,
		decorations: generateDecorations(config.seed, width, height),
	};
}

/** 计算某行文本的左起点（居中排版时在可用宽度内水平居中） */
export function alignedTextX(
	align: WallpaperAlign,
	x: number,
	width: number,
	textWidth: number,
): number {
	return align === "center" ? x + (width - textWidth) / 2 : x;
}

/* ---------------------------- 装饰几何（背景） ---------------------------- */

export interface GridLineGeometry {
	x1: number;
	y1: number;
	x2: number;
	y2: number;
}

export function buildGridLines(
	width: number,
	height: number,
	step = 64,
): { vertical: GridLineGeometry[]; horizontal: GridLineGeometry[] } {
	const safeStep = Math.max(16, Math.round(step));
	const vertical: GridLineGeometry[] = [];
	for (let x = 0; x <= width; x += safeStep) {
		vertical.push({ x1: x, y1: 0, x2: x, y2: height });
	}
	const horizontal: GridLineGeometry[] = [];
	for (let y = 0; y <= height; y += safeStep) {
		horizontal.push({ x1: 0, y1: y, x2: width, y2: y });
	}
	return { vertical, horizontal };
}

export function buildDotGrid(
	width: number,
	height: number,
	step = 56,
): Array<{ x: number; y: number }> {
	const safeStep = Math.max(16, Math.round(step));
	const dots: Array<{ x: number; y: number }> = [];
	const offsetX = (width % safeStep) / 2;
	const offsetY = (height % safeStep) / 2;
	for (let y = offsetY; y <= height; y += safeStep) {
		for (let x = offsetX; x <= width; x += safeStep) {
			dots.push({ x: Math.round(x), y: Math.round(y) });
		}
	}
	return dots;
}

/* ------------------------------ 命名与导出 ------------------------------ */

/** 把标题转成适合文件名的 slug：中文保留，空白转连字符，去掉非法字符 */
export function slugifyTitle(title: string, maxLength = 32): string {
	const cleaned = title
		.normalize("NFKC")
		.toLowerCase()
		.replace(/[\\/:*?"<>|#%&{}$!'@+`=~^;,.[\]()]/g, "")
		.trim()
		.replace(/\s+/g, "-")
		.replace(/-+/g, "-")
		.replace(/^-|-$/g, "");
	const truncated = Array.from(cleaned).slice(0, maxLength).join("");
	return truncated || "cover";
}

export function timestampForFilename(date: Date): string {
	const pad = (value: number) => String(value).padStart(2, "0");
	return [
		date.getFullYear(),
		pad(date.getMonth() + 1),
		pad(date.getDate()),
		"-",
		pad(date.getHours()),
		pad(date.getMinutes()),
		pad(date.getSeconds()),
	].join("");
}

/** 生成下载文件名：cover-<slug 或时间戳>.<ext> */
export function buildFileName(
	config: Pick<WallpaperConfig, "title">,
	options: { date?: Date; extension?: "png" | "webp"; maxLength?: number } = {},
): string {
	const extension = options.extension ?? "png";
	const date = options.date ?? new Date();
	const title = (config.title || "").trim();
	const safePart = title
		? `cover-${slugifyTitle(title, options.maxLength ?? 32)}`
		: `cover-${timestampForFilename(date)}`;
	const suffix = extension === "png" ? "" : `-${Date.now() % 100000}`;
	return `${safePart}${suffix}.${extension}`;
}

/** 一组可复制到文章里的导出文本：Markdown 图片 / frontmatter image / HTML img */
export interface ExportSnippets {
	markdown: string;
	frontmatter: string;
	html: string;
}

export function buildExportSnippets(
	config: Pick<WallpaperConfig, "title">,
	fileUrl: string,
): ExportSnippets {
	const alt = (config.title || "封面").replace(/[[\]]/g, "");
	const url = fileUrl.trim() || "https://你的图床/cover.png";
	return {
		markdown: `![${alt}](${url})`,
		frontmatter: `image: ${url}`,
		html: `<img src="${url.replace(/"/g, "&quot;")}" alt="${alt.replace(/"/g, "&quot;")}" />`,
	};
}

/** 给预览区算出贴合容器的缩放比例：宽度不超过容器宽，高度不超过 maxHeight */
export function fitPreviewScale(
	width: number,
	height: number,
	containerWidth: number,
	maxHeight: number,
): number {
	if (width <= 0 || height <= 0) return 1;
	const availableWidth = Math.max(120, containerWidth);
	const availableHeight = Math.max(160, maxHeight);
	return Math.min(1, availableWidth / width, availableHeight / height);
}

/** 校验自定义宽高输入，越界或非数字返回 null */
export function parseDimension(value: unknown): number | null {
	const text = typeof value === "number" ? String(value) : value;
	if (typeof text !== "string" || text.trim() === "") return null;
	const parsed = Number(text);
	if (!Number.isFinite(parsed)) return null;
	const rounded = Math.round(parsed);
	if (rounded < MIN_DIMENSION || rounded > MAX_DIMENSION) return null;
	return rounded;
}
