import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	type TextStyle,
	MIN_DIMENSION,
	MAX_DIMENSION,
	PALETTES,
	SIZE_PRESETS,
	WALLPAPER_STORAGE_KEY,
	alignedTextX,
	buildDotGrid,
	buildExportSnippets,
	buildFileName,
	buildGridLines,
	computeLayout,
	createDefaultConfig,
	createSeededRandom,
	estimateTextWidth,
	findPresetBySize,
	fitPreviewScale,
	fitTitle,
	generateDecorations,
	getPalette,
	hexLuminance,
	isHexColor,
	mixHex,
	normalizeHex,
	parseConfig,
	parseDimension,
	randomizeColors,
	randomizeLayout,
	resolvePalette,
	sanitizeConfig,
	serializeConfig,
	slugifyTitle,
	wrapText,
} from "../src/utils/wallpaper-core.ts";

/** 用估算宽度代替 Canvas measureText，测试里结果可预测 */
function measure(text: string, style: TextStyle): number {
	return estimateTextWidth(text, style);
}

const FONT_STYLE: TextStyle = { fontSize: 100, weight: 900, letterSpacingEm: 0 };

describe("尺寸预设", () => {
	it("覆盖任务要求的五种尺寸", () => {
		const sizes = SIZE_PRESETS.map((preset) => `${preset.width}x${preset.height}`);
		assert.ok(sizes.includes("2400x800"));
		assert.ok(sizes.includes("1200x630"));
		assert.ok(sizes.includes("1920x1080"));
		assert.ok(sizes.includes("1440x2560"));
		assert.ok(sizes.includes("1080x1080"));
	});

	it("每项都有唯一 id 与正整数宽高", () => {
		const ids = SIZE_PRESETS.map((preset) => preset.id);
		assert.equal(new Set(ids).size, ids.length);
		for (const preset of SIZE_PRESETS) {
			assert.ok(preset.label.length > 0);
			assert.ok(preset.note.length > 0);
			assert.ok(preset.width > 0 && preset.height > 0);
		}
	});

	it("findPresetBySize 命中已知尺寸，未知尺寸返回 null", () => {
		assert.equal(findPresetBySize(2400, 800)?.id, "hero");
		assert.equal(findPresetBySize(1080, 1080)?.id, "square");
		assert.equal(findPresetBySize(999, 999), null);
	});
});

describe("配色", () => {
	it("至少有蓝紫、青绿、橙红三类色系", () => {
		const names = PALETTES.map((palette) => palette.name).join(",");
		assert.ok(names.includes("蓝紫"));
		assert.ok(names.includes("青绿"));
		assert.ok(names.includes("橙红"));
	});

	it("预设里的所有颜色都是合法 #rrggbb", () => {
		for (const palette of PALETTES) {
			for (const color of [...palette.background, ...palette.glow, palette.accent, palette.text, palette.muted]) {
				assert.ok(isHexColor(color), `${palette.id}: ${color}`);
				assert.equal(normalizeHex(color)?.length, 7);
			}
		}
	});

	it("normalizeHex 支持 3 位缩写并转小写，非法值返回 null", () => {
		assert.equal(normalizeHex("#ABC"), "#aabbcc");
		assert.equal(normalizeHex(" ff0080 "), "#ff0080");
		assert.equal(normalizeHex("#12"), null);
		assert.equal(normalizeHex(123), null);
	});

	it("mixHex 在两色之间线性插值", () => {
		assert.equal(mixHex("#000000", "#ffffff", 0), "#000000");
		assert.equal(mixHex("#000000", "#ffffff", 1), "#ffffff");
		assert.equal(mixHex("#000000", "#ffffff", 0.5), "#808080");
		assert.equal(mixHex("#000000", "#ffffff", 2), "#ffffff");
	});

	it("hexLuminance 黑为 0、白为 1", () => {
		assert.equal(hexLuminance("#000000"), 0);
		assert.ok(Math.abs(hexLuminance("#ffffff") - 1) < 1e-6);
		assert.ok(hexLuminance("#123456") > 0);
		assert.ok(hexLuminance("#123456") < 1);
	});

	it("resolvePalette 对预设直接返回，对自定义推导渐变与文字对比色", () => {
		assert.equal(resolvePalette({ paletteId: "cyan", customColors: createDefaultConfig().customColors }).name, "青绿荧光");

		const dark = resolvePalette({
			paletteId: "custom",
			customColors: { background: "#101020", glow: "#ff00aa", accent: "#00ffcc" },
		});
		assert.equal(dark.id, "custom");
		assert.equal(dark.background[0], "#101020");
		assert.equal(dark.text, "#ffffff");

		const light = resolvePalette({
			paletteId: "custom",
			customColors: { background: "#f5f5f0", glow: "#0055ff", accent: "#ff5500" },
		});
		assert.equal(light.text, "#0b0b12");

		// 非法颜色回退到合法值
		const broken = resolvePalette({
			paletteId: "custom",
			customColors: { background: "red", glow: "#xyz", accent: "" },
		});
		for (const color of broken.background) assert.ok(isHexColor(color));
	});
});

describe("默认配置与校验", () => {
	it("createDefaultConfig 返回合法默认值", () => {
		const config = createDefaultConfig();
		assert.equal(config.width, 2400);
		assert.equal(config.height, 800);
		assert.equal(config.presetId, "hero");
		assert.equal(config.paletteId, "violet");
		assert.equal(config.background, "glow");
		assert.equal(serializeConfig(config), serializeConfig(sanitizeConfig(config)));
	});

	it("sanitizeConfig 对损坏 / 非对象输入回退默认", () => {
		const defaults = createDefaultConfig();
		assert.deepEqual(sanitizeConfig(null), defaults);
		assert.deepEqual(sanitizeConfig("broken"), defaults);
		assert.deepEqual(sanitizeConfig([1, 2, 3]), defaults);
	});

	it("sanitizeConfig 逐字段容错并夹紧范围", () => {
		const defaults = createDefaultConfig();
		const result = sanitizeConfig({
			title: "  新标题  ",
			width: 99999,
			height: 12,
			presetId: "hacked",
			paletteId: "not-exist",
			customColors: { background: "nope", glow: "#123456", accent: 42 },
			background: "grid",
			titleWeight: 9999,
			letterSpacing: 10,
			align: "right",
			outline: "yes",
			shadow: false,
			seed: Number.NaN,
		});
		assert.equal(result.title, "新标题");
		assert.equal(result.width, MAX_DIMENSION);
		assert.equal(result.height, MIN_DIMENSION);
		assert.equal(result.presetId, "custom");
		assert.equal(result.paletteId, defaults.paletteId);
		assert.equal(result.customColors.glow, "#123456");
		assert.ok(isHexColor(result.customColors.background));
		assert.equal(result.background, "grid");
		assert.equal(result.titleWeight, 900);
		assert.equal(result.letterSpacing, 0.25);
		assert.equal(result.align, defaults.align);
		assert.equal(result.outline, defaults.outline);
		assert.equal(result.shadow, false);
		assert.equal(result.seed, defaults.seed);
	});

	it("宽高命中预设时自动同步 presetId", () => {
		const result = sanitizeConfig({ ...createDefaultConfig(), width: 1080, height: 1080, presetId: "hero" });
		assert.equal(result.presetId, "square");
	});

	it("parseConfig 对空串 / 坏 JSON 回退默认，正常 JSON 恢复字段", () => {
		assert.deepEqual(parseConfig(null), createDefaultConfig());
		assert.deepEqual(parseConfig("   "), createDefaultConfig());
		assert.deepEqual(parseConfig("{not json"), createDefaultConfig());

		const custom = { ...createDefaultConfig(), title: "恢复的标题", background: "rings" as const };
		const restored = parseConfig(serializeConfig(custom));
		assert.equal(restored.title, "恢复的标题");
		assert.equal(restored.background, "rings");
		assert.equal(WALLPAPER_STORAGE_KEY, "meowrain.wallpaper.v1");
	});
});

describe("随机与种子", () => {
	it("同一种子的伪随机序列可复现", () => {
		const a = createSeededRandom(42);
		const b = createSeededRandom(42);
		for (let i = 0; i < 5; i += 1) assert.equal(a(), b());
		assert.notEqual(createSeededRandom(1)(), createSeededRandom(2)());
	});

	it("随机结果始终产出合法配置，且配色真的换了", () => {
		const base = createDefaultConfig();
		const fixed = () => 0.5;
		const nextColors = randomizeColors(base, fixed);
		assert.notEqual(nextColors.paletteId, base.paletteId);
		assert.ok(PALETTES.some((palette) => palette.id === nextColors.paletteId));
		assert.equal(serializeConfig(nextColors), serializeConfig(sanitizeConfig(nextColors)));

		const nextLayout = randomizeLayout(base, () => 0.1);
		assert.notEqual(nextLayout.background, base.background);
		assert.equal(nextLayout.width, base.width);
		assert.equal(serializeConfig(nextLayout), serializeConfig(sanitizeConfig(nextLayout)));

		// 随机源返回 1 也不能越界
		const extreme = randomizeLayout(base, () => 1);
		assert.equal(serializeConfig(extreme), serializeConfig(sanitizeConfig(extreme)));
	});
});

describe("文字断行", () => {
	it("空格分词与超长中文串硬拆都能断行", () => {
		const cjk = wrapText("一二三四五六七八九十", { ...FONT_STYLE, fontSize: 100 }, 450, measure);
		assert.ok(cjk.length >= 2);
		for (const line of cjk) assert.ok(measure(line, FONT_STYLE) <= 450);

		const words = wrapText("hello world from wallpaper", { ...FONT_STYLE, fontSize: 100 }, 500, measure);
		assert.ok(words.length >= 2);
		assert.equal(words.join("").replace(/\s+/g, ""), "helloworldfromwallpaper");
	});

	it("按换行符与 / 强制换行", () => {
		const lines = wrapText("第一行\n第二行/第三行", FONT_STYLE, 10000, measure);
		assert.deepEqual(lines, ["第一行", "第二行", "第三行"]);
	});

	it("空文本返回空数组", () => {
		assert.deepEqual(wrapText("   ", FONT_STYLE, 100, measure), []);
	});

	it("避头标点不会出现在行首", () => {
		const lines = wrapText("一二三四，五", { ...FONT_STYLE, fontSize: 100 }, 450, measure);
		for (const line of lines) {
			assert.ok(!line.startsWith("，"), `行首不该是逗号：${line}`);
		}
		assert.equal(lines.join(""), "一二三四，五");
	});

	it("英文单词优先整体换行，单个超宽单词再按字符拆", () => {
		const lines = wrapText("supercalifragilistic", { ...FONT_STYLE, fontSize: 60 }, 300, measure);
		assert.ok(lines.length >= 2);
		for (const line of lines) assert.ok(measure(line, { ...FONT_STYLE, fontSize: 60 }) <= 300);
		assert.equal(lines.join(""), "supercalifragilistic");
	});

	it("estimateTextWidth 与字母大小写、空格、中文字符相关", () => {
		assert.ok(estimateTextWidth("中文字", FONT_STYLE) > estimateTextWidth("abc", FONT_STYLE));
		assert.ok(estimateTextWidth("ab", FONT_STYLE) > estimateTextWidth("a", FONT_STYLE));
		assert.ok(estimateTextWidth("ab", { ...FONT_STYLE, letterSpacingEm: 0.2 }) > estimateTextWidth("ab", FONT_STYLE));
	});
});

describe("fitTitle", () => {
	it("短标题字号更大、长标题行数更多且都在约束内", () => {
		const options = { maxWidth: 1200, maxHeight: 400, maxLines: 2, weight: 900, letterSpacingEm: 0, measure };
		const short = fitTitle("封面", options);
		const long = fitTitle("这是一个特别特别长的封面标题用来测试自动缩放和断行", options);
		assert.ok(short.fontSize > long.fontSize);
		assert.ok(short.lines.length <= 2);
		assert.ok(long.lines.length <= 2);
		for (const line of long.lines) {
			assert.ok(measure(line, { fontSize: long.fontSize, weight: 900, letterSpacingEm: 0 }) <= 1200);
		}
		assert.ok(long.lines.length * long.lineHeight <= 400 + long.lineHeight);
	});

	it("空标题返回空行且字号为正数", () => {
		const result = fitTitle("   ", { maxWidth: 800, maxHeight: 400, maxLines: 2, weight: 900, letterSpacingEm: 0, measure });
		assert.deepEqual(result.lines, []);
		assert.ok(result.fontSize > 0);
	});
});

describe("版面计算", () => {
	it("默认 hero 横幅：标题、副标题、底栏、图标互不重叠且在画布内", () => {
		const config = createDefaultConfig();
		const layout = computeLayout(config, measure);
		assert.equal(layout.width, 2400);
		assert.equal(layout.height, 800);
		assert.ok(layout.title.lines.length > 0);
		assert.ok(layout.subtitle);
		assert.ok(layout.footer);
		assert.ok(layout.bottomBar);
		assert.ok(layout.icon);

		const titleBottom = layout.title.top + layout.title.lines.length * layout.title.lineHeight;
		assert.ok(titleBottom <= layout.subtitle!.top + 1);
		const subtitleBottom = layout.subtitle!.top + layout.subtitle!.lines.length * layout.subtitle!.lineHeight;
		assert.ok(subtitleBottom <= layout.footer!.top + 1);
		assert.ok(layout.footer!.top + layout.footer!.height <= layout.bottomBar!.y + 1);

		// 左对齐时标题不应压到右侧图标
		assert.ok(layout.title.x + layout.content.width <= layout.icon!.x + 1);
	});

	it("竖屏尺寸图标在标题上方居中", () => {
		const config = sanitizeConfig({ ...createDefaultConfig(), width: 1440, height: 2560 });
		const layout = computeLayout(config, measure);
		assert.equal(layout.icon?.mode, "top");
		assert.ok(layout.icon!.cy < layout.title.top);
		assert.equal(layout.icon!.cx, Math.round(config.width / 2));
	});

	it("居中排版不限制右侧文字区域，图标落在右上角", () => {
		const config = sanitizeConfig({ ...createDefaultConfig(), align: "center" });
		const layout = computeLayout(config, measure);
		assert.equal(layout.icon?.mode, "corner");
		assert.ok(layout.icon!.x > config.width / 2);
		assert.equal(layout.title.align, "center");
	});

	it("关闭底栏 / 清空副标题与图标时不产出对应块", () => {
		const config = sanitizeConfig({
			...createDefaultConfig(),
			subtitle: "",
			icon: "",
			footer: "",
			bottomBar: false,
		});
		const layout = computeLayout(config, measure);
		assert.equal(layout.subtitle, null);
		assert.equal(layout.footer, null);
		assert.equal(layout.bottomBar, null);
		assert.equal(layout.icon, null);
	});

	it("上传 Logo 但未填 emoji 时也会预留图标位", () => {
		const config = sanitizeConfig({ ...createDefaultConfig(), icon: "" });
		const layout = computeLayout(config, measure, { hasLogo: true });
		assert.ok(layout.icon);
		assert.equal(layout.icon?.mode, "corner");
	});

	it("极小自定义尺寸不崩溃", () => {
		const config = sanitizeConfig({ ...createDefaultConfig(), width: 64, height: 64 });
		const layout = computeLayout(config, measure);
		assert.ok(layout.title.fontSize > 0);
		assert.ok(layout.title.top >= 0);
	});

	it("alignedTextX 居中偏移正确", () => {
		assert.equal(alignedTextX("left", 10, 100, 40), 10);
		assert.equal(alignedTextX("center", 10, 100, 40), 40);
	});
});

describe("装饰几何", () => {
	it("装饰光斑数量固定、位置在画布附近且可复现", () => {
		const first = generateDecorations(7, 1200, 630);
		const second = generateDecorations(7, 1200, 630);
		assert.deepEqual(first, second);
		assert.equal(first.length, 3);
		for (const item of first) {
			assert.ok(item.radius > 0);
			assert.ok(item.cx > 0 && item.cx < 1300);
			assert.ok(item.cy > 0 && item.cy < 700);
			assert.ok(item.colorIndex === 0 || item.colorIndex === 1);
			assert.ok(item.alpha > 0 && item.alpha <= 1);
		}
	});

	it("网格线覆盖整个宽度与高度且间距不小于步长", () => {
		const { vertical, horizontal } = buildGridLines(200, 100, 64);
		assert.ok(vertical.length >= 4);
		assert.ok(horizontal.length >= 2);
		assert.equal(vertical[0]!.x1, 0);
		assert.ok(vertical[vertical.length - 1]!.x1 <= 200);
		assert.ok(horizontal[horizontal.length - 1]!.y1 <= 100);
		for (let i = 1; i < vertical.length; i += 1) {
			assert.equal(vertical[i]!.x1 - vertical[i - 1]!.x1, 64);
		}
		for (const line of vertical) {
			assert.equal(line.y1, 0);
			assert.equal(line.y2, 100);
		}
	});

	it("点阵都落在画布内", () => {
		const dots = buildDotGrid(300, 200, 56);
		assert.ok(dots.length > 0);
		for (const dot of dots) {
			assert.ok(dot.x >= 0 && dot.x <= 300);
			assert.ok(dot.y >= 0 && dot.y <= 200);
		}
	});
});

describe("命名与导出", () => {
	it("slugifyTitle 保留中英文、替换空格并兜底", () => {
		assert.equal(slugifyTitle("MeowRain 的 Blog!"), "meowrain-的-blog");
		assert.equal(slugifyTitle("   "), "cover");
		assert.equal(slugifyTitle("a/b:c*d?e"), "abcde");
		assert.ok(slugifyTitle("很长".repeat(40)).length <= 32);
	});

	it("buildFileName 形如 cover-<slug 或时间戳>.png", () => {
		const date = new Date(2026, 0, 2, 3, 4, 5);
		assert.equal(buildFileName({ title: "Hello World" }, { date }), "cover-hello-world.png");
		assert.equal(buildFileName({ title: "" }, { date }), "cover-20260102-030405.png");
		assert.equal(buildFileName({ title: "Mars" }, { date, extension: "png" }), "cover-mars.png");
		assert.match(buildFileName({ title: "x" }, { date, extension: "webp" }), /^cover-x-\d+\.webp$/);
	});

	it("buildExportSnippets 输出 Markdown / frontmatter / HTML", () => {
		const snippets = buildExportSnippets({ title: "标题" }, "https://img.example/a.png");
		assert.equal(snippets.markdown, "![标题](https://img.example/a.png)");
		assert.equal(snippets.frontmatter, "image: https://img.example/a.png");
		assert.ok(snippets.html.includes('src="https://img.example/a.png"'));
		// 空地址给占位链接，不产出坏语法
		const empty = buildExportSnippets({ title: "t" }, "  ");
		assert.ok(empty.markdown.includes("https://"));
	});

	it("fitPreviewScale 限制在容器宽高内且不超过 1", () => {
		assert.equal(fitPreviewScale(2400, 800, 2400, 800), 1);
		assert.ok(Math.abs(fitPreviewScale(2400, 800, 600, 1000) - 0.25) < 1e-9);
		assert.ok(Math.abs(fitPreviewScale(1920, 1080, 960, 400) - 400 / 1080) < 1e-9);
	});

	it("parseDimension 只接受范围内的整数，非法返回 null", () => {
		assert.equal(parseDimension("1920"), 1920);
		assert.equal(parseDimension(" 800.4 "), 800);
		assert.equal(parseDimension(1200), 1200);
		assert.equal(parseDimension(""), null);
		assert.equal(parseDimension("abc"), null);
		assert.equal(parseDimension(10), null);
		assert.equal(parseDimension(9999), null);
		assert.equal(parseDimension(null), null);
	});

	it("getPalette 找不到时回退第一个预设", () => {
		assert.equal(getPalette("missing").id, PALETTES[0]!.id);
	});
});
