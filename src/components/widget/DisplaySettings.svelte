<script lang="ts">
import { AUTO_MODE, DARK_MODE, LIGHT_MODE } from "@constants/constants";
import Icon from "@iconify/svelte";
import {
	READING_LAYOUT_OPTIONS,
	type ReadingLayout,
} from "@utils/reading-layout-core";
import {
	FALLING_EFFECT_OPTIONS,
	getBgBlur,
	getCardOpacity,
	getDefaultCardOpacity,
	getDefaultHue,
	getDevMode,
	getDevServer,
	getFallingEffect,
	getHideBg,
	getHue,
	getRainbowMode,
	getRainbowSpeed,
	getReadingContentWidth,
	getReadingFontSize,
	getReadingLayout,
	getReadingLineHeight,
	getStoredTheme,
	setBgBlur,
	setBgHueRotate,
	setCardOpacity,
	setDevMode,
	setDevServer,
	setFallingEffect,
	setHideBg,
	setHue,
	setRainbowMode,
	setRainbowSpeed,
	setReadingContentWidth,
	setReadingFontSize,
	setReadingLayout,
	setReadingLineHeight,
	setTheme,
} from "@utils/setting-utils";
import type { FallingEffectType } from "@utils/setting-utils";
import { onMount } from "svelte";

let hue = getHue();
let theme = getStoredTheme();
let isRainbowMode = getRainbowMode();
let rainbowSpeed = getRainbowSpeed();
let bgBlur = getBgBlur();
let hideBg = getHideBg();
let isDevMode = getDevMode();
let devServer = getDevServer();
let fallingEffect: FallingEffectType = getFallingEffect();
let readingFontSize = getReadingFontSize();
let readingLineHeight = getReadingLineHeight();
let readingContentWidth = getReadingContentWidth();
let readingLayout: ReadingLayout = getReadingLayout();
let cardOpacity = getCardOpacity();
let rootFontSize = 16;
let animationId: number;
let lastUpdate = 0;
let rainbowHue = 0; // Independent hue for background rotation

const defaultHue = getDefaultHue();

function resetHue() {
	hue = getDefaultHue();
}

$: if ((hue || hue === 0) && !isRainbowMode) {
	setHue(hue);
}

$: {
	setBgBlur(bgBlur);
}

// 只应用不落盘：拖滑杆时 on:input 负责保存，重置按钮清掉 localStorage 后不会被这条覆盖
$: {
	setCardOpacity(cardOpacity, false);
}

const defaultCardOpacity = getDefaultCardOpacity();

function resetCardOpacity() {
	cardOpacity = defaultCardOpacity;
	// 清除手动值，让下次直接走配置里的默认透明度
	localStorage.removeItem("card-opacity");
	setCardOpacity(cardOpacity, false);
}

function onCardOpacityChange(event: Event) {
	const value = (event.currentTarget as HTMLInputElement).valueAsNumber;
	if (Number.isFinite(value)) setCardOpacity(value);
}

function switchTheme(newTheme: string) {
	theme = newTheme;
	setTheme(newTheme);
}

function updateRainbow() {
	if (!isRainbowMode) return;

	hue = (hue + rainbowSpeed * 0.05) % 360;
	setHue(hue, false);

	animationId = requestAnimationFrame(updateRainbow);
}

function toggleRainbow() {
	isRainbowMode = !isRainbowMode;
	setRainbowMode(isRainbowMode);

	if (isRainbowMode) {
		lastUpdate = performance.now();
		rainbowHue = 0; // Reset rotation start
		animationId = requestAnimationFrame(updateRainbow);
	} else {
		cancelAnimationFrame(animationId);
		// Reset background rotation to 0 when stopped
		setBgHueRotate(0);
	}
}

function toggleHideBg() {
	hideBg = !hideBg;
	setHideBg(hideBg);
}

function toggleDevMode() {
	isDevMode = !isDevMode;
	setDevMode(isDevMode);
}

function toggleFallingEffect() {
	fallingEffect = fallingEffect === "off" ? "sakura" : "off";
	setFallingEffect(fallingEffect);
}

function selectFallingEffect(
	value: (typeof FALLING_EFFECT_OPTIONS)[number]["value"],
) {
	fallingEffect = value;
	setFallingEffect(value);
}

function onDevServerChange() {
	setDevServer(devServer);
}

function onSpeedChange() {
	setRainbowSpeed(rainbowSpeed);
}

function onReadingFontSizeChange() {
	setReadingFontSize(readingFontSize);
}

function onReadingLineHeightChange() {
	setReadingLineHeight(readingLineHeight);
}

function onReadingContentWidthChange() {
	setReadingContentWidth(readingContentWidth);
}

function selectReadingLayout(layout: ReadingLayout) {
	readingLayout = layout;
	setReadingLayout(layout);
}

function onLayoutChange(event: Event) {
	// 退出按钮 / Esc 快捷键也能改布局，面板里的选中态要跟着走
	readingLayout =
		(event as CustomEvent<ReadingLayout>).detail ?? getReadingLayout();
}

function updateRootFontSize() {
	rootFontSize =
		Number.parseFloat(getComputedStyle(document.documentElement).fontSize) ||
		16;
}

onMount(() => {
	updateRootFontSize();
	window.addEventListener("resize", updateRootFontSize);
	window.addEventListener("reading-layout-change", onLayoutChange);
	if (isRainbowMode) {
		updateRainbow();
	}
	return () => {
		window.removeEventListener("resize", updateRootFontSize);
		window.removeEventListener("reading-layout-change", onLayoutChange);
		if (animationId) cancelAnimationFrame(animationId);
	};
});
</script>

<div id="display-setting" class="float-panel float-panel-closed absolute transition-all w-80 right-4 px-4 py-4"
     style="max-height: calc(100vh - 6rem); overflow-y: auto;">
    <div class="flex flex-row gap-2 mb-3 items-center justify-between">
        <div class="flex gap-2 font-bold text-lg text-neutral-900 dark:text-neutral-100 transition relative ml-3
            before:w-1 before:h-4 before:rounded-md before:bg-[var(--primary)]
            before:absolute before:-left-3 before:top-[0.33rem]"
        >
            主题模式
        </div>
        <div class="flex gap-1">
            <button aria-label="Light Mode"
                class="w-10 h-7 rounded-md transition flex items-center justify-center active:scale-90
                {theme === LIGHT_MODE ? 'bg-[var(--primary)] text-white' : 'bg-[var(--btn-regular-bg)] text-[var(--btn-content)] hover:bg-[var(--btn-regular-bg-hover)]'}"
                on:click={() => switchTheme(LIGHT_MODE)}
            >
                <Icon icon="material-symbols:wb-sunny-rounded" class="text-[1.1rem]"></Icon>
            </button>
            <button aria-label="Dark Mode"
                class="w-10 h-7 rounded-md transition flex items-center justify-center active:scale-90
                {theme === DARK_MODE ? 'bg-[var(--primary)] text-white' : 'bg-[var(--btn-regular-bg)] text-[var(--btn-content)] hover:bg-[var(--btn-regular-bg-hover)]'}"
                on:click={() => switchTheme(DARK_MODE)}
            >
                <Icon icon="material-symbols:dark-mode-rounded" class="text-[1.1rem]"></Icon>
            </button>
            <button aria-label="Auto Mode"
                class="w-10 h-7 rounded-md transition flex items-center justify-center active:scale-90
                {theme === AUTO_MODE ? 'bg-[var(--primary)] text-white' : 'bg-[var(--btn-regular-bg)] text-[var(--btn-content)] hover:bg-[var(--btn-regular-bg-hover)]'}"
                on:click={() => switchTheme(AUTO_MODE)}
            >
                <Icon icon="material-symbols:hdr-auto-rounded" class="text-[1.1rem]"></Icon>
            </button>
        </div>
    </div>

    <div class="flex flex-row gap-2 mb-3 items-center justify-between">
        <div class="flex gap-2 font-bold text-lg text-neutral-900 dark:text-neutral-100 transition relative ml-3
            before:w-1 before:h-4 before:rounded-md before:bg-[var(--primary)]
            before:absolute before:-left-3 before:top-[0.33rem]"
        >
            主题色彩
            <button aria-label="Reset to Default" class="btn-regular w-7 h-7 rounded-md  active:scale-90"
                    class:opacity-0={hue === defaultHue} class:pointer-events-none={hue === defaultHue} on:click={resetHue}>
                <div class="text-[var(--btn-content)]">
                    <Icon icon="fa6-solid:arrow-rotate-left" class="text-[0.875rem]"></Icon>
                </div>
            </button>
        </div>
        <div class="flex gap-1">
            <input aria-label="Hue Value" id="hueValue" type="number" min="0" max="360" value={Math.round(hue)} on:input={(e) => hue = e.currentTarget.valueAsNumber} disabled={isRainbowMode}
                   class="transition bg-[var(--btn-regular-bg)] w-12 h-7 rounded-md text-center font-bold text-sm text-[var(--btn-content)] outline-none"
            />
        </div>
    </div>
    <div class="w-full h-6 px-1 bg-[oklch(0.80_0.10_0)] dark:bg-[oklch(0.70_0.10_0)] rounded select-none mb-3">
        <input aria-label="主题色彩" type="range" min="0" max="360" bind:value={hue} disabled={isRainbowMode}
               class="slider" id="colorSlider" step="1" style="width: 100%">
    </div>

    <div class="flex flex-row gap-2 mb-2 items-center justify-between">
        <div class="flex gap-2 font-bold text-lg text-neutral-900 dark:text-neutral-100 transition relative ml-3
            before:w-1 before:h-4 before:rounded-md before:bg-[var(--primary)]
            before:absolute before:-left-3 before:top-[0.33rem]"
        >
            阅读排版
        </div>
        <span class="text-xs text-black/40 dark:text-white/40">正文</span>
    </div>

    <div class="grid grid-cols-3 gap-1 mb-3 ml-3 mr-1">
        {#each READING_LAYOUT_OPTIONS as opt (opt.value)}
        <button aria-label={opt.label} title={opt.description}
            class="flex flex-col items-center justify-center gap-1 h-14 rounded-md transition active:scale-95
            {readingLayout === opt.value ? 'bg-[var(--primary)] text-white' : 'bg-[var(--btn-regular-bg)] text-[var(--btn-content)] hover:bg-[var(--btn-regular-bg-hover)]'}"
            on:click={() => selectReadingLayout(opt.value)}
        >
            <Icon icon={opt.icon} class="text-[1.125rem]"></Icon>
            <span class="text-xs font-bold leading-none">{opt.label}</span>
        </button>
        {/each}
    </div>

    <div class="flex items-center justify-between mb-1 ml-3">
        <span class="text-sm font-bold text-black/75 dark:text-white/75">字号</span>
        <span class="text-xs tabular-nums text-black/40 dark:text-white/40">{Math.round(readingFontSize * rootFontSize)}px</span>
    </div>
    <div class="w-full h-6 px-1 bg-[var(--btn-regular-bg)] rounded select-none mb-2">
        <input aria-label="正文字号" type="range" min="0.875" max="1.35" step="0.0625"
               bind:value={readingFontSize} on:input={onReadingFontSizeChange}
               class="slider" style="width: 100%">
    </div>

    <div class="flex items-center justify-between mb-1 ml-3">
        <span class="text-sm font-bold text-black/75 dark:text-white/75">行距</span>
        <span class="text-xs tabular-nums text-black/40 dark:text-white/40">{readingLineHeight.toFixed(2)}</span>
    </div>
    <div class="w-full h-6 px-1 bg-[var(--btn-regular-bg)] rounded select-none mb-2">
        <input aria-label="正文行距" type="range" min="1.4" max="2.2" step="0.05"
               bind:value={readingLineHeight} on:input={onReadingLineHeightChange}
               class="slider" style="width: 100%">
    </div>

    <div class="flex items-center justify-between mb-1 ml-3">
        <span class="text-sm font-bold text-black/75 dark:text-white/75">正文宽度</span>
        <span class="text-xs tabular-nums text-black/40 dark:text-white/40">{Math.round(readingContentWidth * rootFontSize)}px</span>
    </div>
    <div class="w-full h-6 px-1 bg-[var(--btn-regular-bg)] rounded select-none mb-3">
        <input aria-label="正文宽度" type="range" min="34" max="50" step="1"
               bind:value={readingContentWidth} on:input={onReadingContentWidthChange}
               class="slider" style="width: 100%">
    </div>

    <div class="flex flex-row gap-2 mb-3 items-center justify-between">
        <div class="flex gap-2 font-bold text-lg text-neutral-900 dark:text-neutral-100 transition relative ml-3
            before:w-1 before:h-4 before:rounded-md before:bg-[var(--primary)]
            before:absolute before:-left-3 before:top-[0.33rem]"
        >
            禁用背景
        </div>
        <input type="checkbox" class="toggle-switch" checked={hideBg} on:change={toggleHideBg} />
    </div>

    <div class="flex flex-row gap-2 mb-3 items-center justify-between">
        <div class="flex gap-2 font-bold text-lg text-neutral-900 dark:text-neutral-100 transition relative ml-3
            before:w-1 before:h-4 before:rounded-md before:bg-[var(--primary)]
            before:absolute before:-left-3 before:top-[0.33rem]"
        >
            彩虹模式
        </div>
        <input type="checkbox" class="toggle-switch" checked={isRainbowMode} on:change={toggleRainbow} />
    </div>

    {#if isRainbowMode}
    <div class="flex flex-row gap-2 mb-3 items-center justify-between transition-all" >
        <div class="flex gap-2 font-bold text-lg text-neutral-900 dark:text-neutral-100 transition relative ml-3
            before:w-1 before:h-4 before:rounded-md before:bg-[var(--primary)]
            before:absolute before:-left-3 before:top-[0.33rem]"
        >
            变换速率
        </div>
        <div class="flex gap-1">
             <div class="transition bg-[var(--btn-regular-bg)] w-10 h-7 rounded-md flex justify-center
            font-bold text-sm items-center text-[var(--btn-content)]">
                {rainbowSpeed}
            </div>
        </div>
    </div>
    <div class="w-full h-6 px-1 bg-[var(--btn-regular-bg)] rounded select-none">
        <input aria-label="变换速率" type="range" min="1" max="100" bind:value={rainbowSpeed} on:change={onSpeedChange}
               class="slider" step="1" style="width: 100%">
    </div>
    {/if}

    <div class="flex flex-row gap-2 mb-3 mt-3 items-center justify-between">
        <div class="flex gap-2 font-bold text-lg text-neutral-900 dark:text-neutral-100 transition relative ml-3
            before:w-1 before:h-4 before:rounded-md before:bg-[var(--primary)]
            before:absolute before:-left-3 before:top-[0.33rem]"
        >
            卡片透明度
            <button aria-label="Reset Card Opacity" class="btn-regular w-7 h-7 rounded-md  active:scale-90"
                    class:opacity-0={Math.abs(cardOpacity - defaultCardOpacity) < 0.005}
                    class:pointer-events-none={Math.abs(cardOpacity - defaultCardOpacity) < 0.005}
                    on:click={resetCardOpacity}>
                <div class="text-[var(--btn-content)]">
                    <Icon icon="fa6-solid:arrow-rotate-left" class="text-[0.875rem]"></Icon>
                </div>
            </button>
        </div>
        <div class="flex gap-1">
            <div class="transition bg-[var(--btn-regular-bg)] w-12 h-7 rounded-md flex justify-center
            font-bold text-sm items-center text-[var(--btn-content)]">
                {Math.round(cardOpacity * 100)}%
            </div>
        </div>
    </div>
    <div class="w-full h-6 px-1 bg-[var(--btn-regular-bg)] rounded select-none mb-3">
        <input aria-label="卡片透明度" type="range" min="0.1" max="0.95" bind:value={cardOpacity}
               on:input={onCardOpacityChange} class="slider" step="0.01" style="width: 100%">
    </div>

    <div class="flex flex-row gap-2 mb-3 mt-3 items-center justify-between">
        <div class="flex gap-2 font-bold text-lg text-neutral-900 dark:text-neutral-100 transition relative ml-3
            before:w-1 before:h-4 before:rounded-md before:bg-[var(--primary)]
            before:absolute before:-left-3 before:top-[0.33rem]"
        >
            背景模糊
        </div>
        <div class="flex gap-1">
            <div class="transition bg-[var(--btn-regular-bg)] w-10 h-7 rounded-md flex justify-center
            font-bold text-sm items-center text-[var(--btn-content)]">
                {bgBlur}px
            </div>
        </div>
    </div>
    <div class="w-full h-6 px-1 bg-[var(--btn-regular-bg)] rounded select-none">
        <input aria-label="背景模糊" type="range" min="0" max="20" bind:value={bgBlur}
               class="slider" step="1" style="width: 100%">
    </div>

    <div class="flex flex-row gap-2 mb-3 mt-3 items-center justify-between">
        <div class="flex gap-2 font-bold text-lg text-neutral-900 dark:text-neutral-100 transition relative ml-3
            before:w-1 before:h-4 before:rounded-md before:bg-[var(--primary)]
            before:absolute before:-left-3 before:top-[0.33rem]"
        >
            下雨效果
        </div>
        <input type="checkbox" class="toggle-switch" checked={fallingEffect !== "off"} on:change={toggleFallingEffect} />
    </div>

    {#if fallingEffect !== "off"}
    <div class="flex flex-row gap-1 mb-3 ml-3">
        {#each FALLING_EFFECT_OPTIONS as opt (opt.value)}
        <button aria-label={opt.label} title={opt.label}
            class="w-10 h-7 rounded-md transition flex items-center justify-center active:scale-90
            {fallingEffect === opt.value ? 'bg-[var(--primary)] text-white' : 'bg-[var(--btn-regular-bg)] text-[var(--btn-content)] hover:bg-[var(--btn-regular-bg-hover)]'}"
            on:click={() => selectFallingEffect(opt.value)}
        >
            <Icon icon={opt.icon} class="text-[1.1rem]"></Icon>
        </button>
        {/each}
    </div>
    {/if}

    <div class="flex flex-row gap-2 mb-3 mt-3 items-center justify-between">
        <div class="flex gap-2 font-bold text-lg text-neutral-900 dark:text-neutral-100 transition relative ml-3
            before:w-1 before:h-4 before:rounded-md before:bg-[var(--primary)]
            before:absolute before:-left-3 before:top-[0.33rem]"
        >
            开发模式
        </div>
        <input type="checkbox" class="toggle-switch" checked={isDevMode} on:change={toggleDevMode} />
    </div>

    {#if isDevMode}
    <div class="flex flex-row gap-2 mb-3 items-center justify-between transition-all" >
        <div class="flex gap-2 font-bold text-lg text-neutral-900 dark:text-neutral-100 transition relative ml-3
            before:w-1 before:h-4 before:rounded-md before:bg-[var(--primary)]
            before:absolute before:-left-3 before:top-[0.33rem]"
        >
            Server
        </div>
        <div class="flex gap-1">
             <input aria-label="Server Value" type="text" bind:value={devServer} on:input={onDevServerChange}
                   class="transition bg-[var(--btn-regular-bg)] w-32 h-7 rounded-md text-center font-bold text-sm text-[var(--btn-content)] outline-none"
            />
        </div>
    </div>
    {/if}
</div>


<style lang="stylus">
    #display-setting
      input[type="number"]
        -moz-appearance textfield
        &::-webkit-inner-spin-button
        &::-webkit-outer-spin-button
          -webkit-appearance none
          margin 0

      input[type="range"]
        -webkit-appearance none
        height 1.5rem
        background-image var(--color-selection-bar)
        transition background-image 0.15s ease-in-out

        /* Input Thumb */
        &::-webkit-slider-thumb
          -webkit-appearance none
          height 1rem
          width 0.5rem
          border-radius 0.125rem
          background rgba(255, 255, 255, 0.7)
          box-shadow none
          &:hover
            background rgba(255, 255, 255, 0.8)
          &:active
            background rgba(255, 255, 255, 0.6)

        &::-moz-range-thumb
          -webkit-appearance none
          height 1rem
          width 0.5rem
          border-radius 0.125rem
          border-width 0
          background rgba(255, 255, 255, 0.7)
          box-shadow none
          &:hover
            background rgba(255, 255, 255, 0.8)
          &:active
            background rgba(255, 255, 255, 0.6)

        &::-ms-thumb
          -webkit-appearance none
          height 1rem
          width 0.5rem
          border-radius 0.125rem
          background rgba(255, 255, 255, 0.7)
          box-shadow none
          &:hover
            background rgba(255, 255, 255, 0.8)
          &:active
            background rgba(255, 255, 255, 0.6)

      .toggle-switch
        appearance none
        width 3rem
        height 1.5rem
        background var(--btn-regular-bg)
        border-radius 999px
        position relative
        cursor pointer
        transition background 0.3s
        &::after
            content ''
            position absolute
            top 0.25rem
            left 0.25rem
            width 1rem
            height 1rem
            background var(--btn-content)
            border-radius 50%
            transition transform 0.3s
        &:checked
            background var(--primary)
            &::after
                transform translateX(1.5rem)
                background white
</style>
