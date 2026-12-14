import { expressiveCodeConfig } from "@/config";
import type { LIGHT_DARK_MODE } from "@/types/config";
import {
	AUTO_MODE,
	DARK_MODE,
	DEFAULT_THEME,
	LIGHT_MODE,
} from "@constants/constants.ts";
import {
	type ReadingLayout,
	normalizeReadingLayout,
} from "@utils/reading-layout-core.ts";

export function getDefaultHue(): number {
	const fallback = "250";
	const configCarrier = document.getElementById("config-carrier");
	return Number.parseInt(configCarrier?.dataset.hue || fallback);
}

export function getHue(): number {
	const stored = localStorage.getItem("hue");
	return stored ? Number.parseInt(stored) : getDefaultHue();
}

/** 未设置时的默认卡片透明度；构建时由 Layout 写进 data 属性，读不到就回落到 0.5。 */
export function getDefaultCardOpacity(): number {
	const configCarrier = document.getElementById("config-carrier");
	const value = Number.parseFloat(configCarrier?.dataset.cardOpacity || "0.5");
	return Number.isFinite(value) ? value : 0.5;
}

export function getCardOpacity(): number {
	const stored = localStorage.getItem("card-opacity");
	if (stored === null) return getDefaultCardOpacity();
	const value = Number.parseFloat(stored);
	return Number.isFinite(value) ? value : getDefaultCardOpacity();
}

/**
 * 卡片透明度只覆写 --glass-card-opacity / --glass-card-opacity-dark 两个变量，
 * 卡片背景和磨砂浮层的颜色都引用它们，所以一处改动处处生效。
 * 设置面板的滑杆在亮暗模式下共用同一个值，避免来回切主题还要调两遍。
 */
export function setCardOpacity(opacity: number, save = true): void {
	if (save) {
		localStorage.setItem("card-opacity", String(opacity));
	}
	document.documentElement.style.setProperty(
		"--glass-card-opacity",
		String(opacity),
	);
	document.documentElement.style.setProperty(
		"--glass-card-opacity-dark",
		String(opacity),
	);
}

export function setHue(hue: number, save = true): void {
	if (save) {
		localStorage.setItem("hue", String(hue));
	}
	document.documentElement.style.setProperty("--hue", String(hue));
}

export function getRainbowMode(): boolean {
	const stored = localStorage.getItem("rainbow-mode");
	return stored === "true";
}

export function setRainbowMode(enabled: boolean): void {
	localStorage.setItem("rainbow-mode", String(enabled));
}

export function getRainbowSpeed(): number {
	const stored = localStorage.getItem("rainbow-speed");
	return stored ? Number.parseFloat(stored) : 5; // Default speed
}

export function setRainbowSpeed(speed: number): void {
	localStorage.setItem("rainbow-speed", String(speed));
}

/**
 * 背景由两层组成：#bg-box（渐变 + 主题柔光）和 #bg-photo（随机壁纸）。
 * 模糊 / 色相旋转 / 隐藏都要同时作用于两层，只改其中一层会露馅。
 */
function forEachBgLayer(fn: (element: HTMLElement) => void): void {
	for (const id of ["bg-box", "bg-photo"]) {
		const element = document.getElementById(id);
		if (element) fn(element);
	}
}

export function getBgBlur(): number {
	const stored = localStorage.getItem("bg-blur");
	return stored ? Number.parseInt(stored) : 0; // Default blur is 0
}

export function setBgBlur(blur: number): void {
	localStorage.setItem("bg-blur", String(blur));
	// Retrieve existing hue-rotate value if any, or 0
	const currentFilter = document.getElementById("bg-box")?.style.filter || "";
	const hueRotateMatch = currentFilter.match(/hue-rotate\((.*?)deg\)/);
	const hueRotate = hueRotateMatch ? hueRotateMatch[1] : "0";
	forEachBgLayer((element) => {
		element.style.setProperty(
			"filter",
			`blur(${blur}px) hue-rotate(${hueRotate}deg)`,
		);
	});
}

export function setBgHueRotate(hue: number): void {
	// Retrieve existing blur value
	const currentFilter = document.getElementById("bg-box")?.style.filter || "";
	const blurMatch = currentFilter.match(/blur\((.*?)px\)/);
	const blur = blurMatch ? blurMatch[1] : getBgBlur();
	forEachBgLayer((element) => {
		element.style.setProperty("filter", `blur(${blur}px) hue-rotate(${hue}deg)`);
	});
}

export function getBgHueRotate(): number {
	const currentFilter = document.getElementById("bg-box")?.style.filter || "";
	const hueRotateMatch = currentFilter.match(/hue-rotate\((.*?)deg\)/);
	return hueRotateMatch ? Number.parseInt(hueRotateMatch[1]) : 0;
}

export function getHideBg(): boolean {
	const stored = localStorage.getItem("hide-bg");
	return stored === "true";
}

export function setHideBg(hide: boolean): void {
	localStorage.setItem("hide-bg", String(hide));
	forEachBgLayer((element) => {
		element.style.setProperty("display", hide ? "none" : "");
	});
}

export type FallingEffectType =
	| "off"
	| "sakura"
	| "rain"
	| "snow"
	| "maple"
	| "bubbles";

export const FALLING_EFFECT_OPTIONS: {
	value: Exclude<FallingEffectType, "off">;
	label: string;
	icon: string;
}[] = [
	{ value: "sakura", label: "樱花", icon: "material-symbols:local-florist" },
	{ value: "rain", label: "雨", icon: "material-symbols:rainy" },
	{ value: "snow", label: "雪", icon: "material-symbols:ac-unit" },
	{ value: "maple", label: "枫叶", icon: "material-symbols:eco" },
	{ value: "bubbles", label: "泡泡", icon: "material-symbols:bubble-chart" },
];

export function getFallingEffect(): FallingEffectType {
	const stored = localStorage.getItem("falling-effect");
	return FALLING_EFFECT_OPTIONS.some((opt) => opt.value === stored)
		? (stored as Exclude<FallingEffectType, "off">)
		: "off";
}

export function setFallingEffect(effect: FallingEffectType): void {
	localStorage.setItem("falling-effect", effect);
	window.dispatchEvent(
		new CustomEvent("falling-effect-change", { detail: effect }),
	);
}

export function getDevMode(): boolean {
	const stored = localStorage.getItem("dev-mode");
	return stored === "true";
}

export function setDevMode(enabled: boolean): void {
	localStorage.setItem("dev-mode", String(enabled));
}

export function getDevServer(): string {
	const stored = localStorage.getItem("dev-server");
	return stored || "";
}

export function setDevServer(server: string): void {
	localStorage.setItem("dev-server", server);
}

export function applyThemeToDocument(theme: LIGHT_DARK_MODE) {
	switch (theme) {
		case LIGHT_MODE:
			document.documentElement.classList.remove("dark");
			break;
		case DARK_MODE:
			document.documentElement.classList.add("dark");
			break;
		case AUTO_MODE:
			if (window.matchMedia("(prefers-color-scheme: dark)").matches) {
				document.documentElement.classList.add("dark");
			} else {
				document.documentElement.classList.remove("dark");
			}
			break;
	}
	document.documentElement.setAttribute(
		"data-theme",
		expressiveCodeConfig.theme,
	);
}

export function setTheme(theme: LIGHT_DARK_MODE): void {
	localStorage.setItem("theme", theme);
	applyThemeToDocument(theme);
}

export function getStoredTheme(): LIGHT_DARK_MODE {
	return (localStorage.getItem("theme") as LIGHT_DARK_MODE) || DEFAULT_THEME;
}

export const DEFAULT_READING_FONT_SIZE = 1;
export const DEFAULT_READING_LINE_HEIGHT = 1.75;
export const DEFAULT_READING_CONTENT_WIDTH = 50;

function getStoredNumber(key: string, fallback: number): number {
	const raw = localStorage.getItem(key);
	if (raw === null) return fallback;
	const value = Number.parseFloat(raw);
	return Number.isFinite(value) ? value : fallback;
}

export function getReadingFontSize(): number {
	return getStoredNumber("reading-font-size", DEFAULT_READING_FONT_SIZE);
}

export function setReadingFontSize(size: number): void {
	localStorage.setItem("reading-font-size", String(size));
	document.documentElement.style.setProperty(
		"--reading-font-size",
		`${size}rem`,
	);
}

export function getReadingLineHeight(): number {
	return getStoredNumber("reading-line-height", DEFAULT_READING_LINE_HEIGHT);
}

export function setReadingLineHeight(height: number): void {
	localStorage.setItem("reading-line-height", String(height));
	document.documentElement.style.setProperty(
		"--reading-line-height",
		String(height),
	);
}

export function getReadingContentWidth(): number {
	return getStoredNumber(
		"reading-content-width",
		DEFAULT_READING_CONTENT_WIDTH,
	);
}

export function setReadingContentWidth(width: number): void {
	localStorage.setItem("reading-content-width", String(width));
	document.documentElement.style.setProperty(
		"--reading-content-width",
		`${width}rem`,
	);
}

/**
 * 阅读布局模式：写在 <html data-reading-layout> 上，样式和组件都靠它判断，
 * 不用在每个组件里读 localStorage。标准布局下移除属性，避免多一份默认态。
 */
export function applyReadingLayout(layout: ReadingLayout): void {
	const root = document.documentElement;
	if (layout === "standard") {
		root.removeAttribute("data-reading-layout");
	} else {
		root.setAttribute("data-reading-layout", layout);
	}
	// 设置面板的选中态、需要重新测量的组件都靠这个事件同步
	window.dispatchEvent(
		new CustomEvent("reading-layout-change", { detail: layout }),
	);
}

export function getReadingLayout(): ReadingLayout {
	return normalizeReadingLayout(localStorage.getItem("reading-layout"));
}

export function setReadingLayout(layout: ReadingLayout): void {
	const next = normalizeReadingLayout(layout);
	localStorage.setItem("reading-layout", next);
	applyReadingLayout(next);
}
