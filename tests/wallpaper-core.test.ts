import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	BACKGROUND_PRESETS,
	DENSITY_OPTIONS,
	DIRECTION_OPTIONS,
	ICON_STROKE_WIDTH,
	ICON_VIEWBOX,
	LINE_WEIGHT_OPTIONS,
	MAX_DIMENSION,
	MIN_DIMENSION,
	PALETTES,
	SIZE_PRESETS,
	WALLPAPER_ICONS,
	WALLPAPER_STORAGE_KEY,
	type WallpaperConfig,
	buildFileName,
	colorAtPosition,
	createDefaultConfig,
	createSeededRandom,
	fitPreviewScale,
	generateLayout,
	getBackground,
	getPalette,
	gradientPosition,
	hexLuminance,
	hexToRgba,
	isHexColor,
	mixHex,
	normalizeHex,
	parseConfig,
	parseDimension,
	parseSeedInput,
	randomizeConfig,
	resolveBackgroundColors,
	resolveGradientStops,
	resolveLineWidth,
	resolvePresetId,
	sampleGradientColor,
	sanitizeConfig,
	serializeConfig,
} from "../src/utils/wallpaper-core.ts";

/** 校验 SVG path 语法：命令集合合法、参数个数符合指令元数、以 M 开头，并收集绝对坐标点 */
function inspectPathData(d: string): {
	valid: boolean;
	error?: string;
	points: Array<[number, number]>;
} {
	const arity: Record<string, number> = {
		M: 2,
		L: 2,
		H: 1,
		V: 1,
		C: 6,
		S: 4,
		Q: 4,
		T: 2,
		A: 7,
		Z: 0,
	};
	const tokens = d.match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)/g);
	if (!tokens || tokens.join("") !== d.replace(/\s+|,/g, "")) {
		return { valid: false, error: "包含非法字符", points: [] };
	}
	const points: Array<[number, number]> = [];
	let index = 0;
	let curX = 0;
	let curY = 0;
	let startX = 0;
	let startY = 0;
	let command = "";
	let first = true;

	const record = (x: number, y: number): void => {
		points.push([x, y]);
	};

	while (index < tokens.length) {
		const token = tokens[index] as string;
		if (/^[a-zA-Z]$/.test(token)) {
			const upper = token.toUpperCase();
			if (!(upper in arity)) {
				return { valid: false, error: `未知命令 ${token}`, points };
			}
			if (first && upper !== "M") {
				return { valid: false, error: "必须从 M 开始", points };
			}
			first = false;
			command = token;
			index += 1;
			if (upper === "Z") {
				curX = startX;
				curY = startY;
				continue;
			}
		} else if (!command) {
			return { valid: false, error: "缺少命令", points };
		}

		const upper = command.toUpperCase();
		const relative = command !== upper;
		const need = arity[upper] as number;
		const args: number[] = [];
		while (
			index < tokens.length &&
			!/^[a-zA-Z]$/.test(tokens[index] as string)
		) {
			args.push(Number(tokens[index]));
			index += 1;
		}
		if (args.length === 0 || args.length % need !== 0) {
			return { valid: false, error: `命令 ${command} 参数个数不对`, points };
		}

		for (let offset = 0; offset < args.length; offset += need) {
			const slice = args.slice(offset, offset + need);
			switch (upper) {
				case "M": {
					const x = (slice[0] as number) + (relative ? curX : 0);
					const y = (slice[1] as number) + (relative ? curY : 0);
					curX = x;
					curY = y;
					startX = x;
					startY = y;
					record(x, y);
					// 同一命令后续坐标对按 L 处理
					command = relative ? "l" : "L";
					break;
				}
				case "L": {
					curX = (slice[0] as number) + (relative ? curX : 0);
					curY = (slice[1] as number) + (relative ? curY : 0);
					record(curX, curY);
					break;
				}
				case "H": {
					curX = (slice[0] as number) + (relative ? curX : 0);
					record(curX, curY);
					break;
				}
				case "V": {
					curY = (slice[0] as number) + (relative ? curY : 0);
					record(curX, curY);
					break;
				}
				case "C": {
					for (let i = 0; i < 6; i += 2) {
						record(
							(slice[i] as number) + (relative ? curX : 0),
							(slice[i + 1] as number) + (relative ? curY : 0),
						);
					}
					curX = (slice[4] as number) + (relative ? curX : 0);
					curY = (slice[5] as number) + (relative ? curY : 0);
					break;
				}
				case "S":
				case "Q": {
					for (let i = 0; i < 4; i += 2) {
						record(
							(slice[i] as number) + (relative ? curX : 0),
							(slice[i + 1] as number) + (relative ? curY : 0),
						);
					}
					curX = (slice[2] as number) + (relative ? curX : 0);
					curY = (slice[3] as number) + (relative ? curY : 0);
					break;
				}
				case "T": {
					curX = (slice[0] as number) + (relative ? curX : 0);
					curY = (slice[1] as number) + (relative ? curY : 0);
					record(curX, curY);
					break;
				}
				case "A": {
					if (
						(slice[3] !== 0 && slice[3] !== 1) ||
						(slice[4] !== 0 && slice[4] !== 1)
					) {
						return {
							valid: false,
							error: "arc 标志位必须是 0 或 1",
							points,
						};
					}
					curX = (slice[5] as number) + (relative ? curX : 0);
					curY = (slice[6] as number) + (relative ? curY : 0);
					record(curX, curY);
					break;
				}
				default:
					return { valid: false, error: `不支持 ${upper}`, points };
			}
		}
	}
	return { valid: true, points };
}

describe("线稿图标库", () => {
	it("至少 30 个图标，id 唯一且都有中文名", () => {
		assert.ok(WALLPAPER_ICONS.length >= 30, `只有 ${WALLPAPER_ICONS.length} 个图标`);
		const ids = new Set(WALLPAPER_ICONS.map((icon) => icon.id));
		assert.equal(ids.size, WALLPAPER_ICONS.length);
		for (const icon of WALLPAPER_ICONS) {
			assert.ok(icon.id.length > 0);
			assert.ok(icon.label.length > 0);
			assert.ok(icon.paths.length > 0, `${icon.id} 没有 path`);
		}
	});

	it("覆盖任务列出的代表性涂鸦图案", () => {
		const ids = WALLPAPER_ICONS.map((icon) => icon.id);
		for (const wanted of [
			"octopus",
			"crab",
			"ghost",
			"yarn",
			"camera",
			"glasses",
			"star",
			"bone",
			"guitar",
			"paw",
			"paper-plane",
			"plant",
			"cat",
			"coffee",
			"gamepad",
			"moon",
			"bolt",
			"heart",
			"headphones",
			"wifi",
			"code",
			"gear",
			"rocket",
			"planet",
			"skull",
			"dino",
			"crown",
			"diamond",
			"umbrella",
			"flower",
			"cactus",
			"dice",
			"pencil",
			"book",
			"pizza",
			"mushroom",
			"icecream",
		]) {
			assert.ok(ids.includes(wanted), `缺少图标 ${wanted}`);
		}
	});

	it("所有 path 语法合法、坐标落在 24 视口附近", () => {
		for (const icon of WALLPAPER_ICONS) {
			for (const d of icon.paths) {
				const result = inspectPathData(d);
				assert.ok(result.valid, `${icon.id}: ${result.error} -> ${d}`);
				assert.ok(result.points.length > 0, `${icon.id} 空 path`);
				for (const [x, y] of result.points) {
					assert.ok(
						x >= -2 && x <= 27 && y >= -2 && y <= 27,
						`${icon.id} 坐标越界: (${x}, ${y}) in ${d}`,
					);
				}
			}
		}
	});

	it("基准视口与线宽常量保持约定", () => {
		assert.equal(ICON_VIEWBOX, 24);
		assert.equal(ICON_STROKE_WIDTH, 1.8);
	});
});

describe("配色与底色预设", () => {
	it("至少有 4 套渐变配色，id 唯一、颜色都是合法 #rrggbb", () => {
		assert.ok(PALETTES.length >= 4);
		const ids = PALETTES.map((palette) => palette.id);
		assert.equal(new Set(ids).size, ids.length);
		for (const palette of PALETTES) {
			assert.ok(palette.name.length > 0);
			assert.ok(palette.stops.length >= 1);
			for (const color of palette.stops) {
				assert.ok(isHexColor(color), `${palette.id}: ${color}`);
				assert.equal(normalizeHex(color)?.length, 7);
			}
		}
	});

	it("包含截图款 青绿→蓝→紫→粉 配色", () => {
		const aura = PALETTES.find((palette) => palette.id === "aura");
		assert.ok(aura);
		assert.equal(aura.stops.length, 4);
	});

	it("底色预设包含深炭、纯黑、深蓝、深紫、米白浅色", () => {
		const names = BACKGROUND_PRESETS.map((preset) => preset.name);
		assert.ok(names.some((name) => name.includes("炭")));
		assert.ok(names.some((name) => name.includes("纯黑")));
		assert.ok(names.some((name) => name.includes("蓝")));
		assert.ok(names.some((name) => name.includes("紫")));
		assert.ok(names.some((name) => name.includes("浅色")));
		for (const preset of BACKGROUND_PRESETS) {
			assert.equal(preset.colors.length, 2);
			for (const color of preset.colors) {
				assert.ok(isHexColor(color));
			}
		}
		// 默认炭黑底色亮度要足够低
		assert.ok(hexLuminance(getBackground("charcoal").colors[0]) < 0.05);
		// 米白浅色底色亮度要足够高
		assert.ok(hexLuminance(getBackground("cream").colors[0]) > 0.7);
	});

	it("方向 / 密度 / 线宽选项完整", () => {
		assert.deepEqual(
			DIRECTION_OPTIONS.map((option) => option.id),
			["horizontal", "vertical", "radial"],
		);
		assert.equal(DENSITY_OPTIONS.length, 3);
		assert.equal(LINE_WEIGHT_OPTIONS.length, 3);
		assert.ok(resolveLineWidth("thin") < resolveLineWidth("medium"));
		assert.ok(resolveLineWidth("medium") < resolveLineWidth("thick"));
		assert.equal(resolveLineWidth("medium"), ICON_STROKE_WIDTH);
	});

	it("normalizeHex / mixHex / hexToRgba 行为正确", () => {
		assert.equal(normalizeHex("#ABC"), "#aabbcc");
		assert.equal(normalizeHex(" ff0080 "), "#ff0080");
		assert.equal(normalizeHex("#12"), null);
		assert.equal(normalizeHex(123), null);
		assert.equal(mixHex("#000000", "#ffffff", 0), "#000000");
		assert.equal(mixHex("#000000", "#ffffff", 1), "#ffffff");
		assert.equal(mixHex("#000000", "#ffffff", 0.5), "#808080");
		assert.equal(hexToRgba("#ff0000", 0.5), "rgba(255, 0, 0, 0.500)");
		assert.equal(hexToRgba("#zzzzzz", 9), "rgba(0, 0, 0, 1.000)");
	});

	it("resolveGradientStops / resolveBackgroundColors 支持预设与自定义", () => {
		const config = createDefaultConfig();
		assert.deepEqual(
			resolveGradientStops(config),
			[...getPalette(config.paletteId).stops],
		);
		const custom = resolveGradientStops({
			paletteId: "custom",
			customStart: "#112233",
			customEnd: "#445566",
		});
		assert.equal(custom.length, 3);
		assert.equal(custom[0], "#112233");
		assert.equal(custom[2], "#445566");
		assert.ok(isHexColor(custom[1]));

		const broken = resolveGradientStops({
			paletteId: "custom",
			customStart: "bad",
			customEnd: "#xyz",
		});
		for (const color of broken) assert.ok(isHexColor(color));

		const bg = resolveBackgroundColors({
			backgroundId: "custom",
			customBackground: "#101820",
		});
		assert.equal(bg[0], "#101820");
		assert.ok(isHexColor(bg[1]));
		const fallbackBg = resolveBackgroundColors({
			backgroundId: "custom",
			customBackground: "nope",
		});
		assert.equal(fallbackBg[0], "#0f141b");
		assert.deepEqual(
			resolveBackgroundColors({
				backgroundId: "navy",
				customBackground: "#000000",
			}),
			[...getBackground("navy").colors],
		);
	});

	it("渐变位置计算与取色在期望范围内", () => {
		assert.equal(gradientPosition(0, 0, 100, 50, "horizontal"), 0);
		assert.equal(gradientPosition(100, 0, 100, 50, "horizontal"), 1);
		assert.equal(gradientPosition(0, 50, 100, 50, "vertical"), 1);
		assert.equal(gradientPosition(50, 25, 100, 50, "radial"), 0);
		const corner = gradientPosition(100, 50, 100, 50, "radial");
		assert.ok(Math.abs(corner - 1) < 1e-6);
		// 越界夹紧
		assert.equal(gradientPosition(-50, 0, 100, 50, "horizontal"), 0);

		const stops = ["#000000", "#ffffff"];
		assert.equal(sampleGradientColor(stops, 0), "#000000");
		assert.equal(sampleGradientColor(stops, 1), "#ffffff");
		assert.equal(sampleGradientColor(["#abcdef"], 0.7), "#abcdef");
		assert.equal(sampleGradientColor([], 0.5), "#ffffff");
		const mid = colorAtPosition(stops, 50, 0, 100, 50, "horizontal");
		assert.equal(mid, "#808080");
	});
});

describe("默认配置与容错校验", () => {
	it("createDefaultConfig 返回合法默认值", () => {
		const config = createDefaultConfig();
		assert.equal(config.width, 1920);
		assert.equal(config.height, 1080);
		assert.equal(config.presetId, "desktop");
		assert.equal(config.paletteId, "aura");
		assert.equal(config.backgroundId, "charcoal");
		assert.equal(config.direction, "horizontal");
		assert.equal(config.density, "medium");
		assert.equal(config.lineWeight, "medium");
		assert.ok(config.minSize >= 18 && config.maxSize <= 72);
		assert.equal(
			serializeConfig(config),
			serializeConfig(sanitizeConfig(config)),
		);
		assert.equal(WALLPAPER_STORAGE_KEY, "meowrain.wallpaper.v2");
	});

	it("sanitizeConfig 对损坏 / 非对象输入回退默认", () => {
		const defaults = createDefaultConfig();
		assert.deepEqual(sanitizeConfig(null), defaults);
		assert.deepEqual(sanitizeConfig("broken"), defaults);
		assert.deepEqual(sanitizeConfig([1, 2, 3]), defaults);
		assert.deepEqual(sanitizeConfig(42), defaults);
	});

	it("sanitizeConfig 逐字段容错并夹紧范围", () => {
		const defaults = createDefaultConfig();
		const result = sanitizeConfig({
			width: 99999,
			height: 12,
			presetId: "hacked",
			paletteId: "not-exist",
			customStart: "nope",
			customEnd: "#123456",
			backgroundId: "unknown",
			customBackground: "red",
			direction: "diagonal",
			density: "insane",
			lineWeight: "ultra",
			glow: "yes",
			particles: false,
			minSize: "big",
			maxSize: Number.NaN,
			seed: Number.NaN,
		});
		assert.equal(result.width, MAX_DIMENSION);
		assert.equal(result.height, MIN_DIMENSION);
		assert.equal(result.presetId, "custom");
		assert.equal(result.paletteId, defaults.paletteId);
		assert.equal(result.customStart, defaults.customStart);
		assert.equal(result.customEnd, "#123456");
		assert.equal(result.backgroundId, defaults.backgroundId);
		assert.equal(result.customBackground, defaults.customBackground);
		assert.equal(result.direction, defaults.direction);
		assert.equal(result.density, defaults.density);
		assert.equal(result.lineWeight, defaults.lineWeight);
		assert.equal(result.glow, defaults.glow);
		assert.equal(result.particles, false);
		assert.equal(result.minSize, defaults.minSize);
		assert.equal(result.maxSize, defaults.maxSize);
		assert.equal(result.seed, defaults.seed);
	});

	it("宽高命中预设时自动同步 presetId", () => {
		const result = sanitizeConfig({
			...createDefaultConfig(),
			width: 1080,
			height: 1080,
			presetId: "desktop",
		});
		assert.equal(result.presetId, "square");
		assert.equal(resolvePresetId(999, 999), "custom");
	});

	it("minSize / maxSize 颠倒时自动纠正为合法区间", () => {
		const result = sanitizeConfig({
			...createDefaultConfig(),
			minSize: 90,
			maxSize: 30,
		});
		assert.ok(result.minSize <= result.maxSize);
		assert.ok(result.minSize >= 12 && result.maxSize <= 160);
		const extreme = sanitizeConfig({
			...createDefaultConfig(),
			minSize: 1000,
			maxSize: -5,
		});
		assert.ok(extreme.minSize <= extreme.maxSize);
	});

	it("parseConfig 对空串 / 坏 JSON 回退默认，正常 JSON 恢复字段", () => {
		assert.deepEqual(parseConfig(null), createDefaultConfig());
		assert.deepEqual(parseConfig("   "), createDefaultConfig());
		assert.deepEqual(parseConfig("{not json"), createDefaultConfig());
		assert.deepEqual(parseConfig("[]"), createDefaultConfig());

		const custom: WallpaperConfig = {
			...createDefaultConfig(),
			density: "high",
			lineWeight: "thick",
			glow: false,
			seed: 12345,
			direction: "radial",
		};
		const restored = parseConfig(serializeConfig(custom));
		assert.equal(restored.density, "high");
		assert.equal(restored.lineWeight, "thick");
		assert.equal(restored.glow, false);
		assert.equal(restored.seed, 12345);
		assert.equal(restored.direction, "radial");
	});

	it("parseSeedInput 只接受 uint32 整数", () => {
		assert.equal(parseSeedInput("42"), 42);
		assert.equal(parseSeedInput(" 0007 "), 7);
		assert.equal(parseSeedInput(123), 123);
		assert.equal(parseSeedInput("4294967295"), 4294967295);
		assert.equal(parseSeedInput("4294967296"), null);
		assert.equal(parseSeedInput("-1"), null);
		assert.equal(parseSeedInput("abc"), null);
		assert.equal(parseSeedInput(""), null);
		assert.equal(parseSeedInput(Number.NaN), null);
		assert.equal(parseSeedInput(1.9), 1);
		assert.equal(parseSeedInput(null), null);
	});
});

describe("尺寸预设", () => {
	it("覆盖任务要求的五种尺寸", () => {
		const sizes = SIZE_PRESETS.map(
			(preset) => `${preset.width}x${preset.height}`,
		);
		for (const wanted of [
			"1920x1080",
			"1440x2560",
			"1080x2400",
			"1080x1080",
			"2400x800",
		]) {
			assert.ok(sizes.includes(wanted), `缺少尺寸 ${wanted}`);
		}
	});

	it("每项都有唯一 id、正整数宽高与非空说明", () => {
		const ids = SIZE_PRESETS.map((preset) => preset.id);
		assert.equal(new Set(ids).size, ids.length);
		for (const preset of SIZE_PRESETS) {
			assert.ok(preset.label.length > 0);
			assert.ok(preset.note.length > 0);
			assert.ok(preset.width > 0 && preset.height > 0);
			assert.ok(
				preset.width >= MIN_DIMENSION &&
					preset.width <= MAX_DIMENSION &&
					preset.height >= MIN_DIMENSION &&
					preset.height <= MAX_DIMENSION,
			);
		}
	});

	it("parseDimension 只接受 320~4096 的整数，非法返回 null", () => {
		assert.equal(parseDimension("1920"), 1920);
		assert.equal(parseDimension(" 800.4 "), 800);
		assert.equal(parseDimension(1200), 1200);
		assert.equal(parseDimension(320), 320);
		assert.equal(parseDimension(4096), 4096);
		assert.equal(parseDimension(""), null);
		assert.equal(parseDimension("abc"), null);
		assert.equal(parseDimension(319), null);
		assert.equal(parseDimension(4097), null);
		assert.equal(parseDimension(null), null);
	});

	it("fitPreviewScale 限制在容器宽高内且不超过 1", () => {
		assert.equal(fitPreviewScale(1920, 1080, 1920, 1080), 1);
		assert.equal(fitPreviewScale(1920, 1080, 600, 1000), 600 / 1920);
		assert.equal(fitPreviewScale(1080, 2400, 600, 500), 500 / 2400);
	});
});

describe("种子 PRNG 与随机化", () => {
	it("同一种子的伪随机序列可复现，不同种子不同", () => {
		const a = createSeededRandom(42);
		const b = createSeededRandom(42);
		for (let i = 0; i < 8; i += 1) assert.equal(a(), b());
		assert.notEqual(createSeededRandom(1)(), createSeededRandom(2)());
		for (let i = 0; i < 100; i += 1) {
			const value = createSeededRandom(12345 + i)();
			assert.ok(value >= 0 && value < 1);
		}
	});

	it("randomizeConfig 换种子 / 配色 / 底色 / 方向，产物始终合法", () => {
		const base = createDefaultConfig();
		const next = randomizeConfig(base, () => 0.5);
		assert.notEqual(next.paletteId, base.paletteId);
		assert.notEqual(next.backgroundId, base.backgroundId);
		assert.notEqual(next.direction, base.direction);
		assert.notEqual(next.seed, base.seed);
		assert.ok(PALETTES.some((palette) => palette.id === next.paletteId));
		assert.equal(
			serializeConfig(next),
			serializeConfig(sanitizeConfig(next)),
		);

		const extreme = randomizeConfig(base, () => 1);
		assert.equal(
			serializeConfig(extreme),
			serializeConfig(sanitizeConfig(extreme)),
		);
	});
});

describe("图标散布布局", () => {
	it("同一种子布局完全一致，不同种子布局不同", () => {
		const config = createDefaultConfig();
		const first = generateLayout(config);
		const second = generateLayout(config);
		assert.deepEqual(first, second);
		assert.deepEqual(first.particles, second.particles);
		const other = generateLayout({ ...config, seed: config.seed + 1 });
		assert.notDeepEqual(first.icons, other.icons);
	});

	it("1920×1080 默认配置下图标数量充足且均匀", () => {
		const layout = generateLayout(createDefaultConfig());
		assert.equal(layout.width, 1920);
		assert.equal(layout.height, 1080);
		assert.ok(layout.icons.length >= 120, `图标太少: ${layout.icons.length}`);
		assert.ok(layout.icons.length <= 900, `图标太多: ${layout.icons.length}`);
	});

	it("每个图标都在画布内、尺寸与旋转在范围内、下标合法", () => {
		const config: WallpaperConfig = {
			...createDefaultConfig(),
			width: 1440,
			height: 2560,
			seed: 99,
		};
		const layout = generateLayout(config);
		assert.ok(layout.icons.length > 0);
		for (const icon of layout.icons) {
			assert.ok(icon.iconIndex >= 0 && icon.iconIndex < WALLPAPER_ICONS.length);
			assert.ok(icon.size >= config.minSize - 1e-9);
			assert.ok(icon.size <= config.maxSize + 1e-9);
			assert.ok(icon.rotation >= -25 - 1e-9 && icon.rotation <= 25 + 1e-9);
			const half = icon.size * 0.75;
			assert.ok(icon.x - half >= -1e-6, `越界左: ${icon.x - half}`);
			assert.ok(icon.x + half <= config.width + 1e-6, "越界右");
			assert.ok(icon.y - half >= -1e-6, "越界上");
			assert.ok(icon.y + half <= config.height + 1e-6, "越界下");
		}
	});

	it("粒子可选，启用时全部落在画布内", () => {
		const config = createDefaultConfig();
		const withParticles = generateLayout({ ...config, particles: true });
		const withoutParticles = generateLayout({ ...config, particles: false });
		assert.ok(withParticles.particles.length > 0);
		assert.equal(withoutParticles.particles.length, 0);
		for (const particle of withParticles.particles) {
			assert.ok(particle.x >= 0 && particle.x <= config.width);
			assert.ok(particle.y >= 0 && particle.y <= config.height);
			assert.ok(particle.radius > 0 && particle.radius < 12);
			assert.ok(particle.alpha > 0 && particle.alpha <= 1);
			assert.ok(particle.kind === "dot" || particle.kind === "spark");
		}
	});

	it("密度越高图标总数越多（多组种子平均）", () => {
		const base = {
			...createDefaultConfig(),
			particles: false,
		};
		let low = 0;
		let high = 0;
		for (let seed = 1; seed <= 12; seed += 1) {
			low += generateLayout({ ...base, density: "low", seed }).icons.length;
			high += generateLayout({ ...base, density: "high", seed }).icons.length;
		}
		assert.ok(high > low, `high=${high} low=${low}`);
	});

	it("不同种子的图标下标会变化、不是永远同一个", () => {
		const indices = new Set<number>();
		const layout = generateLayout({
			...createDefaultConfig(),
			seed: 7,
			particles: false,
		});
		for (const icon of layout.icons.slice(0, 60)) indices.add(icon.iconIndex);
		assert.ok(indices.size >= 20, `变化的图标种类太少: ${indices.size}`);
	});

	it("极端尺寸（最小 320×320、最小范围）不崩溃且仍在画布内", () => {
		const config: WallpaperConfig = {
			...createDefaultConfig(),
			width: 320,
			height: 320,
			minSize: 12,
			maxSize: 12,
			seed: 3,
		};
		const layout = generateLayout(config);
		assert.ok(layout.icons.length >= 1);
		for (const icon of layout.icons) {
			assert.ok(icon.x >= 0 && icon.x <= 320);
			assert.ok(icon.y >= 0 && icon.y <= 320);
		}
	});
});

describe("导出命名", () => {
	it("buildFileName 形如 tg-wallpaper-<seed>.png / .webp", () => {
		assert.equal(buildFileName({ seed: 20261229 }), "tg-wallpaper-20261229.png");
		assert.equal(
			buildFileName({ seed: 42 }, "webp"),
			"tg-wallpaper-42.webp",
		);
		assert.equal(
			buildFileName({ seed: 42 }, "png"),
			"tg-wallpaper-42.png",
		);
	});
});
