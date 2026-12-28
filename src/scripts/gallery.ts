import {
	closeShareSheet,
	downloadImage,
	isShareSheetOpen,
	openShareSheet,
} from "./image-share";
import { registerShortcut } from "./shortcuts";

type GalleryImage = {
	url: string;
	filename: string;
	year: string;
	month: string;
	day: string;
	date: string;
	yearMonth: string;
	/** 实况照片（Live Photo）：伴生短视频地址（.mov）；普通图片没有该字段 */
	live?: { video?: string };
};

type DayOption = { day: string; value: string };

type MonthOption = {
	year: string;
	month: string;
	value: string;
	days: DayOption[];
};

type FilterState =
	| { level: "all" }
	| { level: "year"; year: string }
	| { level: "month"; year: string; month: string; value: string }
	| {
			level: "day";
			year: string;
			month: string;
			day: string;
			value: string;
	  };

/** 每页 60 张：5 列瀑布流刚好 12 行，首屏只下缩略图约 400KB */
const PAGE_SIZE = 60;
const FALLBACK_ASPECT_RATIO = 1.2;

const ORIGIN_PREFIX = "/api/i/";
const THUMB_PREFIX = "/api/i/_t/";
/** 与图床 generate-thumbs.js 支持的源格式保持一致，svg 等没有缩略图直接用原图 */
const THUMBABLE_EXTENSIONS = new Set([
	"jpg",
	"jpeg",
	"png",
	"webp",
	"gif",
	"avif",
	"bmp",
	"heic",
]);

let sortedImages: GalleryImage[] = [];
let filteredImages: GalleryImage[] = [];
let currentPage = 1;
let columns: HTMLDivElement[] = [];
let columnHeights: number[] = [];
let aspectRatioCache = new Map<string, number>();
let yearGroups: Record<string, MonthOption[]> = {};
let monthOptions = new Map<string, MonthOption>();
let years: string[] = [];
let filterState: FilterState = { level: "all" };
/** 当前展开了月份行的年份（与选中态独立：收起一行不会取消筛选） */
let expandedYear: string | null = null;
/** 当前展开了日期行的月份（YYYY-MM），同样独立于选中态 */
let expandedMonth: string | null = null;
let cleanups: (() => void)[] = [];
let mountId = 0;
let ready = false;

function byId<T extends HTMLElement>(id: string) {
	return document.getElementById(id) as T | null;
}

function getElements() {
	return {
		grid: byId<HTMLDivElement>("gallery-grid"),
		totalCount: byId<HTMLDivElement>("total-count"),
		emptyState: byId<HTMLDivElement>("empty-state"),
		initialLoading: byId<HTMLDivElement>("initial-loading"),
		lightbox: byId<HTMLDivElement>("lightbox"),
		lightboxImg: byId<HTMLImageElement>("lightbox-img"),
		lightboxVideo: byId<HTMLVideoElement>("lightbox-video"),
		lightboxCounter: byId<HTMLDivElement>("lightbox-counter"),
		lightboxInfo: byId<HTMLDivElement>("lightbox-info"),
		prevBtn: byId<HTMLButtonElement>("lightbox-prev"),
		nextBtn: byId<HTMLButtonElement>("lightbox-next"),
	};
}

/** 顶部和底部两条分页条，内容始终同步 */
function paginationElements() {
	return ["gallery-pagination-top", "gallery-pagination"]
		.map((id) => byId<HTMLDivElement>(id))
		.filter((el): el is HTMLDivElement => el !== null);
}

/**
 * 原图 -> 缩略图，纯按约定推导，省得给 images.json 加字段：
 *   /api/i/<年>/<月>/<日>/<name>.jpg -> /api/i/_t/<年>/<月>/<日>/<name>.webp
 * 推不出缩略图格式的（svg、老数据没回灌过）直接回原图，卡片里还有 onerror 兜底。
 */
function thumbUrlFor(url: string) {
	if (!url.startsWith(ORIGIN_PREFIX) || url.startsWith(THUMB_PREFIX))
		return url;
	const ext = url.split(".").pop()?.toLowerCase() ?? "";
	if (!THUMBABLE_EXTENSIONS.has(ext)) return url;
	return (
		THUMB_PREFIX + url.slice(ORIGIN_PREFIX.length).replace(/\.[^.]+$/, ".webp")
	);
}

function readPageFromUrl() {
	const raw = new URL(window.location.href).searchParams.get("page");
	const parsed = raw ? Number.parseInt(raw, 10) : 1;
	return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

/** 读 URL 里的筛选状态：?date=YYYY-MM-DD 优先，其次 ?ym=YYYY-MM，再次 ?year=YYYY */
function readFilterFromUrl(): FilterState {
	const params = new URL(window.location.href).searchParams;
	const date = params.get("date");
	if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
		const [year = "", month = "", day = ""] = date.split("-");
		return { level: "day", year, month, day, value: date };
	}
	const ym = params.get("ym");
	if (ym && /^\d{4}-\d{2}$/.test(ym)) {
		const [year = "", month = ""] = ym.split("-");
		return { level: "month", year, month, value: ym };
	}
	const year = params.get("year");
	if (year && /^\d{4}$/.test(year)) {
		return { level: "year", year };
	}
	return { level: "all" };
}

/** 筛选状态与 page 一起写进 URL（replaceState，不往 swup 历史栈塞条目） */
function writeUrlState(page: number, state: FilterState) {
	const url = new URL(window.location.href);
	if (page <= 1) url.searchParams.delete("page");
	else url.searchParams.set("page", String(page));
	url.searchParams.delete("date");
	url.searchParams.delete("ym");
	url.searchParams.delete("year");
	if (state.level === "day") url.searchParams.set("date", state.value);
	else if (state.level === "month") url.searchParams.set("ym", state.value);
	else if (state.level === "year") url.searchParams.set("year", state.year);
	history.replaceState(history.state, "", url.toString());
}

/** 按筛选状态过滤图片；未知的年/月/日返回空数组（URL 里带了无效值也不至于显示全部） */
function filterImagesByState(state: FilterState): GalleryImage[] {
	switch (state.level) {
		case "year":
			return sortedImages.filter((img) => img.year === state.year);
		case "month":
			return sortedImages.filter((img) => img.yearMonth === state.value);
		case "day":
			return sortedImages.filter((img) => img.date === state.value);
		default:
			return [...sortedImages];
	}
}

/** 读 URL 里 ?page= 和筛选参数，并把不存在的筛选值降级，避免刷新后筛选器与结果不一致 */
function restoreStateFromUrl() {
	const urlState = readFilterFromUrl();
	// 先兜底成 all，再逐级校验
	let state: FilterState = { level: "all" };
	let year = "";
	let month = "";
	let day = "";

	if (urlState.level === "year") year = urlState.year;
	else if (urlState.level === "month") {
		year = urlState.year;
		month = urlState.month;
	} else if (urlState.level === "day") {
		year = urlState.year;
		month = urlState.month;
		day = urlState.day;
	}

	if (year && yearGroups[year]) {
		state = { level: "year", year };
		const monthVal = `${year}-${month}`;
		const monthOpt = month ? monthOptions.get(monthVal) : undefined;
		if (month && monthOpt) {
			state = { level: "month", year, month, value: monthVal };
			if (day && monthOpt.days.some((d) => d.day === day)) {
				state = {
					level: "day",
					year,
					month,
					day,
					value: `${monthVal}-${day}`,
				};
			}
		}
	}

	filterState = state;
	expandedYear = state.level === "all" ? null : state.year;
	expandedMonth =
		state.level === "day"
			? `${state.year}-${state.month}`
			: state.level === "month"
				? state.value
				: null;
}

function teardownState() {
	filterState = { level: "all" };
	expandedYear = null;
	expandedMonth = null;
}

async function loadImagesData(): Promise<GalleryImage[]> {
	try {
		const response = await fetch("/api/i/images.json");
		if (!response.ok) {
			throw new Error(`Failed to load images data: ${response.status}`);
		}
		const data = (await response.json()) as Omit<GalleryImage, "yearMonth">[];

		sortedImages = data
			.map((item) => ({
				...item,
				yearMonth: `${item.year}-${item.month.padStart(2, "0")}`,
			}))
			.sort((a, b) => b.date.localeCompare(a.date));

		const yearMonths = [
			...new Set(sortedImages.map((img) => img.yearMonth)),
		].sort((a, b) => b.localeCompare(a));

		yearGroups = {};
		monthOptions = new Map();
		// 已有月份按年月升序排好，每个月份下再按日期升序挂上「日」选项
		for (const ym of yearMonths) {
			const [year = "", month = ""] = ym.split("-");
			const members = sortedImages.filter((img) => img.yearMonth === ym);
			const dayValues = [...new Set(members.map((img) => img.day))].sort(
				(a, b) => a.localeCompare(b),
			);
			const days: DayOption[] = dayValues.map((day) => ({
				day,
				value: `${ym}-${day}`,
			}));
			const option: MonthOption = { year, month, value: ym, days };
			monthOptions.set(ym, option);
			if (!yearGroups[year]) yearGroups[year] = [];
			yearGroups[year].push(option);
		}
		years = Object.keys(yearGroups).sort((a, b) => b.localeCompare(a));

		return sortedImages;
	} catch (error) {
		console.error("Error loading images data:", error);
		const { initialLoading } = getElements();
		if (initialLoading) {
			initialLoading.innerHTML =
				'<p class="text-red-500">加载失败，请刷新页面重试</p>';
		}
		return [];
	}
}

function filterButtonClass(selected: boolean, tone: "year" | "sub") {
	// 尺寸类只出现一份，避免 Tailwind 生成顺序盖掉想要的字号/内边距
	const size =
		tone === "year"
			? "px-3 py-1.5 rounded-lg text-sm"
			: "px-2 py-1 rounded-lg text-xs";
	const base = `filter-btn ${size} font-medium transition-all`;
	if (selected) return `${base} active`;
	return `${base} bg-black/5 dark:bg-white/5 text-75 hover:bg-black/10 dark:hover:bg-white/10`;
}

/** 按 filterState / expandedYear / expandedMonth 重算所有按钮的高亮与行的显隐 */
function syncFilterUi() {
	const container = document.getElementById("filter-container");
	if (!container) return;

	const allBtn = container.querySelector<HTMLButtonElement>("#filter-all");
	if (allBtn) {
		allBtn.className = `filter-all ${filterButtonClass(
			filterState.level === "all",
			"year",
		)}`;
		allBtn.setAttribute("aria-pressed", String(filterState.level === "all"));
	}

	for (const yearBtn of container.querySelectorAll<HTMLButtonElement>(
		".year-btn",
	)) {
		const year = yearBtn.dataset.year ?? "";
		const selected = filterState.level !== "all" && filterState.year === year;
		yearBtn.className = `year-btn ${filterButtonClass(selected, "year")}`;
		yearBtn.setAttribute("aria-pressed", String(selected));
		yearBtn.setAttribute("aria-expanded", String(expandedYear === year));

		const monthRow = container.querySelector<HTMLElement>(
			`.month-row[data-year="${year}"]`,
		);
		if (monthRow) monthRow.hidden = expandedYear !== year;
	}

	for (const monthBtn of container.querySelectorAll<HTMLButtonElement>(
		".month-btn",
	)) {
		const value = monthBtn.dataset.value ?? "";
		const selected =
			filterState.level === "month" && filterState.value === value;
		const selectedAsDayAncestor =
			filterState.level === "day" && filterState.value.startsWith(`${value}-`);
		monthBtn.className = `month-btn ${filterButtonClass(selected, "sub")}`;
		monthBtn.setAttribute(
			"aria-pressed",
			String(selected || selectedAsDayAncestor),
		);
		monthBtn.setAttribute("aria-expanded", String(expandedMonth === value));
		// 选中的是某一天时，所属月份加一个弱高亮，便于看清当前层级
		monthBtn.classList.toggle("ancestor", selectedAsDayAncestor);
	}

	for (const dayBtn of container.querySelectorAll<HTMLButtonElement>(
		".day-btn",
	)) {
		const value = dayBtn.dataset.value ?? "";
		const selected = filterState.level === "day" && filterState.value === value;
		dayBtn.className = `day-btn ${filterButtonClass(selected, "sub")}`;
		dayBtn.setAttribute("aria-pressed", String(selected));
	}

	for (const dayRow of container.querySelectorAll<HTMLElement>(".day-row")) {
		const monthValue = dayRow.dataset.month ?? "";
		dayRow.hidden = expandedMonth !== monthValue;
	}
}

function renderFilterButtons() {
	const container = document.getElementById("filter-container");
	if (!container) return;

	let html = `
      <div class="filter-row">
        <button type="button" id="filter-all" class="filter-all" data-filter="all">全部</button>
    `;

	for (const year of years) {
		html += `
          <button
            type="button"
            class="year-btn"
            data-filter="${year}"
            data-year="${year}"
          >
            ${year}年
          </button>
      `;
	}
	html += "</div>";

	for (const year of years) {
		html += `
        <div class="filter-subrow month-row" data-year="${year}" hidden>
          <span class="filter-row-label">月</span>
      `;
		for (const { month, value } of yearGroups[year] ?? []) {
			html += `
            <button
              type="button"
              class="month-btn"
              data-filter="${value}"
              data-year="${year}"
              data-value="${value}"
            >
              ${Number.parseInt(month)}月
            </button>
        `;
		}
		html += "</div>";
	}

	for (const ym of [...monthOptions.keys()].sort((a, b) =>
		b.localeCompare(a),
	)) {
		const option = monthOptions.get(ym);
		if (!option) continue;
		html += `
        <div class="filter-subrow day-row" data-month="${ym}" hidden>
          <span class="filter-row-label">${option.year}年${Number.parseInt(option.month)}月 · 日</span>
      `;
		for (const { day, value } of option.days) {
			html += `
            <button
              type="button"
              class="day-btn"
              data-filter="${value}"
              data-value="${value}"
              data-month="${ym}"
            >
              ${Number.parseInt(day)}日
            </button>
        `;
		}
		html += "</div>";
	}

	container.innerHTML = html;
	syncFilterUi();
}

function getColumnCount() {
	const width = window.innerWidth;
	if (width < 640) return 2;
	if (width < 768) return 3;
	if (width < 1024) return 4;
	return 5;
}

function getTotalPages() {
	return Math.max(1, Math.ceil(filteredImages.length / PAGE_SIZE));
}

function clampPage(page: number) {
	const total = getTotalPages();
	if (page < 1) return 1;
	if (page > total) return total;
	return page;
}

function pageStart(page: number) {
	return (page - 1) * PAGE_SIZE;
}

function pageImages(page: number) {
	const start = pageStart(page);
	return filteredImages.slice(start, start + PAGE_SIZE);
}

function initGrid() {
	const { grid, emptyState } = getElements();
	if (!grid) return;
	// 重绘网格前停掉旧卡片上的实况视频，避免被移除的 video 继续在后台播放
	pauseGridLiveVideos();

	currentPage = clampPage(currentPage);

	if (filteredImages.length === 0) {
		emptyState?.classList.remove("hidden");
		grid.classList.add("hidden");
		for (const el of paginationElements()) el.classList.add("hidden");
		return;
	}

	emptyState?.classList.add("hidden");
	grid.classList.remove("hidden");

	const colCount = getColumnCount();
	grid.innerHTML = "";
	columns = [];
	columnHeights = new Array(colCount).fill(0);

	for (let i = 0; i < colCount; i++) {
		const col = document.createElement("div");
		col.className = "flex flex-col gap-3 flex-1 min-w-0";
		grid.appendChild(col);
		columns.push(col);
	}

	// 只渲染当前页：以前是无限滚动追加，翻到底 DOM 里挂着几千张图，越滚越卡
	const start = pageStart(currentPage);
	for (const [offset, imageData] of pageImages(currentPage).entries()) {
		const index = start + offset;
		const colIndex = getShortestColumn();
		columns[colIndex]?.appendChild(createCard(imageData, index));
		const ratio = aspectRatioCache.get(imageData.url) ?? FALLBACK_ASPECT_RATIO;
		columnHeights[colIndex] = (columnHeights[colIndex] ?? 0) + ratio * 100 + 12;
	}

	requestAnimationFrame(() => {
		grid.classList.remove("opacity-0");
	});

	renderPagination();
	updateTotalCount();
}

function createCard(imageData: GalleryImage, index: number) {
	const { url, year, month } = imageData;
	const div = document.createElement("div");
	div.className =
		"gallery-item relative rounded-lg overflow-hidden cursor-zoom-in group/img bg-black/5 dark:bg-white/5";
	div.dataset.index = String(index);

	// 先用缓存/兜底比例占位，图片到位后再换成真实比例，避免加载时整页跳动
	const estimatedRatio = aspectRatioCache.get(url) ?? FALLBACK_ASPECT_RATIO;
	div.style.aspectRatio = `1 / ${estimatedRatio}`;

	const dateLabel = `${year}年${Number.parseInt(month)}月`;
	const thumb = thumbUrlFor(url);
	const liveVideo = imageData.live?.video || "";
	if (liveVideo) {
		div.classList.add("is-live");
		div.dataset.liveVideo = liveVideo;
	}

	div.innerHTML = `
      <div class="loading-bar absolute top-1/2 left-1/2 transform -translate-x-1/2 -translate-y-1/2 w-16 h-1 bg-black/10 dark:bg-white/10 z-10 rounded-full overflow-hidden">
        <div class="loading-progress h-full w-8 bg-[var(--primary)] animate-loading-progress rounded-full"></div>
      </div>
      <img
        src="${thumb}"
        data-original="${url}"
        loading="lazy"
        decoding="async"
        class="w-full h-full object-cover opacity-0 transition-all duration-500 group-hover/img:scale-105"
        alt="Gallery Image"
      />
      ${
				liveVideo
					? `<video class="gallery-live-video" src="${liveVideo}" muted loop playsinline preload="none" aria-hidden="true"></video>
      <span class="gallery-live-badge">LIVE</span>`
					: ""
			}
      <div class="absolute inset-0 bg-black/0 group-hover/img:bg-black/20 transition-all duration-300 flex items-center justify-center opacity-0 group-hover/img:opacity-100">
        <div class="absolute bottom-2 right-2 text-white/90 text-xs font-bold px-2 py-1 bg-black/50 rounded backdrop-blur-sm">
            ${dateLabel}
        </div>
      </div>
    `;

	const img = div.querySelector<HTMLImageElement>("img");
	const loadingBar = div.querySelector<HTMLElement>(".loading-bar");
	const video = div.querySelector<HTMLVideoElement>(".gallery-live-video");

	if (img) {
		const settle = () => {
			img.style.opacity = "1";
			loadingBar?.style.setProperty("opacity", "0");
			if (img.naturalWidth > 0 && img.naturalHeight > 0) {
				const ratio = img.naturalHeight / img.naturalWidth;
				aspectRatioCache.set(url, ratio);
				div.style.aspectRatio = `1 / ${ratio}`;
			}
		};
		img.addEventListener("load", settle);
		img.addEventListener("error", () => {
			// 缩略图缺失（回灌之前的老图、或图床端临时故障）退回原图，只退一次
			if (img.dataset.fallen !== "1" && img.src !== url) {
				img.dataset.fallen = "1";
				img.src = url;
				return;
			}
			loadingBar?.style.setProperty("opacity", "0");
			img.style.opacity = "0.25";
		});
		if (img.complete && img.naturalWidth > 0) settle();
	}

	// 实况照片：鼠标悬停播放伴生短视频，离开暂停并回到静态帧
	if (video && liveVideo) {
		const start = () => {
			// 懒加载：第一次悬停才真正拉视频数据
			if (video.preload !== "auto") {
				video.preload = "auto";
				video.load();
			}
			div.classList.add("is-live-playing");
			const played = video.play();
			if (played && typeof played.catch === "function") {
				played.catch(() => div.classList.remove("is-live-playing"));
			}
		};
		const stop = () => {
			video.pause();
			try {
				video.currentTime = 0;
			} catch {
				/* 元数据未就绪时可能抛错 */
			}
			div.classList.remove("is-live-playing");
		};
		div.addEventListener("mouseenter", start);
		div.addEventListener("mouseleave", stop);
		video.addEventListener("error", () => {
			div.classList.remove("is-live-playing");
			div.classList.add("live-unavailable");
		});
	}

	div.addEventListener("click", () => openLightbox(index));

	return div;
}

function getShortestColumn() {
	let minHeight = columnHeights[0] ?? 0;
	let minIndex = 0;
	for (let i = 1; i < columnHeights.length; i++) {
		const height = columnHeights[i] ?? 0;
		if (height < minHeight) {
			minHeight = height;
			minIndex = i;
		}
	}
	return minIndex;
}

const CHEVRON_LEFT =
	'<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>';
const CHEVRON_RIGHT =
	'<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6"/></svg>';

/** 与 Pagination.astro 同一套窗口算法：首页、尾页、当前页 ±adj，中间省略号 */
function buildPageList(current: number, total: number, adj = 2) {
	const HIDDEN = -1;
	const VISIBLE = adj * 2 + 1;
	let l = current;
	let r = current;
	let count = 1;
	while (0 < l - 1 && r + 1 <= total && count + 2 <= VISIBLE) {
		count += 2;
		l--;
		r++;
	}
	while (0 < l - 1 && count < VISIBLE) {
		count++;
		l--;
	}
	while (r + 1 <= total && count < VISIBLE) {
		count++;
		r++;
	}

	const pages: number[] = [];
	if (l > 1) pages.push(1);
	if (l === 3) pages.push(2);
	if (l > 3) pages.push(HIDDEN);
	for (let i = l; i <= r; i++) pages.push(i);
	if (r < total - 2) pages.push(HIDDEN);
	if (r === total - 2) pages.push(total - 1);
	if (r < total) pages.push(total);
	return pages;
}

function renderPagination() {
	const els = paginationElements();
	const total = getTotalPages();

	if (filteredImages.length <= PAGE_SIZE) {
		for (const el of els) {
			el.classList.add("hidden");
			el.innerHTML = "";
		}
		return;
	}

	// 窄屏只留当前页左右各 1 个页码，按钮也缩一号，否则 « 1 2 3 4 5 … 67 » 会顶出屏幕
	const narrow = window.innerWidth < 640;
	const box = narrow ? "w-9 h-9" : "w-11 h-11";
	const dots = narrow ? "w-4" : "w-6";

	const arrowClass = `page-btn btn-card overflow-hidden rounded-lg text-[var(--primary)] ${box} flex items-center justify-center disabled:opacity-40 disabled:pointer-events-none transition active:scale-[0.85]`;
	const linkClass = `page-btn transition flex items-center justify-center ${box} rounded-lg overflow-hidden active:scale-[0.85] hover:bg-[var(--btn-card-bg-hover)] active:bg-[var(--btn-card-bg-active)] text-black/75 dark:text-white/75`;

	let numbers = "";
	for (const p of buildPageList(currentPage, total, narrow ? 1 : 2)) {
		if (p === -1) {
			numbers += `<span class="mx-1 flex items-center justify-center ${dots} text-50 select-none">···</span>`;
		} else if (p === currentPage) {
			numbers += `<span class="${box} rounded-lg bg-[var(--primary)] flex items-center justify-center font-bold text-white dark:text-black/70">${p}</span>`;
		} else {
			numbers += `<button type="button" class="${linkClass}" data-page="${p}" aria-label="第 ${p} 页">${p}</button>`;
		}
	}

	const html = `
      <button type="button" class="${arrowClass}" data-page="${currentPage - 1}" aria-label="上一页" ${currentPage <= 1 ? "disabled" : ""}>${CHEVRON_LEFT}</button>
      <div class="bg-[var(--card-bg)] flex flex-row rounded-lg items-center text-neutral-700 dark:text-neutral-300 font-bold">
        ${numbers}
      </div>
      <button type="button" class="${arrowClass}" data-page="${currentPage + 1}" aria-label="下一页" ${currentPage >= total ? "disabled" : ""}>${CHEVRON_RIGHT}</button>
    `;

	for (const el of els) {
		el.innerHTML = html;
		el.classList.remove("hidden");
	}
}

function updateTotalCount() {
	const { totalCount } = getElements();
	if (!totalCount) return;
	const total = getTotalPages();
	totalCount.textContent =
		filteredImages.length === 0
			? "暂无图片"
			: `共 ${filteredImages.length} 张图片 · 第 ${currentPage} / ${total} 页`;
}

function goToPage(page: number, options: { scroll?: boolean } = {}) {
	const next = clampPage(page);
	const changed = next !== currentPage;
	currentPage = next;
	writeUrlState(next, filterState);

	if (changed) initGrid();
	else renderPagination();

	if (options.scroll !== false) scrollToGrid();
}

function scrollToGrid() {
	const { grid } = getElements();
	if (!grid) return;
	const top = grid.getBoundingClientRect().top + window.scrollY - 24;
	window.scrollTo({ top: top > 0 ? top : 0, behavior: "smooth" });
}

function applyFilterState(state: FilterState) {
	filterState = state;
	filteredImages = filterImagesByState(state);
	currentPage = 1;
	writeUrlState(1, state);
	syncFilterUi();
	initGrid();
}

/** 点年份：选中该年，展开它的月份行，收起日期行 */
function handleYearClick(year: string) {
	expandedYear = year;
	expandedMonth = null;
	applyFilterState({ level: "year", year });
}

/** 点月份：选中该月，所属年份保持展开，展开该月的日期行 */
function handleMonthClick(value: string) {
	const option = monthOptions.get(value);
	if (!option) return;
	expandedYear = option.year;
	expandedMonth = value;
	applyFilterState({
		level: "month",
		year: option.year,
		month: option.month,
		value,
	});
}

/** 点日期：只筛当天，年月行保持展开，日期行保持展开以保留选中态 */
function handleDayClick(value: string) {
	const option = monthOptions.get(value.slice(0, 7));
	if (!option) return;
	const day = value.slice(8);
	expandedYear = option.year;
	expandedMonth = option.value;
	applyFilterState({
		level: "day",
		year: option.year,
		month: option.month,
		day,
		value,
	});
}

/** 点「全部」：恢复默认，收起所有子行 */
function handleAllClick() {
	expandedYear = null;
	expandedMonth = null;
	applyFilterState({ level: "all" });
}

function initFilterButtons() {
	const container = document.getElementById("filter-container");
	if (!container) return;

	const handler = (event: MouseEvent) => {
		const btn = (event.target as HTMLElement | null)?.closest<HTMLElement>(
			"button",
		);
		if (!btn || !container.contains(btn)) return;

		if (btn.id === "filter-all") {
			handleAllClick();
			return;
		}
		if (btn.classList.contains("year-btn")) {
			const year = btn.dataset.year;
			if (!year) return;
			// 再点一次已展开的年份：只收起月份行（仍保持按年筛选）
			if (expandedYear === year && filterState.level === "year") {
				expandedYear = null;
				expandedMonth = null;
				syncFilterUi();
				return;
			}
			handleYearClick(year);
			return;
		}
		if (btn.classList.contains("month-btn")) {
			const value = btn.dataset.value;
			if (!value) return;
			if (expandedMonth === value && filterState.level === "month") {
				expandedMonth = null;
				syncFilterUi();
				return;
			}
			handleMonthClick(value);
			return;
		}
		if (btn.classList.contains("day-btn")) {
			const value = btn.dataset.value;
			if (!value) return;
			// 再点一次已选中的日期：收起日期行，筛选仍停留在当天
			if (expandedMonth === value.slice(0, 7) && filterState.level === "day") {
				expandedMonth = null;
				syncFilterUi();
				return;
			}
			handleDayClick(value);
		}
	};

	container.addEventListener("click", handler);
	cleanups.push(() => container.removeEventListener("click", handler));
}

function initPaginationEvents() {
	const handler = (event: MouseEvent) => {
		const target = (event.target as HTMLElement | null)?.closest<HTMLElement>(
			"[data-page]",
		);
		if (!target || target.hasAttribute("disabled")) return;
		const page = Number.parseInt(target.dataset.page ?? "1", 10);
		if (!Number.isFinite(page)) return;
		goToPage(page);
	};

	for (const el of paginationElements()) {
		el.addEventListener("click", handler);
		cleanups.push(() => el.removeEventListener("click", handler));
	}
}

let lightboxIndex = 0;
let currentImage: GalleryImage | null = null;

/** 缩放倍数相对「适应窗口」，1 = 原始大小，8 倍差不多到像素级 */
const MIN_ZOOM = 1;
const MAX_ZOOM = 8;
const ZOOM_WHEEL_FACTOR = 0.0015;

let zoomScale = 1;
let zoomX = 0;
let zoomY = 0;
let dragging = false;
let dragged = false;
let pointerStartTarget: EventTarget | null = null;
const activePointers = new Map<number, { x: number; y: number }>();
let pinchState: {
	distance: number;
	scale: number;
	x: number;
	y: number;
	centerX: number;
	centerY: number;
} | null = null;
let lightboxTools: LightboxTools | null = null;

/** 当前灯箱里是否在展示实况视频（true 时缩放/平移作用在 video 上） */
let lightboxLive = false;

/** 当前可被缩放/平移的媒体元素：实况视频或普通图片 */
function activeLightboxMedia(): HTMLElement | null {
	const { lightboxImg, lightboxVideo } = getElements();
	if (
		lightboxLive &&
		lightboxVideo &&
		!lightboxVideo.classList.contains("hidden")
	) {
		return lightboxVideo;
	}
	return lightboxImg;
}
type LightboxTools = {
	stage: HTMLDivElement | null;
	downloadBtn: HTMLButtonElement | null;
	shareBtn: HTMLButtonElement | null;
	zoomInBtn: HTMLButtonElement | null;
	zoomOutBtn: HTMLButtonElement | null;
	zoomLevelBtn: HTMLButtonElement | null;
};

/** 查看器 DOM 写在 Layout 里、不随 Swup 换页重建，取一次缓存住即可 */
function tools(): LightboxTools {
	if (!lightboxTools) {
		lightboxTools = {
			stage: byId<HTMLDivElement>("lightbox-stage"),
			downloadBtn: byId<HTMLButtonElement>("lightbox-download"),
			shareBtn: byId<HTMLButtonElement>("lightbox-share"),
			zoomInBtn: byId<HTMLButtonElement>("lightbox-zoom-in"),
			zoomOutBtn: byId<HTMLButtonElement>("lightbox-zoom-out"),
			zoomLevelBtn: byId<HTMLButtonElement>("lightbox-zoom-level"),
		};
	}
	return lightboxTools;
}

/* ---------------------------------- 缩放平移 ---------------------------------- */

function clampZoom() {
	const media = activeLightboxMedia();
	const { stage } = tools();
	if (!media || !stage) return;
	const maxX = Math.max(
		0,
		(media.clientWidth * zoomScale - stage.clientWidth) / 2,
	);
	const maxY = Math.max(
		0,
		(media.clientHeight * zoomScale - stage.clientHeight) / 2,
	);
	zoomX = Math.min(maxX, Math.max(-maxX, zoomX));
	zoomY = Math.min(maxY, Math.max(-maxY, zoomY));
}

function renderZoom(animate: boolean) {
	const media = activeLightboxMedia();
	const { zoomLevelBtn } = tools();
	if (!media) return;
	// 拖动/捏合期间要关掉过渡，否则每帧都在追上一帧的位置，手感发飘
	media.style.transition = animate ? "" : "none";
	media.style.transform = `translate3d(${zoomX.toFixed(2)}px, ${zoomY.toFixed(2)}px, 0) scale(${zoomScale})`;
	media.style.cursor =
		zoomScale > 1 ? (dragging ? "grabbing" : "grab") : "zoom-in";
	if (zoomLevelBtn)
		zoomLevelBtn.textContent = `${Math.round(zoomScale * 100)}%`;
}

/** 以视口坐标 origin 为锚点缩放：光标下的那个像素尽量别跑 */
function setZoom(
	next: number,
	origin?: { x: number; y: number },
	animate = true,
) {
	const target = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
	if (Math.abs(target - zoomScale) < 0.0005) return;
	const { stage } = tools();
	const rect = stage?.getBoundingClientRect();
	if (origin && rect) {
		const vx = origin.x - (rect.left + rect.width / 2);
		const vy = origin.y - (rect.top + rect.height / 2);
		const ratio = target / zoomScale;
		zoomX = vx - ratio * (vx - zoomX);
		zoomY = vy - ratio * (vy - zoomY);
	}
	zoomScale = target;
	if (zoomScale <= 1.0001) {
		zoomScale = 1;
		zoomX = 0;
		zoomY = 0;
	}
	clampZoom();
	renderZoom(animate);
}

function resetZoom(animate = true) {
	zoomScale = 1;
	zoomX = 0;
	zoomY = 0;
	clampZoom();
	renderZoom(animate);
}

function pointerDistance(points: { x: number; y: number }[]) {
	const [a, b] = points;
	if (!a || !b) return 0;
	return Math.hypot(a.x - b.x, a.y - b.y);
}

function handlePointerDown(event: PointerEvent) {
	const { stage } = tools();
	if (!stage) return;
	pointerStartTarget = event.target;
	activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

	// 双指：记下起始距离和中心，后面按比例放大
	if (activePointers.size === 2) {
		const points = [...activePointers.values()];
		const [first, second] = points;
		pinchState = {
			distance: pointerDistance(points) || 1,
			scale: zoomScale,
			x: zoomX,
			y: zoomY,
			centerX: ((first?.x ?? 0) + (second?.x ?? 0)) / 2,
			centerY: ((first?.y ?? 0) + (second?.y ?? 0)) / 2,
		};
		dragging = false;
		return;
	}

	if (activePointers.size === 1 && zoomScale > 1) {
		dragging = true;
		dragged = false;
		stage.setPointerCapture(event.pointerId);
		renderZoom(false);
	}
}

function handlePointerMove(event: PointerEvent) {
	const { stage } = tools();
	const previous = activePointers.get(event.pointerId);
	if (!previous || !stage) return;
	activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

	// 双指缩放：锚点还是起始中心，再叠加双指整体位移
	if (activePointers.size >= 2 && pinchState) {
		const points = [...activePointers.values()];
		const [first, second] = points;
		const centerX = ((first?.x ?? 0) + (second?.x ?? 0)) / 2;
		const centerY = ((first?.y ?? 0) + (second?.y ?? 0)) / 2;
		const ratio = pointerDistance(points) / pinchState.distance;
		const target = Math.min(
			MAX_ZOOM,
			Math.max(MIN_ZOOM, pinchState.scale * ratio),
		);
		const rect = stage.getBoundingClientRect();
		const vx = pinchState.centerX - (rect.left + rect.width / 2);
		const vy = pinchState.centerY - (rect.top + rect.height / 2);
		const scaleRatio = target / pinchState.scale;
		zoomScale = target;
		zoomX =
			vx - scaleRatio * (vx - pinchState.x) + (centerX - pinchState.centerX);
		zoomY =
			vy - scaleRatio * (vy - pinchState.y) + (centerY - pinchState.centerY);
		clampZoom();
		renderZoom(false);
		return;
	}

	if (dragging) {
		const dx = event.clientX - previous.x;
		const dy = event.clientY - previous.y;
		if (dx !== 0 || dy !== 0) dragged = true;
		zoomX += dx;
		zoomY += dy;
		clampZoom();
		renderZoom(false);
	}
}

function handlePointerUp(event: PointerEvent) {
	const { stage } = tools();
	activePointers.delete(event.pointerId);
	if (activePointers.size < 2) pinchState = null;
	if (activePointers.size === 0) dragging = false;
	if (stage?.hasPointerCapture(event.pointerId)) {
		stage.releasePointerCapture(event.pointerId);
	}
	// 手势结束，把过渡还给 CSS，点按缩放才顺滑
	renderZoom(true);
}

function handleWheel(event: WheelEvent) {
	event.preventDefault();
	const factor = Math.exp(-event.deltaY * ZOOM_WHEEL_FACTOR);
	setZoom(zoomScale * factor, { x: event.clientX, y: event.clientY });
}

function handleDoubleClick(event: MouseEvent) {
	if (zoomScale > 1.01) {
		resetZoom();
		return;
	}
	setZoom(2.5, { x: event.clientX, y: event.clientY });
}

/* --------------------------------- 分享 / 下载 -------------------------------- */

function downloadOriginal() {
	const image = currentImage;
	if (!image) return;
	void downloadImage(image.url, image.filename);
}
/** 面板由 image-share.ts 承载，相册和正文预览共用同一个 */
function openCurrentShare() {
	const image = currentImage;
	if (!image) return;
	openShareSheet({ url: image.url, filename: image.filename });
}

/* ---------------------------------- 打开 / 关闭 --------------------------------- */

/** 停掉网格里所有正在悬停播放的实况视频（打开灯箱/离开页面时） */
function pauseGridLiveVideos() {
	for (const video of document.querySelectorAll<HTMLVideoElement>(
		"#gallery-grid .gallery-live-video",
	)) {
		video.pause();
		try {
			video.currentTime = 0;
		} catch {
			/* 忽略 */
		}
		video.closest(".gallery-item")?.classList.remove("is-live-playing");
	}
}

/** 把灯箱里的实况视频/静态图切到指定条目：有 live.video 播视频，没有则显示原图 */
function setLightboxMedia(
	els: ReturnType<typeof getElements>,
	imageData: GalleryImage,
) {
	const videoUrl = imageData.live?.video || "";
	const video = els.lightboxVideo;
	const img = els.lightboxImg;
	if (!img) return;

	if (!videoUrl) {
		// 普通图片（或非实况）：清掉上一张实况视频的状态，只显示原图
		lightboxLive = false;
		if (video) {
			video.pause();
			video.classList.add("hidden");
			video.removeAttribute("src");
			video.dataset.src = "";
			video.load();
		}
		img.classList.remove("hidden");
		img.src = imageData.url;
		img.dataset.original = imageData.url;
		return;
	}

	lightboxLive = true;
	img.src = imageData.url;
	img.dataset.original = imageData.url;
	if (!video) return;

	// 实况视频接管舞台：静态图先隐藏，视频加载失败再退回（HEIC 静态图退回缩略图）
	img.classList.add("hidden");
	video.classList.remove("hidden");

	// 切到另一张实况：先暂停旧视频再换源，避免旧声音/画面残留
	video.pause();
	if (video.dataset.src !== videoUrl) {
		video.dataset.src = videoUrl;
		video.src = videoUrl;
		video.muted = true;
		video.loop = true;
		video.playsInline = true;
		video.load();
	} else {
		try {
			video.currentTime = 0;
		} catch {
			/* 元数据未就绪 */
		}
	}
	video.onerror = () => {
		lightboxLive = false;
		video.classList.add("hidden");
		img.classList.remove("hidden");
		// HEIC 浏览器多半解不了：退回缩略图 webp（如果存在）
		const ext = imageData.url.split(".").pop()?.toLowerCase() ?? "";
		if (ext === "heic" || ext === "heif") img.src = thumbUrlFor(imageData.url);
		clampZoom();
		renderZoom(false);
	};
	const played = video.play();
	if (played && typeof played.catch === "function") {
		played.catch(() => {
			// 自动播放被拦截：仍保留视频画面，不崩
		});
	}
}

function openLightbox(index: number) {
	const els = getElements();
	const imageData = filteredImages[index];
	if (!els.lightbox || !els.lightboxImg || !imageData) return;

	// 从预览里翻到别的页时，背后的网格跟着翻页，关掉后停在那一页
	const page = clampPage(Math.floor(index / PAGE_SIZE) + 1);
	if (page !== currentPage) {
		currentPage = page;
		writeUrlState(page, filterState);
		initGrid();
	}
	// 打开灯箱前停掉网格卡片里悬停播放的视频，避免两处同时出声/耗电
	pauseGridLiveVideos();

	lightboxIndex = index;
	currentImage = imageData;
	closeShareSheet();
	resetZoom(false);

	// 预览必须是原图（实况照片用伴生视频），缩略图只负责网格
	setLightboxMedia(els, imageData);
	if (els.lightboxCounter) {
		els.lightboxCounter.textContent = `${index + 1} / ${filteredImages.length}`;
	}
	if (els.lightboxInfo) {
		els.lightboxInfo.textContent = `${imageData.year}/${imageData.month}/${imageData.day}/${imageData.filename}`;
	}

	els.lightbox.classList.remove("hidden");
	els.lightbox.classList.add("flex");

	if (els.prevBtn) els.prevBtn.disabled = index === 0;
	if (els.nextBtn) els.nextBtn.disabled = index === filteredImages.length - 1;

	document.body.style.overflow = "hidden";
}

function closeLightbox() {
	const { lightbox, lightboxImg, lightboxVideo } = getElements();
	if (!lightbox) return;
	closeShareSheet();
	if (lightboxVideo) {
		lightboxVideo.pause();
	}
	if (lightboxImg) lightboxImg.classList.remove("hidden");
	lightbox.classList.add("hidden");
	lightbox.classList.remove("flex");
	document.body.style.overflow = "";
}

function showPrev() {
	if (lightboxIndex > 0) openLightbox(lightboxIndex - 1);
}

function showNext() {
	if (lightboxIndex < filteredImages.length - 1)
		openLightbox(lightboxIndex + 1);
}

function initLightboxEvents() {
	const { lightbox } = getElements();
	const { stage, downloadBtn, shareBtn, zoomInBtn, zoomOutBtn, zoomLevelBtn } =
		tools();

	const closeBtn = document.getElementById("lightbox-close");
	const prevBtn = document.getElementById("lightbox-prev");
	const nextBtn = document.getElementById("lightbox-next");

	const closeHandler = () => closeLightbox();
	const prevHandler = () => showPrev();
	const nextHandler = () => showNext();
	const downloadHandler = () => downloadOriginal();
	const shareHandler = () => openCurrentShare();
	const zoomInHandler = () => setZoom(zoomScale * 1.6);
	const zoomOutHandler = () => setZoom(zoomScale / 1.6);
	const zoomResetHandler = () => resetZoom();

	const keyHandler = (event: KeyboardEvent): boolean | undefined => {
		switch (event.key) {
			case "Escape":
				closeLightbox();
				break;
			case "ArrowLeft":
				showPrev();
				break;
			case "ArrowRight":
				showNext();
				break;
			case "+":
			case "=":
				setZoom(zoomScale * 1.6);
				break;
			case "-":
			case "_":
				setZoom(zoomScale / 1.6);
				break;
			case "0":
				resetZoom();
				break;
			default:
				return false;
		}
	};

	// 只在查看器打开、分享面板收起时接管按键
	const unregisterKeys = registerShortcut({
		id: "gallery.lightbox-keys",
		key: ["Escape", "ArrowLeft", "ArrowRight", "+", "=", "-", "_", "0"],
		priority: 100,
		whenLayerOpen: true,
		when: () => {
			const box = getElements().lightbox;
			return !!box && !box.classList.contains("hidden") && !isShareSheetOpen();
		},
		handler: keyHandler,
	});

	// 点空白关闭：只有按下时就在背景上（不是图片、不是按钮）才算
	const bgClickHandler = (event: MouseEvent) => {
		if (dragged) {
			dragged = false;
			return;
		}
		if (
			(event.target === lightbox || event.target === stage) &&
			(pointerStartTarget === lightbox || pointerStartTarget === stage)
		) {
			closeLightbox();
		}
	};

	closeBtn?.addEventListener("click", closeHandler);
	prevBtn?.addEventListener("click", prevHandler);
	nextBtn?.addEventListener("click", nextHandler);
	downloadBtn?.addEventListener("click", downloadHandler);
	shareBtn?.addEventListener("click", shareHandler);
	zoomInBtn?.addEventListener("click", zoomInHandler);
	zoomOutBtn?.addEventListener("click", zoomOutHandler);
	zoomLevelBtn?.addEventListener("click", zoomResetHandler);
	lightbox?.addEventListener("click", bgClickHandler);
	stage?.addEventListener("wheel", handleWheel, { passive: false });
	stage?.addEventListener("dblclick", handleDoubleClick);
	stage?.addEventListener("pointerdown", handlePointerDown);
	stage?.addEventListener("pointermove", handlePointerMove);
	stage?.addEventListener("pointerup", handlePointerUp);
	stage?.addEventListener("pointercancel", handlePointerUp);

	cleanups.push(() => {
		unregisterKeys();
		closeBtn?.removeEventListener("click", closeHandler);
		prevBtn?.removeEventListener("click", prevHandler);
		nextBtn?.removeEventListener("click", nextHandler);
		downloadBtn?.removeEventListener("click", downloadHandler);
		shareBtn?.removeEventListener("click", shareHandler);
		zoomInBtn?.removeEventListener("click", zoomInHandler);
		zoomOutBtn?.removeEventListener("click", zoomOutHandler);
		zoomLevelBtn?.removeEventListener("click", zoomResetHandler);
		lightbox?.removeEventListener("click", bgClickHandler);
		stage?.removeEventListener("wheel", handleWheel);
		stage?.removeEventListener("dblclick", handleDoubleClick);
		stage?.removeEventListener("pointerdown", handlePointerDown);
		stage?.removeEventListener("pointermove", handlePointerMove);
		stage?.removeEventListener("pointerup", handlePointerUp);
		stage?.removeEventListener("pointercancel", handlePointerUp);
	});
}

async function initGallery(id: number) {
	const { initialLoading } = getElements();

	await loadImagesData();
	if (id !== mountId) return;

	restoreStateFromUrl();
	filteredImages = filterImagesByState(filterState);
	currentPage = clampPage(readPageFromUrl());

	initialLoading?.classList.add("hidden");

	renderFilterButtons();
	initGrid();
	initLightboxEvents();
	initFilterButtons();
	initPaginationEvents();

	ready = true;
}

function teardown() {
	for (const fn of cleanups) fn();
	cleanups = [];
	pauseGridLiveVideos();
	lightboxLive = false;
	sortedImages = [];
	filteredImages = [];
	currentPage = 1;
	lightboxIndex = 0;
	currentImage = null;
	closeShareSheet();
	resetZoom(false);
	activePointers.clear();
	pinchState = null;
	dragging = false;
	dragged = false;
	pointerStartTarget = null;
	lightboxTools = null;
	columns = [];
	columnHeights = [];
	aspectRatioCache = new Map();
	yearGroups = {};
	monthOptions = new Map();
	years = [];
	teardownState();
	ready = false;
	document.body.style.overflow = "";
}

export function mountGalleryPage() {
	if (!document.getElementById("gallery-grid")) return;
	teardown();
	mountId += 1;
	void initGallery(mountId);
}

// 查看器写在 Layout 里（不受 Swup 换页替换），离开相册时自己收起来，免得盖住新页面
function bindSwupCleanup() {
	window.swup?.hooks?.on("visit:start", () => {
		closeShareSheet();
		closeLightbox();
	});
}

if (window.swup) {
	bindSwupCleanup();
} else {
	document.addEventListener("swup:enable", bindSwupCleanup, { once: true });
}

let resizeTimer: ReturnType<typeof setTimeout> | undefined;
window.addEventListener("resize", () => {
	if (!ready || !document.getElementById("gallery-grid")) return;
	clearTimeout(resizeTimer);
	resizeTimer = setTimeout(() => {
		if (!ready || !document.getElementById("gallery-grid")) return;
		initGrid();
		// 视口变了，放大中的图要重新夹回可视范围
		const { lightbox } = getElements();
		if (lightbox && !lightbox.classList.contains("hidden")) {
			clampZoom();
			renderZoom(false);
		}
	}, 200);
});
