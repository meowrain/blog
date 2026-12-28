<script lang="ts">
import Icon from "@iconify/svelte";
import {
	type AnimeCard,
	type AnimeItem,
	formatAnimeDate,
	formatAnimeSize,
} from "./anime-card";

/**
 * 对话里的「找番结果」磁链卡。
 *
 * 只做展示和复制，不拉起 BT 客户端 —— 磁链一点就会跳出系统的下载器，
 * 访客多半只是想先把链接拿走。所以每行一个「复制」，来源站详情页做成
 * 次要链接。
 *
 * 复制用 clipboard API；非安全上下文（http 或老浏览器）会直接失败，
 * 这时退回「选中文本」—— 反正磁链在 DOM 里，用户能自己框选。
 */
interface Props {
	card: AnimeCard;
}
let { card }: Props = $props();

/** 刚复制成功的那条磁链（按 magnet 认，2 秒后清掉提示） */
let copied = $state("");
let copyFailed = $state("");

/**
 * 封面加载失败。镜像挂了 / 图被删时宁可整块收起，也不留一个空框。
 * 每张卡是一个实例，不用管换番时的重置。
 */
let coverFailed = $state(false);

async function copy(item: AnimeItem) {
	copyFailed = "";
	try {
		await navigator.clipboard.writeText(item.magnet);
		copied = item.magnet;
		setTimeout(() => {
			if (copied === item.magnet) copied = "";
		}, 2000);
	} catch {
		copied = "";
		copyFailed = item.magnet;
		setTimeout(() => {
			if (copyFailed === item.magnet) copyFailed = "";
		}, 2000);
	}
}
</script>

<div
	class="overflow-hidden rounded-xl border border-black/[0.08] bg-[var(--card-bg)] dark:border-white/10"
>
	<div class="flex items-center gap-2 border-b border-black/5 px-3 py-2 dark:border-white/10">
		<Icon
			icon="material-symbols:travel-explore-rounded"
			class="shrink-0 text-[length:var(--chat-fs-icon,1.05rem)] text-[var(--primary)]"
		/>
		<span class="min-w-0 flex-1 truncate text-[length:var(--chat-fs-ui,0.8rem)] font-bold text-90">{card.title}</span>
		<span class="shrink-0 text-[length:var(--chat-fs-caption,0.65rem)] text-black/40 dark:text-white/40">
			{card.items.length} 条
		</span>
	</div>

	{#if card.subject}
		<!-- 头部：Bangumi 条目（封面 + 评分 + 集数）。封面走 bgm.animes.garden 的转码接口，
		     lain.bgm.tv 的原图在国内打不开。图挂了就只收起图，文字信息照留。 -->
		{@const subject = card.subject}
		<div class="flex gap-2.5 border-b border-black/5 bg-black/[0.02] px-3 py-2.5 dark:border-white/10 dark:bg-white/[0.03]">
			{#if !coverFailed}
				<img
					src={subject.cover}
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
			<div class="flex min-w-0 flex-1 flex-col justify-center gap-1">
				<div class="flex items-baseline gap-1.5">
					<span class="min-w-0 truncate text-[length:var(--chat-fs-lead,0.82rem)] font-bold text-90">{subject.name}</span>
					{#if subject.score}
						<span class="shrink-0 font-mono text-[length:var(--chat-fs-meta,0.7rem)] font-bold text-amber-500">
							{subject.score.toFixed(1)}
						</span>
					{/if}
				</div>
				{#if subject.original}
					<span class="truncate text-[length:var(--chat-fs-caption,0.65rem)] text-black/45 dark:text-white/45">
						{subject.original}
					</span>
				{/if}
				<span class="flex flex-wrap items-center gap-1 text-[length:var(--chat-fs-caption,0.62rem)]">
					{#if subject.platform}
						<span class="rounded bg-black/[0.05] px-1.5 py-0.5 text-black/50 dark:bg-white/10 dark:text-white/50">
							{subject.platform}
						</span>
					{/if}
					{#if subject.eps}
						<span class="rounded bg-black/[0.05] px-1.5 py-0.5 text-black/50 dark:bg-white/10 dark:text-white/50">
							{subject.eps} 集
						</span>
					{/if}
					{#if subject.date}
						<span class="text-black/35 dark:text-white/35">{subject.date}</span>
					{/if}
					{#if subject.page}
						<a
							href={subject.page}
							target="_blank"
							rel="noopener noreferrer"
							class="ml-auto flex shrink-0 items-center gap-0.5 text-black/40 no-underline transition hover:text-[var(--primary)] dark:text-white/40"
						>
							Bangumi
							<Icon icon="material-symbols:open-in-new-rounded" class="text-[length:var(--chat-fs-icon-sm,0.7rem)]" />
						</a>
					{/if}
				</span>
			</div>
		</div>
	{/if}

	<ol class="divide-y divide-black/5 dark:divide-white/10">
		{#each card.items as item (item.magnet)}
			<li class="px-3 py-2">
				<div class="flex items-start gap-2">
					<span class="min-w-0 flex-1">
						<span class="line-clamp-2 text-[length:var(--chat-fs-ui,0.78rem)] font-semibold leading-snug text-90">
							{item.title}
						</span>
						<span class="mt-1 flex flex-wrap items-center gap-1 text-[length:var(--chat-fs-caption,0.65rem)]">
							{#if item.fansub}
								<span
									class="rounded bg-[color-mix(in_oklch,var(--primary)_12%,transparent)] px-1.5 py-0.5 font-medium text-[var(--primary)]"
								>
									{item.fansub}
								</span>
							{/if}
							{#if item.episodes}
								<span
									class="rounded bg-black/[0.05] px-1.5 py-0.5 font-mono text-black/60 dark:bg-white/10 dark:text-white/60"
									title="集数"
								>
									{item.episodes}
								</span>
							{/if}
							{#each item.specs as spec}
								<span class="rounded bg-black/[0.05] px-1.5 py-0.5 text-black/50 dark:bg-white/10 dark:text-white/50">
									{spec}
								</span>
							{/each}
							{#if item.size > 0}
								<span class="font-mono text-black/40 dark:text-white/40">
									{formatAnimeSize(item.size)}
								</span>
							{/if}
							{#if item.published}
								<span class="text-black/35 dark:text-white/35">{formatAnimeDate(item.published)}</span>
							{/if}
						</span>
					</span>

					<span class="flex shrink-0 flex-col items-end gap-1">
						<button
							type="button"
							class="flex items-center gap-1 rounded-md px-2 py-1 text-[length:var(--chat-fs-caption,0.65rem)] font-bold transition {copied ===
							item.magnet
								? 'bg-[color-mix(in_oklch,#10b981_18%,transparent)] text-emerald-600 dark:text-emerald-400'
								: 'bg-[var(--primary)] text-white hover:opacity-90'}"
							title="把这条磁链复制到剪贴板"
							onclick={() => copy(item)}
						>
							<Icon
								icon={copied === item.magnet
									? "material-symbols:check-rounded"
									: "material-symbols:content-copy-rounded"}
								class="text-[length:var(--chat-fs-title,0.85rem)]"
							/>
							{copied === item.magnet ? "已复制" : "复制磁链"}
						</button>
						{#if item.page}
							<a
								href={item.page}
								target="_blank"
								rel="noopener noreferrer"
								class="flex items-center gap-0.5 text-[length:var(--chat-fs-caption,0.62rem)] text-black/40 no-underline transition hover:text-[var(--primary)] dark:text-white/40"
							>
								来源页
								<Icon icon="material-symbols:open-in-new-rounded" class="text-[length:var(--chat-fs-icon-sm,0.7rem)]" />
							</a>
						{/if}
					</span>
				</div>

				{#if copyFailed === item.magnet}
					<!-- clipboard 被拒（http 页面 / 浏览器策略）：把磁链摊出来让人自己选 -->
					<textarea
						class="mt-1.5 h-12 w-full resize-none break-all rounded-md bg-black/[0.04] p-1.5 font-mono text-[length:var(--chat-fs-caption,0.6rem)] text-black/60 dark:bg-white/[0.06] dark:text-white/60"
						readonly
						value={item.magnet}
						onfocus={(e) => e.currentTarget.select()}
					></textarea>
				{/if}
			</li>
		{/each}
	</ol>
</div>
