/**
 * TG 风格涂鸦壁纸生成器的纯逻辑。
 *
 * 负责：手绘线稿图标库、渐变配色 / 底色 / 方向、密度与线宽、尺寸预设、
 * 可复现的种子 PRNG、图标散布布局与粒子、配置容错 / 序列化、导出命名。
 * 不碰 DOM / Canvas，方便 `tests/wallpaper-core.test.ts` 在 Node 里直接单测；
 * 实际绘制与交互在 `src/scripts/wallpaper.ts`。
 *
 * 注意：测试会用 Node 直接导入 `.ts`（类型擦除），
 * 不要使用 enum / namespace / 参数属性等不可擦除语法。
 */

/* --------------------------------- 类型 --------------------------------- */

export type WallpaperDirection = "horizontal" | "vertical" | "radial";
export type WallpaperDensity = "low" | "medium" | "high";
export type WallpaperLineWeight = "thin" | "medium" | "thick";

export interface WallpaperIcon {
	id: string;
	/** 中文名，仅用于无障碍与调试 */
	label: string;
	/** 24×24 视口下的 SVG path 数据；全部只描边不填充 */
	paths: readonly string[];
}

export interface WallpaperPalette {
	id: string;
	name: string;
	/** 线条渐变配色（沿渐变方向均匀分布） */
	stops: readonly string[];
}

export interface WallpaperBackgroundPreset {
	id: string;
	name: string;
	/** 底色两端颜色（深炭等为微渐变，纯黑则几乎纯色） */
	colors: readonly [string, string];
}

export interface WallpaperSizePreset {
	id: string;
	label: string;
	width: number;
	height: number;
	/** 一行说明，如「16:9 · 桌面壁纸」 */
	note: string;
}

export interface WallpaperConfig {
	width: number;
	height: number;
	/** 命中的尺寸预设 id；自定义尺寸为 "custom" */
	presetId: string;
	/** 命中的线条渐变配色 id；自定义起止色为 "custom" */
	paletteId: string;
	/** 自定义渐变起止色（#rrggbb） */
	customStart: string;
	customEnd: string;
	/** 命中的底色预设 id；自定义底色为 "custom" */
	backgroundId: string;
	/** 自定义底色（#rrggbb） */
	customBackground: string;
	direction: WallpaperDirection;
	density: WallpaperDensity;
	lineWeight: WallpaperLineWeight;
	/** 线条柔光 */
	glow: boolean;
	/** 小点 / 星星粒子点缀 */
	particles: boolean;
	/** 单个图标的最小 / 最大边长（px） */
	minSize: number;
	maxSize: number;
	/** 布局随机种子（uint32） */
	seed: number;
}

export interface WallpaperPlacement {
	/** 对应 WALLPAPER_ICONS 的下标 */
	iconIndex: number;
	/** 图标中心 x（画布坐标） */
	x: number;
	/** 图标中心 y（画布坐标） */
	y: number;
	/** 图标边长（px） */
	size: number;
	/** 旋转角度（度，-25 ~ 25） */
	rotation: number;
}

export interface WallpaperParticle {
	x: number;
	y: number;
	radius: number;
	kind: "dot" | "spark";
	alpha: number;
}

export interface WallpaperLayout {
	width: number;
	height: number;
	icons: WallpaperPlacement[];
	particles: WallpaperParticle[];
}

/* --------------------------------- 常量 --------------------------------- */

export const WALLPAPER_STORAGE_KEY = "meowrain.wallpaper.v2";

export const MIN_DIMENSION = 320;
export const MAX_DIMENSION = 4096;

/** 图标手绘视口边长与基准线宽（stroke-width，视口单位） */
export const ICON_VIEWBOX = 24;
export const ICON_STROKE_WIDTH = 1.8;

export const SIZE_PRESETS: readonly WallpaperSizePreset[] = [
	{
		id: "desktop",
		label: "桌面壁纸",
		width: 1920,
		height: 1080,
		note: "16:9 · 桌面 / 视频封面",
	},
	{
		id: "mobile",
		label: "手机竖屏",
		width: 1440,
		height: 2560,
		note: "9:16 · 手机壁纸",
	},
	{
		id: "tall",
		label: "手机长屏",
		width: 1080,
		height: 2400,
		note: "20:9 · 全面屏手机",
	},
	{
		id: "square",
		label: "社交方图",
		width: 1080,
		height: 1080,
		note: "1:1 · 社交平台方图",
	},
	{
		id: "hero",
		label: "博客 Hero 横幅",
		width: 2400,
		height: 800,
		note: "3:1 · 博客首页横幅",
	},
];

export const PALETTES: readonly WallpaperPalette[] = [
	{
		id: "aura",
		name: "青绿→蓝→紫→粉",
		stops: ["#2ee6c5", "#3b82f6", "#a855f7", "#f472b6"],
	},
	{
		id: "neon",
		name: "蓝紫霓虹",
		stops: ["#22d3ee", "#6366f1", "#c084fc"],
	},
	{
		id: "aurora",
		name: "青绿极光",
		stops: ["#34d399", "#22d3ee", "#60a5fa"],
	},
	{
		id: "sunset",
		name: "橙紫日落",
		stops: ["#fb923c", "#f43f5e", "#a855f7"],
	},
	{
		id: "mono",
		name: "纯单色",
		stops: ["#e2e8f0"],
	},
	{
		id: "rainbow",
		name: "彩虹",
		stops: ["#ef4444", "#f59e0b", "#10b981", "#3b82f6", "#a855f7", "#ec4899"],
	},
];

export const BACKGROUND_PRESETS: readonly WallpaperBackgroundPreset[] = [
	{
		id: "charcoal",
		name: "深炭黑",
		colors: ["#0f141b", "#141b26"],
	},
	{
		id: "black",
		name: "纯黑",
		colors: ["#000000", "#050505"],
	},
	{
		id: "navy",
		name: "深蓝",
		colors: ["#0a1628", "#102440"],
	},
	{
		id: "violet",
		name: "深紫",
		colors: ["#17102b", "#241840"],
	},
	{
		id: "cream",
		name: "米白浅色",
		colors: ["#f6f1e7", "#ece4d4"],
	},
];

export const DIRECTION_OPTIONS: ReadonlyArray<{
	id: WallpaperDirection;
	label: string;
}> = [
	{ id: "horizontal", label: "水平" },
	{ id: "vertical", label: "垂直" },
	{ id: "radial", label: "径向" },
];

export const DENSITY_OPTIONS: ReadonlyArray<{
	id: WallpaperDensity;
	label: string;
	factor: number;
}> = [
	{ id: "low", label: "稀疏", factor: 1.78 },
	{ id: "medium", label: "适中", factor: 1.36 },
	{ id: "high", label: "密集", factor: 1.08 },
];

export const LINE_WEIGHT_OPTIONS: ReadonlyArray<{
	id: WallpaperLineWeight;
	label: string;
	/** 视口单位下的 stroke-width（基准 1.8 为中） */
	width: number;
}> = [
	{ id: "thin", label: "细", width: 1.35 },
	{ id: "medium", label: "中", width: 1.8 },
	{ id: "thick", label: "粗", width: 2.4 },
];

const DEFAULT_PALETTE_ID = "aura";
const DEFAULT_BACKGROUND_ID = "charcoal";
const HEX_COLOR_RE = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

/* ------------------------------ 线稿图标库 ------------------------------ */
/*
 * 50 个手绘 24×24 线稿图标。约定：
 * - 只用 stroke，不填色；圆头圆角；
 * - 复杂细节用几条独立 path（Path2D 逐个描边）；
 * - 路径语法只用 M L H V C S Q T A Z 及小写相对命令，便于测试校验。
 */

export const WALLPAPER_ICONS: readonly WallpaperIcon[] = [
	{
		id: "octopus",
		label: "章鱼",
		paths: [
			"M4 13a8 8 0 0 1 16 0v1",
			"M4 14c-1 2.2.6 4 2.2 3 .7-.4 1.2.2.9 1-.5 1.3.9 2.2 1.9 1.2",
			"M20 14c1 2.2-.6 4-2.2 3-.7-.4-1.2.2-.9 1 .5 1.3-.9 2.2-1.9 1.2",
			"M8.2 10.5a1 1 0 1 0 2 0 1 1 0 1 0-2 0Z",
			"M13.8 10.5a1 1 0 1 0 2 0 1 1 0 1 0-2 0Z",
		],
	},
	{
		id: "crab",
		label: "螃蟹",
		paths: [
			"M7 9h10c2.2 0 3.5 1.8 3.5 4s-1.3 4-3.5 4H7c-2.2 0-3.5-1.8-3.5-4S4.8 9 7 9Z",
			"M9 9 7.5 5.5M15 9l1.5-3.5",
			"M7.4 4.2a0.9 0.9 0 1 0 1.8 0 0.9 0.9 0 1 0-1.8 0Z",
			"M14.8 4.2a0.9 0.9 0 1 0 1.8 0 0.9 0.9 0 1 0-1.8 0Z",
			"M3.5 11 1.5 8.5 3 7l2 2M20.5 11l2-2.5L21 7l-2 2",
			"M6 16l-2 2.5M9 17l-1 2.5M15 17l1 2.5M18 16l2 2.5",
			"M11 14.5c.6.8 1.4.8 2 0",
		],
	},
	{
		id: "ghost",
		label: "幽灵",
		paths: [
			"M5 19V10a7 7 0 0 1 14 0v9l-2.3-1.6L14.3 19 12 17.4 9.7 19 7.3 17.4Z",
			"M8.5 10.5a1.2 1.2 0 1 0 2.4 0 1.2 1.2 0 1 0-2.4 0Z",
			"M13.1 10.5a1.2 1.2 0 1 0 2.4 0 1.2 1.2 0 1 0-2.4 0Z",
			"M9.5 13.8c1.4 1.6 3.6 1.6 5 0",
		],
	},
	{
		id: "yarn",
		label: "毛线球",
		paths: [
			"M4.5 12a7.5 7.5 0 1 0 15 0 7.5 7.5 0 1 0-15 0Z",
			"M6 8c3 2 8 4 12 3M5.5 14c3-1.5 7-3 11-3.5",
			"M9 5.5c2 3 4.5 8 5.5 12.5M14.5 5.5c-1.5 3.5-3 8-3.5 12",
			"M18.5 16.5c1.8.5 2.8 1.6 3 3.5",
		],
	},
	{
		id: "camera",
		label: "相机",
		paths: [
			"M3 8.5A2.5 2.5 0 0 1 5.5 6h2l1.4-2h6.2L16.5 6h2A2.5 2.5 0 0 1 21 8.5v9a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5Z",
			"M8.5 13.8a3.5 3.5 0 1 0 7 0 3.5 3.5 0 1 0-7 0Z",
			"M17.65 11a0.55 0.55 0 1 0 1.1 0 0.55 0.55 0 1 0-1.1 0Z",
		],
	},
	{
		id: "glasses",
		label: "眼镜",
		paths: [
			"M3.9 11a3.3 3.3 0 1 0 6.6 0 3.3 3.3 0 1 0-6.6 0Z",
			"M13.5 11a3.3 3.3 0 1 0 6.6 0 3.3 3.3 0 1 0-6.6 0Z",
			"M10.5 10.5c.9-.6 2.1-.6 3 0",
			"M3.9 10.2 1.5 8.5M20.1 10.2l2.4-1.7",
		],
	},
	{
		id: "star",
		label: "星星",
		paths: [
			"M12 3.1 14.29 9.14 20.75 9.46 15.71 13.51 17.41 19.74 12 16.2 6.59 19.74 8.29 13.51 3.25 9.46 9.71 9.14Z",
		],
	},
	{
		id: "bone",
		label: "骨头",
		paths: [
			"M8.6 9.8 15.4 16.2",
			"M5.4 8a1.6 1.6 0 1 0 3.2 0 1.6 1.6 0 1 0-3.2 0Z",
			"M7.4 6a1.6 1.6 0 1 0 3.2 0 1.6 1.6 0 1 0-3.2 0Z",
			"M13.4 18a1.6 1.6 0 1 0 3.2 0 1.6 1.6 0 1 0-3.2 0Z",
			"M15.4 16a1.6 1.6 0 1 0 3.2 0 1.6 1.6 0 1 0-3.2 0Z",
		],
	},
	{
		id: "guitar",
		label: "吉他",
		paths: [
			"M8 19.5c-1.8-1.8-1.6-4.6.5-6 .9-.6 1.4-1.7 1.2-2.8-.3-1.5.8-2.8 2.3-2.8s2.6 1.3 2.3 2.8c-.2 1.1.3 2.2 1.2 2.8 2.1 1.4 2.3 4.2.5 6-1.7 1.7-6.3 1.7-8 0Z",
			"M14.2 9.2 19 4.4",
			"M18.8 4.6 20.4 3l1.6 1.6-1.6 1.6",
			"M10.5 16a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0Z",
			"M10.2 19.4h3.6",
		],
	},
	{
		id: "paw",
		label: "猫爪",
		paths: [
			"M8.1 15.2a3.9 3.9 0 1 0 7.8 0 3.9 3.9 0 1 0-7.8 0Z",
			"M5.2 11.2a1.4 1.4 0 1 0 2.8 0 1.4 1.4 0 1 0-2.8 0Z",
			"M8.45 7.7a1.55 1.55 0 1 0 3.1 0 1.55 1.55 0 1 0-3.1 0Z",
			"M12.45 7.7a1.55 1.55 0 1 0 3.1 0 1.55 1.55 0 1 0-3.1 0Z",
			"M16 11.2a1.4 1.4 0 1 0 2.8 0 1.4 1.4 0 1 0-2.8 0Z",
		],
	},
	{
		id: "paper-plane",
		label: "纸飞机",
		paths: ["M21 3 3 10.3l6.4 2.5L21 3Z", "M9.4 12.8l2 6.2 4-5.5"],
	},
	{
		id: "plant",
		label: "植物",
		paths: [
			"M7.5 13h9l-1.2 7.5H8.7Z",
			"M12 13V8",
			"M12 10c-2.5 0-4-1.5-4.2-4 2.5 0 4 1.5 4.2 4Z",
			"M12 9c2.5 0 4-1.5 4.2-4-2.5 0-4 1.5-4.2 4Z",
			"M12 8c0-2.5 1-4 2.5-5 0 2.5-.8 4-2.5 5",
		],
	},
	{
		id: "cat",
		label: "猫",
		paths: [
			"M5 9.5 3.5 4.5 8.5 6.3A8 8 0 0 1 12 5.6c1.2 0 2.4.3 3.5.7l5-1.8-1.5 5c.9 1.2 1.5 2.8 1.5 4.5 0 4-3.6 7-8.5 7s-8.5-3-8.5-7c0-1.7.5-3.3 1.5-4.5Z",
			"M2 12h2.2M2.4 14.5l2 .3M22 12h-2.2M21.6 14.5l-2 .3",
			"M9 12v1M15 12v1",
			"M12 13.5v1.2",
			"M12 14.7c-.5.8-1.6.8-2 .2M12 14.7c.5.8 1.6.8 2 .2",
		],
	},
	{
		id: "coffee",
		label: "咖啡杯",
		paths: [
			"M5 8h11v5.5a4.5 4.5 0 0 1-4.5 4.5h-2A4.5 4.5 0 0 1 5 13.5Z",
			"M16 9.5h1.5a2.5 2.5 0 0 1 0 5H16",
			"M3.5 20h14",
			"M8 5.5c.8-.8.8-1.8 0-2.6M11.5 5.5c.8-.8.8-1.8 0-2.6",
		],
	},
	{
		id: "gamepad",
		label: "游戏手柄",
		paths: [
			"M7.5 7.5h9c2.2 0 3.6 1.7 4.2 4l.8 3.6c.4 1.8-1 3.1-2.3 2.5-.8-.4-1.5-1-2.2-1.7L15.5 15h-7l-1.5 1c-.7.7-1.4 1.3-2.2 1.7-1.3.6-2.7-.7-2.3-2.5L3.3 11.5c.6-2.3 2-4 4.2-4Z",
			"M8 10v3M6.5 11.5h3",
			"M14.8 10.8a0.7 0.7 0 1 0 1.4 0 0.7 0.7 0 1 0-1.4 0Z",
			"M16.3 12.3a0.7 0.7 0 1 0 1.4 0 0.7 0.7 0 1 0-1.4 0Z",
		],
	},
	{
		id: "moon",
		label: "月亮",
		paths: [
			"M19.5 14.5A8 8 0 0 1 9.5 4.5a8.2 8.2 0 1 0 10 10Z",
			"M18 4.5v3M16.5 6h3",
		],
	},
	{
		id: "cloud",
		label: "云",
		paths: [
			"M7 18a4 4 0 0 1-.6-7.95A5.5 5.5 0 0 1 17 9.5a4 4 0 0 1 .5 8Z",
			"M8.5 21h7",
		],
	},
	{
		id: "flame",
		label: "火焰",
		paths: [
			"M12 21c-3.3 0-6-2.5-6-5.7 0-2.7 1.6-4.4 3-6.3 1.1-1.5 1.6-3 1.5-5 2.7 1.7 4.5 4.2 4.5 6.8 1-.5 1.7-1.4 2-2.7 1.3 1.7 2 3.6 2 5.6C18.9 18.5 15.8 21 12 21Z",
			"M9.8 17.3c0 1.4 1.1 2.4 2.3 2.4 1.4 0 2.4-1 2.4-2.3 0-1.2-.9-2-1.7-2.9-.6-.7-1-1.4-1.1-2.2-1.1 1-1.9 2.6-1.9 5Z",
		],
	},
	{
		id: "bolt",
		label: "闪电",
		paths: ["M13.5 2.5 5 13.5h5.5L9 21.5l8.7-11.3H12Z"],
	},
	{
		id: "heart",
		label: "心形",
		paths: [
			"M12 20.2S4 15.2 4 9.4C4 6.6 6.1 4.6 8.7 4.6c1.5 0 2.8.8 3.3 2 .5-1.2 1.8-2 3.3-2 2.6 0 4.7 2 4.7 4.8 0 5.8-8 10.8-8 10.8Z",
		],
	},
	{
		id: "note",
		label: "音符",
		paths: [
			"M6.2 17.2a2.6 2.6 0 1 0 5.2 0 2.6 2.6 0 1 0-5.2 0Z",
			"M15.6 15.5a2.6 2.6 0 1 0 5.2 0 2.6 2.6 0 1 0-5.2 0Z",
			"M11.4 17V5l9.4-2v12",
			"M11.4 8l9.4-2",
		],
	},
	{
		id: "headphones",
		label: "耳机",
		paths: [
			"M4 14v-2a8 8 0 0 1 16 0v2",
			"M4 13.5h1.8A1.7 1.7 0 0 1 7.5 15.2v3.6a1.7 1.7 0 0 1-1.7 1.7H4a1.5 1.5 0 0 1-1.5-1.5v-4A1.5 1.5 0 0 1 4 13.5Z",
			"M20 13.5h-1.8a1.7 1.7 0 0 0-1.7 1.7v3.6a1.7 1.7 0 0 0 1.7 1.7H20a1.5 1.5 0 0 0 1.5-1.5v-4a1.5 1.5 0 0 0-1.5-1.5Z",
		],
	},
	{
		id: "wifi",
		label: "Wi-Fi",
		paths: [
			"M2.5 8.5a14 14 0 0 1 19 0",
			"M5.8 12a9.2 9.2 0 0 1 12.4 0",
			"M9.1 15.4a4.5 4.5 0 0 1 5.8 0",
			"M11 18.8a1 1 0 1 0 2 0 1 1 0 1 0-2 0Z",
		],
	},
	{
		id: "code",
		label: "代码括号",
		paths: [
			"M8 6.5 2.5 12 8 17.5",
			"M16 6.5 21.5 12 16 17.5",
			"M13.5 4.5 10.5 19.5",
		],
	},
	{
		id: "terminal",
		label: "终端",
		paths: [
			"M3 4.5h18a1.5 1.5 0 0 1 1.5 1.5v12a1.5 1.5 0 0 1-1.5 1.5H3A1.5 1.5 0 0 1 1.5 18V6A1.5 1.5 0 0 1 3 4.5Z",
			"M6 9l3.5 3L6 15",
			"M12 15h5",
		],
	},
	{
		id: "chip",
		label: "芯片",
		paths: [
			"M6 6h12v12H6Z",
			"M9.4 12a2.6 2.6 0 1 0 5.2 0 2.6 2.6 0 1 0-5.2 0Z",
			"M9 6V2.5M12 6V2.5M15 6V2.5M9 21.5V18M12 21.5V18M15 21.5V18",
			"M6 9H2.5M6 12H2.5M6 15H2.5M21.5 9H18M21.5 12H18M21.5 15H18",
		],
	},
	{
		id: "gear",
		label: "齿轮",
		paths: [
			"M18.94 10.52 21.53 10.83 21.53 13.17 18.94 13.48 17.95 15.87 19.56 17.91 17.91 19.56 15.87 17.95 13.48 18.94 13.17 21.53 10.83 21.53 10.52 18.94 8.13 17.95 6.09 19.56 4.44 17.91 6.05 15.87 5.06 13.48 2.47 13.17 2.47 10.83 5.06 10.52 6.05 8.13 4.44 6.09 6.09 4.44 8.13 6.05 10.52 5.06 10.83 2.47 13.17 2.47 13.48 5.06 15.87 6.05 17.91 4.44 19.56 6.09 17.95 8.13Z",
			"M9.4 12a2.6 2.6 0 1 0 5.2 0 2.6 2.6 0 1 0-5.2 0Z",
		],
	},
	{
		id: "rocket",
		label: "火箭",
		paths: [
			"M12 2.5c2.8 2 4.6 5.2 4.6 8.8 0 1.6-.3 3.1-.9 4.4H8.3a11 11 0 0 1-.9-4.4c0-3.6 1.8-6.8 4.6-8.8Z",
			"M10 10a2 2 0 1 0 4 0 2 2 0 1 0-4 0Z",
			"M8.3 11.5 5 14.6l2.6 1.7M15.7 11.5 19 14.6l-2.6 1.7",
			"M10.5 15.7 12 21l1.5-5.3",
		],
	},
	{
		id: "planet",
		label: "星球",
		paths: [
			"M12 4.8a7.1 7.1 0 1 0 0 14.2 7.1 7.1 0 1 0 0-14.2Z",
			"M21.21 8.65C21.89 10.52 18.32 13.53 13.23 15.38 8.15 17.23 3.47 17.22 2.79 15.35 2.11 13.48 5.68 10.47 10.77 8.62 15.85 6.77 20.53 6.78 21.21 8.65Z",
			"M8.5 9.5c.6-.6 1.4-.9 2.2-.7",
		],
	},
	{
		id: "skull",
		label: "骷髅",
		paths: [
			"M12 3c-4.4 0-8 3.1-8 7.2 0 2.5 1.2 4.5 3.2 5.7V19h9.6v-3.1c2-1.2 3.2-3.2 3.2-5.7C20 6.1 16.4 3 12 3Z",
			"M7.3 11.5a1.7 1.7 0 1 0 3.4 0 1.7 1.7 0 1 0-3.4 0Z",
			"M13.2 11.5a1.7 1.7 0 1 0 3.4 0 1.7 1.7 0 1 0-3.4 0Z",
			"M12 14.2l-1 1.8h2Z",
			"M9.5 19v2M12 19v2M14.5 19v2",
		],
	},
	{
		id: "dino",
		label: "恐龙",
		paths: [
			"M3 18.5V11c0-3 2-5 5-5h3.5c2.5 0 4 1.6 4 3.5V12h2.5v4.5H18V19h-3v-2.5h-2V19H10v-2.5H7.5V19H5v-2.5Z",
			"M12.5 8.5a0.9 0.9 0 1 0 1.8 0 0.9 0.9 0 1 0-1.8 0Z",
			"M15.5 11h2.5l1.5 1",
		],
	},
	{
		id: "crown",
		label: "皇冠",
		paths: [
			"M4 18.5 2.5 7.5l5.2 3.7L12 4.5l4.3 6.7 5.2-3.7L20 18.5Z",
			"M4 16.5h16",
			"M7 18.5a1 1 0 1 0 2 0 1 1 0 1 0-2 0Z",
			"M11 18.5a1 1 0 1 0 2 0 1 1 0 1 0-2 0Z",
			"M15 18.5a1 1 0 1 0 2 0 1 1 0 1 0-2 0Z",
		],
	},
	{
		id: "diamond",
		label: "钻石",
		paths: [
			"M7 4h10l4 5-9 11L3 9Z",
			"M3 9h18",
			"M7 4l2 5 3-5 3 5 2-5",
			"M9 9l3 11 3-11",
		],
	},
	{
		id: "umbrella",
		label: "雨伞",
		paths: [
			"M2.5 12a9.5 9.5 0 0 1 19 0Z",
			"M12 12v6.5a2 2 0 0 0 4 0",
			"M12 12V2.5",
			"M7.5 4.5c1.6 2 3.5 3 4.5 7.5M16.5 4.5c-1.6 2-3.5 3-4.5 7.5",
		],
	},
	{
		id: "flower",
		label: "花朵",
		paths: [
			"M9.9 4.9a2.1 2.1 0 1 0 4.2 0 2.1 2.1 0 1 0-4.2 0Z",
			"M13.1 6.75a2.1 2.1 0 1 0 4.2 0 2.1 2.1 0 1 0-4.2 0Z",
			"M13.1 10.45a2.1 2.1 0 1 0 4.2 0 2.1 2.1 0 1 0-4.2 0Z",
			"M9.9 12.3a2.1 2.1 0 1 0 4.2 0 2.1 2.1 0 1 0-4.2 0Z",
			"M6.7 10.45a2.1 2.1 0 1 0 4.2 0 2.1 2.1 0 1 0-4.2 0Z",
			"M6.7 6.75a2.1 2.1 0 1 0 4.2 0 2.1 2.1 0 1 0-4.2 0Z",
			"M10.4 8.6a1.6 1.6 0 1 0 3.2 0 1.6 1.6 0 1 0-3.2 0Z",
			"M12 14.6V21",
			"M12 17c-2.6 0-4-1.2-4.3-3.6 2.4 0 4 1.2 4.3 3.6ZM12 18c2.2 0 3.5-1 3.8-3-2.1 0-3.5 1-3.8 3Z",
		],
	},
	{
		id: "cactus",
		label: "仙人掌",
		paths: [
			"M8 21V7a4 4 0 0 1 8 0v14Z",
			"M8 13H6.5A2.5 2.5 0 0 1 4 10.5V8.5",
			"M16 15.5h1.5A2.5 2.5 0 0 0 20 13V10.5",
			"M6 21h12",
			"M10.5 8v.01M13.5 11v.01M10.5 14v.01",
		],
	},
	{
		id: "dice",
		label: "骰子",
		paths: [
			"M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z",
			"M8.2 8.2a1 1 0 1 0 2 0 1 1 0 1 0-2 0Z",
			"M13.8 8.2a1 1 0 1 0 2 0 1 1 0 1 0-2 0Z",
			"M11 12a1 1 0 1 0 2 0 1 1 0 1 0-2 0Z",
			"M8.2 15.8a1 1 0 1 0 2 0 1 1 0 1 0-2 0Z",
			"M13.8 15.8a1 1 0 1 0 2 0 1 1 0 1 0-2 0Z",
		],
	},
	{
		id: "pencil",
		label: "铅笔",
		paths: [
			"M17.5 3.5 20.5 6.5 8 19l-4 1 1-4Z",
			"M15 6l3 3",
			"M4 20l12.5-12.5",
		],
	},
	{
		id: "book",
		label: "书本",
		paths: [
			"M12 6.5C10 5 7.5 4.5 4 4.5V18c3.5 0 6 .5 8 2 2-1.5 4.5-2 8-2V4.5c-3.5 0-6 .5-8 2Z",
			"M12 6.5V20",
			"M7 8.5h2.5M7 12h2.5M14.5 8.5H17M14.5 12H17",
		],
	},
	{
		id: "pizza",
		label: "披萨",
		paths: [
			"M12 3c2.5 0 5 2 9 4.5-1.5 2.5-4 7.5-6 11-1 1.6-2.4 1.8-3.4.2C9 15 6.4 10 5 7.5 8 5 9.5 3 12 3Z",
			"M8.95 11.2a1.05 1.05 0 1 0 2.1 0 1.05 1.05 0 1 0-2.1 0Z",
			"M13.15 11.4a1.05 1.05 0 1 0 2.1 0 1.05 1.05 0 1 0-2.1 0Z",
			"M11.05 14.8a1.05 1.05 0 1 0 2.1 0 1.05 1.05 0 1 0-2.1 0Z",
		],
	},
	{
		id: "mushroom",
		label: "蘑菇",
		paths: [
			"M3.5 12.5C3.5 7.8 7.3 4 12 4s8.5 3.8 8.5 8.5c0 1-.8 1.7-1.8 1.7H5.3c-1 0-1.8-.7-1.8-1.7Z",
			"M8 14.2v4.3a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2v-4.3",
			"M8.5 9.5a1 1 0 1 0 2 0 1 1 0 1 0-2 0Z",
			"M13.3 8.2a1.2 1.2 0 1 0 2.4 0 1.2 1.2 0 1 0-2.4 0Z",
		],
	},
	{
		id: "icecream",
		label: "雪糕",
		paths: [
			"M8 3.5h8l-1.2 11H9.2Z",
			"M9.2 14.5h5.6L12 22Z",
			"M9 7.5h6",
			"M7 5.5 5.5 7M10 2.5V4M17 5.5 18.5 7",
		],
	},
	{
		id: "fish",
		label: "小鱼",
		paths: [
			"M2.5 12c2.5-3.5 6-5.5 9.8-5.5 3.2 0 6.2 2 8.2 5.5-2 3.5-5 5.5-8.2 5.5-3.8 0-7.3-2-9.8-5.5Z",
			"M20.5 12l1.5-3v6Z",
			"M7.5 11a1 1 0 1 0 2 0 1 1 0 1 0-2 0Z",
			"M10 7.5c1 .8 2 .8 3 0",
		],
	},
	{
		id: "donut",
		label: "甜甜圈",
		paths: [
			"M5 12a7 7 0 1 0 14 0 7 7 0 1 0-14 0Z",
			"M9.5 12a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0Z",
			"M8.45 7.3a0.55 0.55 0 1 0 1.1 0 0.55 0.55 0 1 0-1.1 0Z",
			"M14.45 6.8a0.55 0.55 0 1 0 1.1 0 0.55 0.55 0 1 0-1.1 0Z",
			"M16.95 11.5a0.55 0.55 0 1 0 1.1 0 0.55 0.55 0 1 0-1.1 0Z",
			"M6.95 12a0.55 0.55 0 1 0 1.1 0 0.55 0.55 0 1 0-1.1 0Z",
		],
	},
	{
		id: "bell",
		label: "铃铛",
		paths: [
			"M12 3.5c-3.5 0-5.5 2.8-5.5 6.5v4L4 17.5h16L17.5 14V10c0-3.7-2-6.5-5.5-6.5Z",
			"M11.4 2.8a0.6 0.6 0 1 0 1.2 0 0.6 0.6 0 1 0-1.2 0Z",
			"M9.5 17.5a2.5 2.5 0 0 0 5 0",
		],
	},
	{
		id: "football",
		label: "足球",
		paths: [
			"M4 12a8 8 0 1 0 16 0 8 8 0 1 0-16 0Z",
			"M12 8.2l3.1 2.2-1.2 3.6h-3.8l-1.2-3.6Z",
			"M12 4v4.2M12 14v4M5.5 9.5l3.4 1.5M15.1 8.2l3.4 1.3M7.5 18l2.6-4M16.5 18l-2.6-4",
		],
	},
	{
		id: "anchor",
		label: "船锚",
		paths: [
			"M8.5 6.5a3.5 3.5 0 1 0 7 0 3.5 3.5 0 1 0-7 0Z",
			"M12 10v10.5",
			"M7 14c.8 3.5 2.8 5.5 5 6.5 2.2-1 4.2-3 5-6.5",
			"M7 14l-1.5 1.5M7 14h2.5M17 14l1.5 1.5M17 14h-2.5",
			"M8.5 12.5h7",
		],
	},
	{
		id: "cherry",
		label: "樱桃",
		paths: [
			"M8.5 18.5a3.5 3.5 0 1 0-7 0 3.5 3.5 0 1 0 7 0Z",
			"M22.5 16.5a3.5 3.5 0 1 0-7 0 3.5 3.5 0 1 0 7 0Z",
			"M5 15c.5-4.5 3.5-8.5 7-9.5M19 13c-1-4-3.5-8-7-11",
			"M10.5 6.5c1.2-1.4 2.8-2 4.5-1.7-1 1.6-2.6 2.3-4.5 1.7Z",
		],
	},
	{
		id: "sun",
		label: "太阳",
		paths: [
			"M8.5 12a3.5 3.5 0 1 0 7 0 3.5 3.5 0 1 0-7 0Z",
			"M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5",
			"M5.3 5.3 7 7M17 17l1.7 1.7M18.7 5.3 17 7M7 17l-1.7 1.7",
		],
	},
	{
		id: "balloon",
		label: "气球",
		paths: [
			"M6.5 9.5c0-3.3 2.4-6 5.5-6s5.5 2.7 5.5 6-2.4 6.5-5.5 6.5-5.5-3.2-5.5-6.5Z",
			"M10.2 16.2 12 15l1.8 1.2-1 1.4 1 1.2-1.8 1.1-1.8-1.1 1-1.2Z",
			"M12 19.9c1.5 1.2-.8 2.2.5 3.6",
		],
	},
];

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

/** 把 #rrggbb 转成带透明度的 rgba() 字符串，便于 Canvas 使用 */
export function hexToRgba(hex: string, alpha: number): string {
	const [r, g, b] = hexToRgb(hex);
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

function boolOr(value: unknown, fallback: boolean): boolean {
	return typeof value === "boolean" ? value : fallback;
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

export function getPalette(id: string): WallpaperPalette {
	return (
		PALETTES.find((palette) => palette.id === id) ??
		(PALETTES[0] as WallpaperPalette)
	);
}

export function getBackground(id: string): WallpaperBackgroundPreset {
	return (
		BACKGROUND_PRESETS.find((preset) => preset.id === id) ??
		(BACKGROUND_PRESETS[0] as WallpaperBackgroundPreset)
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
	const size = SIZE_PRESETS[0] as WallpaperSizePreset;
	return {
		width: size.width,
		height: size.height,
		presetId: size.id,
		paletteId: DEFAULT_PALETTE_ID,
		customStart: "#2ee6c5",
		customEnd: "#f472b6",
		backgroundId: DEFAULT_BACKGROUND_ID,
		customBackground: "#0f141b",
		direction: "horizontal",
		density: "medium",
		lineWeight: "medium",
		glow: true,
		particles: true,
		minSize: 22,
		maxSize: 72,
		seed: 20261229,
	};
}

/** 容错校验：任何字段坏了都回退默认值，绝不抛错 */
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
	const paletteId =
		record.paletteId === "custom"
			? "custom"
			: pickString(record.paletteId, paletteIds, defaults.paletteId);

	const backgroundIds = BACKGROUND_PRESETS.map((preset) => preset.id);
	const backgroundId =
		record.backgroundId === "custom"
			? "custom"
			: pickString(record.backgroundId, backgroundIds, defaults.backgroundId);

	const directionIds = DIRECTION_OPTIONS.map((option) => option.id);
	const densityIds = DENSITY_OPTIONS.map((option) => option.id);
	const weightIds = LINE_WEIGHT_OPTIONS.map((option) => option.id);

	let minSize = clampInt(record.minSize, 12, 140, defaults.minSize);
	let maxSize = clampInt(record.maxSize, 12, 160, defaults.maxSize);
	if (maxSize < minSize) {
		const swapped = minSize;
		minSize = Math.min(maxSize, defaults.minSize);
		maxSize = Math.max(swapped, defaults.maxSize);
	}

	const rawSeed = record.seed;
	const seed =
		typeof rawSeed === "number" && Number.isFinite(rawSeed)
			? Math.floor(Math.abs(rawSeed)) >>> 0
			: defaults.seed;

	return {
		width,
		height,
		presetId: resolvePresetId(width, height),
		paletteId,
		customStart: normalizeHex(record.customStart) ?? defaults.customStart,
		customEnd: normalizeHex(record.customEnd) ?? defaults.customEnd,
		backgroundId,
		customBackground:
			normalizeHex(record.customBackground) ?? defaults.customBackground,
		direction: pickString(record.direction, directionIds, defaults.direction),
		density: pickString(record.density, densityIds, defaults.density),
		lineWeight: pickString(record.lineWeight, weightIds, defaults.lineWeight),
		glow: boolOr(record.glow, defaults.glow),
		particles: boolOr(record.particles, defaults.particles),
		minSize,
		maxSize,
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

/** 解析种子输入：0 ~ 4294967295 的整数；非法返回 null */
export function parseSeedInput(value: unknown): number | null {
	if (typeof value === "number") {
		if (!Number.isFinite(value)) return null;
		const rounded = Math.floor(value);
		if (rounded < 0 || rounded > 0xffffffff) return null;
		return rounded >>> 0;
	}
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	if (!/^\d{1,10}$/.test(trimmed)) return null;
	const parsed = Number(trimmed);
	if (!Number.isFinite(parsed) || parsed > 0xffffffff) return null;
	return parsed >>> 0;
}

/* ---------------------------- 配色 / 底色 / 方向 ---------------------------- */

/** 线条渐变的颜色停靠点（纯单色返回单元素数组，绘制时自动首尾复制） */
export function resolveGradientStops(
	config: Pick<WallpaperConfig, "paletteId" | "customStart" | "customEnd">,
): string[] {
	if (config.paletteId !== "custom") {
		return [...getPalette(config.paletteId).stops];
	}
	const start = normalizeHex(config.customStart) ?? "#2ee6c5";
	const end = normalizeHex(config.customEnd) ?? "#f472b6";
	return [start, mixHex(start, end, 0.5), end];
}

/** 底色两端的颜色 */
export function resolveBackgroundColors(
	config: Pick<WallpaperConfig, "backgroundId" | "customBackground">,
): [string, string] {
	if (config.backgroundId !== "custom") {
		const colors = getBackground(config.backgroundId).colors;
		return [colors[0], colors[1]];
	}
	const base = normalizeHex(config.customBackground) ?? "#0f141b";
	const light = hexLuminance(base) > 0.5;
	return light
		? [base, mixHex(base, "#000000", 0.08)]
		: [base, mixHex(base, "#ffffff", 0.06)];
}

/** 沿渐变位置 t（0~1）取色，用于柔光阴影色与粒子取色 */
export function sampleGradientColor(
	stops: readonly string[],
	t: number,
): string {
	if (stops.length === 0) return "#ffffff";
	if (stops.length === 1) return normalizeHex(stops[0]) ?? "#ffffff";
	const clamped = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 0));
	const scaled = clamped * (stops.length - 1);
	const index = Math.min(stops.length - 2, Math.floor(scaled));
	const local = scaled - index;
	return mixHex(stops[index] as string, stops[index + 1] as string, local);
}

/** 画布上任意一点在渐变方向上的归一化位置 t（0~1） */
export function gradientPosition(
	x: number,
	y: number,
	width: number,
	height: number,
	direction: WallpaperDirection,
): number {
	const safeW = Math.max(1, width);
	const safeH = Math.max(1, height);
	if (direction === "vertical") {
		return Math.max(0, Math.min(1, y / safeH));
	}
	if (direction === "radial") {
		const dx = x - safeW / 2;
		const dy = y - safeH / 2;
		const maxRadius = Math.hypot(safeW / 2, safeH / 2);
		return Math.max(0, Math.min(1, Math.hypot(dx, dy) / maxRadius));
	}
	return Math.max(0, Math.min(1, x / safeW));
}

/** 取画布上某位置的线条渐变颜色 */
export function colorAtPosition(
	stops: readonly string[],
	x: number,
	y: number,
	width: number,
	height: number,
	direction: WallpaperDirection,
): string {
	return sampleGradientColor(
		stops,
		gradientPosition(x, y, width, height, direction),
	);
}

/* ------------------------------ 随机与随机化 ------------------------------ */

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

function randomSeed(random: () => number): number {
	const value = random();
	return (
		Math.floor(
			(Number.isFinite(value) ? Math.max(0, Math.min(0.999999999, value)) : 0) *
				0x100000000,
		) >>> 0
	);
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

/** 「随机」按钮：换一组种子 / 配色 / 底色 / 方向 */
export function randomizeConfig(
	config: WallpaperConfig,
	random: () => number = Math.random,
): WallpaperConfig {
	const paletteIds = PALETTES.map((palette) => palette.id);
	const backgroundIds = BACKGROUND_PRESETS.map((preset) => preset.id);
	const directions = DIRECTION_OPTIONS.map((option) => option.id);
	const currentPalette = config.paletteId === "custom" ? "" : config.paletteId;
	const currentBackground =
		config.backgroundId === "custom" ? "" : config.backgroundId;
	return sanitizeConfig({
		...config,
		paletteId: pickExcept(paletteIds, currentPalette as string, random),
		backgroundId: pickExcept(
			backgroundIds,
			currentBackground as string,
			random,
		),
		direction: pickExcept(directions, config.direction, random),
		seed: randomSeed(random),
	});
}

/* --------------------------------- 布局 --------------------------------- */

function densityFactor(density: WallpaperDensity): number {
	return (
		DENSITY_OPTIONS.find((option) => option.id === density)?.factor ?? 1.36
	);
}

/** 线宽在 24 视口单位下的 stroke-width */
export function resolveLineWidth(weight: WallpaperLineWeight): number {
	return (
		LINE_WEIGHT_OPTIONS.find((option) => option.id === weight)?.width ??
		ICON_STROKE_WIDTH
	);
}

/** 用「牌堆」轮换图标下标：洗牌后依次取出，用完再重洗，避免连续重复 */
function createIconDeck(seed: number): () => number {
	const random = createSeededRandom(seed ^ 0x9e3779b9);
	let deck: number[] = [];
	let cursor = 0;
	const refill = (): void => {
		deck = WALLPAPER_ICONS.map((_, index) => index);
		for (let i = deck.length - 1; i > 0; i -= 1) {
			const j = Math.floor(random() * (i + 1));
			const tmp = deck[i] as number;
			deck[i] = deck[j] as number;
			deck[j] = tmp;
		}
		cursor = 0;
	};
	return () => {
		if (cursor >= deck.length) refill();
		const value = deck[cursor] as number;
		cursor += 1;
		return value;
	};
}

/**
 * 按网格抖动散布图标：
 * - 网格步长 = maxSize × 密度系数，中心抖动 ±30%；
 * - 随机跳过 ~12%（底部略多跳过，营造留白）；
 * - 大小在 [minSize, maxSize] 内随机，少量偏大 / 偏小形成节奏；
 * - 旋转 -25°~25°；
 * - 图标外接框（按 0.75 边长半径估算）严格落在画布内。
 */
export function generateLayout(
	config: Pick<
		WallpaperConfig,
		| "width"
		| "height"
		| "seed"
		| "density"
		| "minSize"
		| "maxSize"
		| "particles"
	>,
): WallpaperLayout {
	const width = Math.max(1, Math.round(config.width));
	const height = Math.max(1, Math.round(config.height));
	const minSize = Math.max(8, Math.min(config.minSize, config.maxSize));
	const maxSize = Math.max(minSize, config.maxSize);
	const random = createSeededRandom(config.seed);
	const nextIcon = createIconDeck(config.seed);

	const cell = Math.max(18, maxSize * densityFactor(config.density));
	const cols = Math.max(1, Math.round(width / cell));
	const rows = Math.max(1, Math.round(height / cell));
	const stepX = width / cols;
	const stepY = height / rows;

	const icons: WallpaperPlacement[] = [];
	const range = maxSize - minSize;

	for (let row = 0; row < rows; row += 1) {
		for (let col = 0; col < cols; col += 1) {
			const jitterX = (random() - 0.5) * stepX * 0.6;
			const jitterY = (random() - 0.5) * stepY * 0.6;
			const isBottom = row >= rows - Math.max(1, Math.round(rows * 0.16));
			const skipChance = isBottom ? 0.26 : 0.11;
			const skipRoll = random();
			// 尺寸与旋转的随机数无论是否跳过都消费，保证跳过逻辑与随机源节奏一致
			const sizeRoll = random();
			const mixRoll = random();
			const rotationRoll = random();
			if (skipRoll < skipChance) continue;

			let size: number;
			if (sizeRoll < 0.14 && range > 0) {
				// 少量小图标做点缀
				size = minSize + mixRoll * range * 0.28;
			} else if (sizeRoll < 0.27 && range > 0) {
				// 少量大图标做视觉锚点
				size = minSize + range * (0.72 + mixRoll * 0.28);
			} else {
				size = minSize + mixRoll * range;
			}
			size = Math.max(minSize, Math.min(maxSize, size));

			const rotation = -25 + rotationRoll * 50;
			const half = size * 0.75;
			const rawX = (col + 0.5) * stepX + jitterX;
			const rawY = (row + 0.5) * stepY + jitterY;
			const x =
				width >= half * 2
					? Math.max(half, Math.min(width - half, rawX))
					: width / 2;
			const y =
				height >= half * 2
					? Math.max(half, Math.min(height - half, rawY))
					: height / 2;

			icons.push({
				iconIndex: nextIcon(),
				x,
				y,
				size,
				rotation,
			});
		}
	}

	// 极端情况：画布极小 / 跳过太多时至少放 1 个图标
	if (icons.length === 0) {
		const size = Math.min(maxSize, Math.max(8, Math.min(width, height) * 0.5));
		icons.push({
			iconIndex: nextIcon(),
			x: width / 2,
			y: height / 2,
			size,
			rotation: 0,
		});
	}

	const particles: WallpaperParticle[] = [];
	if (config.particles) {
		const density =
			config.density === "low" ? 0.7 : config.density === "high" ? 1.4 : 1;
		const area = width * height;
		const count = Math.max(
			0,
			Math.min(240, Math.round((area / 34000) * density)),
		);
		const particleRandom = createSeededRandom(config.seed ^ 0x5bd1e995);
		for (let index = 0; index < count; index += 1) {
			const kind: "dot" | "spark" = particleRandom() < 0.36 ? "spark" : "dot";
			const radius =
				kind === "spark"
					? 2.4 + particleRandom() * 3.4
					: 0.9 + particleRandom() * 1.8;
			const alpha = 0.32 + particleRandom() * 0.55;
			const x = radius + particleRandom() * Math.max(1, width - radius * 2);
			const y = radius + particleRandom() * Math.max(1, height - radius * 2);
			particles.push({
				x: Math.min(width, x),
				y: Math.min(height, y),
				radius,
				kind,
				alpha,
			});
		}
	}

	return { width, height, icons, particles };
}

/* ------------------------------ 命名与导出 ------------------------------ */

/** 下载文件名：tg-wallpaper-<seed>.<ext> */
export function buildFileName(
	config: Pick<WallpaperConfig, "seed">,
	extension: "png" | "webp" = "png",
): string {
	const seed = Number.isFinite(config.seed)
		? Math.max(0, Math.floor(config.seed)) >>> 0
		: 0;
	const ext = extension === "webp" ? "webp" : "png";
	return `tg-wallpaper-${seed}.${ext}`;
}

/** 校验自定义宽高输入（320~4096 的整数），越界或非数字返回 null */
export function parseDimension(value: unknown): number | null {
	const text = typeof value === "number" ? String(value) : value;
	if (typeof text !== "string" || text.trim() === "") return null;
	const parsed = Number(text.trim());
	if (!Number.isFinite(parsed)) return null;
	const rounded = Math.round(parsed);
	if (rounded < MIN_DIMENSION || rounded > MAX_DIMENSION) return null;
	return rounded;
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
