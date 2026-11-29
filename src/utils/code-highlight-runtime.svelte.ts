/// <reference types="svelte" />

/**
 * 气泡里代码块的**运行时**高亮：shiki 只在这里出现，而且是动态 `import()`。
 *
 * 为什么不静态引：`import { codeToHtml } from "shiki"` 是全家桶，几百种语言的语法文件
 * 都会进包；即便走 `shiki/core` 细粒度入口，也要把语言/主题模块显式列出来才会打包。
 * 这里全部按需 —— 用户真在回答里看到 ``` 才去拉，先把这段 JS 切成独立 chunk，
 * 只有 /chat 会请求它（`FindAgent` 不传回调，全站每页不受影响）。
 *
 * 为什么要一个 `.svelte.ts`：高亮器是异步就绪的，而气泡 HTML 来自 `citedParts(m)`
 * （依赖只有 `m`）。光把实例从 null 赋成对象**不会**让气泡重算 —— 表现就是
 * 「进页面一直是灰的，切一次会话才变彩」。所以这里把「就绪版本号」做成 `$state`，
 * 渲染路径上真读一下它（见 `ChatPanel.renderPart`），就绪 / 语言包补齐时自然重算。
 *
 * 实测（shiki 3.3.0 + engine/javascript）：
 * - 异步 `createHighlighterCore` 可用；`createHighlighterCoreSync` 不解包 `.default`，
 *   会抛 `Cannot read properties of undefined (reading 'split')`，别用；
 * - 引擎选 `engine/javascript` 而不是 oniguruma，省掉一份 wasm（~600KB）；
 * - `defaultColor: false` + 双主题：输出 `<pre class="shiki shiki-themes …" style="--shiki-light:…">`，
 *   **不带** `background`，不会盖掉 `.chat-md pre` 自己的底色；颜色由 CSS 侧挑（见 ChatPanel）。
 */

import type { HighlighterCore } from "shiki/core";
import {
	type SupportedLanguage,
	isCacheableCode,
	readHighlightCache,
	writeHighlightCache,
} from "./code-highlight";

/** 语言 id → 语法模块。写成一张显式的表，Vite 才能把每个语言切成独立的按需 chunk */
const LANGUAGE_LOADERS: Record<
	SupportedLanguage,
	() => Promise<{ default: Parameters<HighlighterCore["loadLanguage"]>[0] }>
> = {
	javascript: () => import("shiki/langs/javascript.mjs"),
	typescript: () => import("shiki/langs/typescript.mjs"),
	jsx: () => import("shiki/langs/jsx.mjs"),
	tsx: () => import("shiki/langs/tsx.mjs"),
	json: () => import("shiki/langs/json.mjs"),
	bash: () => import("shiki/langs/bash.mjs"),
	python: () => import("shiki/langs/python.mjs"),
	css: () => import("shiki/langs/css.mjs"),
	scss: () => import("shiki/langs/scss.mjs"),
	html: () => import("shiki/langs/html.mjs"),
	vue: () => import("shiki/langs/vue.mjs"),
	svelte: () => import("shiki/langs/svelte.mjs"),
	markdown: () => import("shiki/langs/markdown.mjs"),
	yaml: () => import("shiki/langs/yaml.mjs"),
	toml: () => import("shiki/langs/toml.mjs"),
	ini: () => import("shiki/langs/ini.mjs"),
	xml: () => import("shiki/langs/xml.mjs"),
	sql: () => import("shiki/langs/sql.mjs"),
	go: () => import("shiki/langs/go.mjs"),
	rust: () => import("shiki/langs/rust.mjs"),
	java: () => import("shiki/langs/java.mjs"),
	kotlin: () => import("shiki/langs/kotlin.mjs"),
	swift: () => import("shiki/langs/swift.mjs"),
	c: () => import("shiki/langs/c.mjs"),
	cpp: () => import("shiki/langs/cpp.mjs"),
	csharp: () => import("shiki/langs/csharp.mjs"),
	php: () => import("shiki/langs/php.mjs"),
	ruby: () => import("shiki/langs/ruby.mjs"),
	diff: () => import("shiki/langs/diff.mjs"),
	dockerfile: () => import("shiki/langs/dockerfile.mjs"),
};

const THEMES = { light: "github-light", dark: "github-dark" } as const;

/**
 * 就绪版本号。任何一次「高亮能力变了」（shiki 到位、某个语言包到位）都 +1，
 * 渲染路径读它 → 气泡重算 → 先灰后彩。
 */
let version = $state(0);

let highlighter: HighlighterCore | null = null;
let booting = false;
/** 正在拉的语言包（同一种语言只拉一次） */
const loadingLangs = new Set<string>();
/** 已经装好的语言 */
const readyLangs = new Set<string>();

function bumpVersion(): void {
	version += 1;
}

/** 渲染路径上调用：读一下版本号，把「高亮就绪」纳入依赖 */
export function codeHighlightVersion(): number {
	return version;
}

/** 这段正文里有没有代码围栏（有才值得去拉 shiki） */
export function mayContainCodeFence(src: string): boolean {
	return src.includes("```") || src.includes("~~~");
}

/**
 * 把 shiki 本体拉起来。失败就一直是灰的 —— 代码块照常可读可复制，
 * 不值得为了一处语法高亮把整条回答带崩（控制台留一行 warn 方便排查）。
 */
export function ensureCodeHighlight(): void {
	if (highlighter || booting) return;
	booting = true;
	void (async () => {
		try {
			const [core, engine, light, dark] = await Promise.all([
				import("shiki/core"),
				import("shiki/engine/javascript"),
				import("shiki/themes/github-light.mjs"),
				import("shiki/themes/github-dark.mjs"),
			]);
			highlighter = await core.createHighlighterCore({
				themes: [light.default, dark.default],
				langs: [],
				// 不用 oniguruma：省一份 wasm；forgiving 让个别语法（如 swift）的
				// 条件断言不至于整块抛错 —— 认不出的那点语法会退化成普通文本
				engine: engine.createJavaScriptRegexEngine({ forgiving: true }),
			});
			bumpVersion();
		} catch (err) {
			console.warn("[code-highlight] shiki 加载失败，代码块按纯文本显示", err);
		} finally {
			booting = false;
		}
	})();
}

/**
 * 出口只有一个：给一段代码出高亮 HTML，给不了就返回 `null`（调用方退回纯文本）。
 *
 * 返回 `null` 的三种情况：shiki 还没到位、这个语言包还在路上、代码太长不值得高亮
 * （`CODE_HIGHLIGHT_MAX_CHARS`）。
 * 前两种都会在就绪后把版本号 +1，气泡下一帧自己变彩，不需要调用方做任何事。
 */
export function highlightCode(
	code: string,
	lang: SupportedLanguage,
): string | null {
	const cached = readHighlightCache(lang, code);
	if (cached !== undefined) return cached;

	const instance = highlighter;
	if (!instance) {
		ensureCodeHighlight();
		return null;
	}
	// 超长的块 shiki 是同步跑的，流式里每帧重算会明显掉帧；这种体量的代码本来就是扫一眼
	if (!isCacheableCode(code)) return null;

	if (!readyLangs.has(lang)) {
		loadLanguage(lang);
		return null;
	}

	try {
		const html = instance.codeToHtml(code, {
			lang,
			themes: THEMES,
			// 双主题输出，颜色留给 CSS 挑（见 ChatPanel 里的 .shiki span 规则）
			defaultColor: false,
		});
		writeHighlightCache(lang, code, html);
		return html;
	} catch (err) {
		// 语法本身有坑时不值得让整条回答崩：这一次按纯文本显示，别缓存坏结果
		console.warn(`[code-highlight] ${lang} 高亮失败，按纯文本显示`, err);
		readyLangs.add(lang); // 标成已就绪，免得同一块代码每帧都重试一次
		return null;
	}
}

function loadLanguage(lang: SupportedLanguage): void {
	if (!highlighter || loadingLangs.has(lang) || readyLangs.has(lang)) return;
	loadingLangs.add(lang);
	void (async () => {
		try {
			const mod = await LANGUAGE_LOADERS[lang]();
			await highlighter?.loadLanguage(mod.default);
			readyLangs.add(lang);
			bumpVersion();
		} catch (err) {
			console.warn(
				`[code-highlight] ${lang} 语言包加载失败，按纯文本显示`,
				err,
			);
			readyLangs.add(lang);
		} finally {
			loadingLangs.delete(lang);
		}
	})();
}
