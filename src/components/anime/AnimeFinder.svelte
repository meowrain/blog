<script lang="ts">
import Icon from "@iconify/svelte";
import {
	type AnimeHit,
	type AnimeSubject,
	subjectPosterUrl,
} from "@utils/anime-core";
import AnimeCard from "./AnimeCard.svelte";
import { hitsToCard } from "./anime-card";
import { fallbackSubject, searchAnime } from "./anime-search";

/**
 * 追番页顶部的「找资源」搜索框。
 *
 * 追番页本身是构建期快照（见 src/pages/bangumi.astro 头部说明），和「我收藏了
 * 什么」是两件事；这一块回答的是「这东西哪能下」。所以它不走同一次渲染，
 * 却也不是聊天：访客自己输番名、自己拿磁链，不用跟 AI 绕一圈。
 *
 * 由 src/scripts/anime-finder.ts 在每次 swup 换页后 mount 到 `#anime-finder-root`
 * （页面在 swup 容器里，Astro 的岛不会被自动重建）。
 */
/** 输入框里的值 */
let input = $state("");
/** 已提交的搜索词（结果卡片标题用它，输入框改了不影响已出的结果） */
let submitted = $state("");
let loading = $state(false);
let error = $state("");
let result = $state<{
	hits: AnimeHit[];
	subject?: AnimeSubject;
	hasMore: boolean;
} | null>(null);
/** 没资源但查到了番时的封面加载失败标记 */
let coverFailed = $state(false);
/** 最近几次搜索，点一下就能重搜 */
let history = $state<string[]>([]);

const HISTORY_KEY = "eo_anime_search_history";
const HISTORY_MAX = 6;

function readHistory(): string[] {
	try {
		const raw = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]");
		return Array.isArray(raw)
			? raw
					.filter((x): x is string => typeof x === "string")
					.slice(0, HISTORY_MAX)
			: [];
	} catch {
		return [];
	}
}

function rememberHistory(keyword: string) {
	history = [keyword, ...history.filter((x) => x !== keyword)].slice(
		0,
		HISTORY_MAX,
	);
	try {
		localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
	} catch {
		// 隐私模式禁写：记不住就记不住，不影响搜索
	}
}

/** 同一时间只跑一次；新的输入会掐掉旧的请求 */
let inflight: AbortController | null = null;

async function run(raw: string) {
	const keyword = raw.replace(/\s+/g, " ").trim();
	if (!keyword) return;

	inflight?.abort();
	const controller = new AbortController();
	inflight = controller;

	input = keyword;
	submitted = keyword;
	loading = true;
	error = "";
	result = null;
	coverFailed = false;

	try {
		const outcome = await searchAnime(keyword, { signal: controller.signal });
		if (controller.signal.aborted) return;
		result = outcome;
		rememberHistory(keyword);
		if (!outcome.hits.length) {
			// 没资源不代表没这部番：再去条目那边确认一下，免得访客以为番名写错了
			const subject = await fallbackSubject(keyword, controller.signal).catch(
				() => undefined,
			);
			if (!controller.signal.aborted && subject) {
				result = { ...outcome, subject };
			}
		}
	} catch (e) {
		if (controller.signal.aborted) return;
		error = (e as Error).message || "搜索失败，稍后重试";
	} finally {
		if (inflight === controller) {
			loading = false;
			inflight = null;
		}
	}
}

function onKeydown(event: KeyboardEvent) {
	// 输入法组字时回车是在选词，不是提交
	if (event.isComposing) return;
	if (event.key !== "Enter") return;
	event.preventDefault();
	void run(input);
}

$effect(() => {
	history = readHistory();
	return () => inflight?.abort();
});

const card = $derived(
	result ? hitsToCard(submitted, result.hits, result.subject) : null,
);
</script>

<div class="anime-finder">
	<div class="flex flex-col gap-2 sm:flex-row sm:items-center">
		<div class="relative flex-1">
			<Icon
				icon="material-symbols:search-rounded"
				class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[1.05rem] text-black/35 dark:text-white/35"
			/>
			<input
				type="search"
				class="h-10 w-full rounded-xl border border-black/10 bg-black/[0.025] pl-9 pr-3 text-sm text-90 outline-none transition placeholder:text-black/35 focus:border-[var(--primary)] focus:bg-transparent dark:border-white/10 dark:bg-white/[0.045] dark:placeholder:text-white/35"
				placeholder="搜番剧资源，如「葬送的芙莉莲」"
				aria-label="搜索番剧资源"
				bind:value={input}
				onkeydown={onKeydown}
			/>
		</div>
		<button
			type="button"
			class="btn-regular flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-xl px-4 text-sm font-medium disabled:pointer-events-none disabled:opacity-50"
			disabled={loading || !input.trim()}
			onclick={() => void run(input)}
		>
			{#if loading}
				<Icon icon="material-symbols:progress-activity" class="anime-spin text-[1rem]" />
				搜索中
			{:else}
				<Icon icon="material-symbols:travel-explore-rounded" class="text-[1rem]" />
				找资源
			{/if}
		</button>
	</div>

	{#if history.length}
		<div class="mt-2 flex flex-wrap items-center gap-1.5">
			<span class="text-[0.68rem] text-black/35 dark:text-white/35">最近：</span>
			{#each history as keyword (keyword)}
				<button
					type="button"
					class="rounded-full bg-black/[0.045] px-2 py-0.5 text-[0.68rem] text-black/55 transition hover:bg-black/[0.08] hover:text-[var(--primary)] dark:bg-white/[0.08] dark:text-white/55 dark:hover:bg-white/[0.14]"
					onclick={() => void run(keyword)}
				>
					{keyword}
				</button>
			{/each}
		</div>
	{/if}

	{#if error}
		<p class="mt-3 flex items-start gap-1.5 text-[0.78rem] leading-relaxed text-red-500">
			<Icon icon="material-symbols:error-outline-rounded" class="mt-px shrink-0 text-[1rem]" />
			<span>
				{error}
				<span class="text-black/40 dark:text-white/40">
					（资源站这会儿没响应。番剧收藏在上面，不受影响。）
				</span>
			</span>
		</p>
	{:else if loading}
		<p class="mt-3 flex items-center gap-2 text-[0.78rem] text-black/45 dark:text-white/45">
			<Icon icon="material-symbols:progress-activity" class="anime-spin text-[1rem]" />
			正在向 Anime Garden 查「{submitted}」…
		</p>
	{:else if result}
		{#if card && card.items.length}
			<div class="mt-3">
				<AnimeCard card={card} />
			</div>
			{#if result.hasMore}
				<p class="mt-2 text-[0.68rem] text-black/35 dark:text-white/35">
					只取了最新的 {result.hits.length} 条，换更具体的番名或加集数可以缩小范围。
				</p>
			{/if}
		{:else if result.subject}
			<!-- 条目有、资源没有：把番名和封面亮出来，说明是「这部番暂时没种子」 -->
			<div
				class="mt-3 flex items-center gap-3 rounded-xl border border-black/10 bg-black/[0.02] p-3 dark:border-white/10 dark:bg-white/[0.03]"
			>
				{#if !coverFailed}
					<img
						src={subjectPosterUrl(result.subject.id, "small")}
						alt=""
						width="56"
						height="79"
						loading="lazy"
						decoding="async"
						referrerpolicy="no-referrer"
						class="h-[4.9rem] w-14 shrink-0 rounded-md object-cover shadow-sm"
						onerror={() => (coverFailed = true)}
					/>
				{/if}
				<div class="min-w-0">
					<p class="truncate text-sm font-bold text-90">{result.subject.name}</p>
					<p class="mt-0.5 text-[0.7rem] text-black/45 dark:text-white/45">
						{result.subject.date ?? ""}
						{result.subject.eps ? ` · ${result.subject.eps} 集` : ""}
					</p>
					<p class="mt-1 text-[0.72rem] leading-relaxed text-black/55 dark:text-white/55">
						这部番存在，但 Anime Garden 现在没有它的种子。换个说法（日文原名 / 罗马音）再试，或者过阵子再来。
					</p>
				</div>
			</div>
		{:else}
			<p class="mt-3 text-[0.78rem] leading-relaxed text-black/50 dark:text-white/50">
				没搜到「{submitted}」。试试别的写法：中文译名 / 日文原名 / 罗马音，或者去掉
				「第二季」「剧场版」这类限定词。
			</p>
		{/if}
	{/if}
</div>

<style>
	.anime-finder :global(.anime-spin) {
		animation: anime-finder-spin 1.1s linear infinite;
	}

	@keyframes anime-finder-spin {
		to {
			transform: rotate(360deg);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.anime-finder :global(.anime-spin) {
			animation: none;
		}
	}
</style>
