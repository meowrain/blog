<script lang="ts">
import Icon from "@iconify/svelte";
import {
	CHAT_PERSONAS,
	type ChatPersonaId,
	type ChatPersonaSettings,
	MAX_CUSTOM_PROMPT_CHARS,
	limitCustomPrompt,
} from "@utils/chat-persona-core";

let {
	settings,
	open,
	disabled = false,
	iconOnly = false,
	onchange,
	ontoggle,
	onclose,
}: {
	settings: ChatPersonaSettings;
	open: boolean;
	disabled?: boolean;
	/** 悬浮面板窄顶栏里只留图标（title / aria-label 仍带人格名） */
	iconOnly?: boolean;
	onchange: (settings: ChatPersonaSettings) => void;
	ontoggle: () => void;
	onclose: () => void;
} = $props();

let triggerEl = $state<HTMLButtonElement | null>(null);
const selected = $derived(
	CHAT_PERSONAS.find((preset) => preset.id === settings.persona) ??
		CHAT_PERSONAS[0],
);
const customLength = $derived(Array.from(settings.customPrompt).length);

function selectPersona(id: ChatPersonaId) {
	onchange({ ...settings, persona: id });
}

function updateCustomPrompt(value: string) {
	onchange({ ...settings, customPrompt: limitCustomPrompt(value) });
}

function onKeydown(event: KeyboardEvent) {
	if (!open || event.key !== "Escape") return;
	event.stopPropagation();
	onclose();
	triggerEl?.focus();
}
</script>

<svelte:window onkeydowncapture={onKeydown} />

<!-- 悬浮面板（FindAgent）里 iconOnly：只留图标，文字靠 title / aria-label 说明 -->
<div class="relative shrink-0">
	<button
		bind:this={triggerEl}
		type="button"
		class="chat-persona-trigger flex h-8 items-center justify-center gap-1.5 rounded-full bg-black/[0.05] text-[length:var(--chat-fs-ui,0.75rem)] font-medium text-black/65 transition hover:bg-black/[0.09] disabled:opacity-40 dark:bg-white/[0.08] dark:text-white/65 dark:hover:bg-white/[0.14] {iconOnly
			? 'w-8 px-0'
			: 'max-w-[8.5rem] px-2.5 sm:px-3'}"
		title={iconOnly
			? `助手人格：${selected.label}（点击切换 / 自定义提示词）`
			: "切换助手人格或设置自定义提示词"}
		aria-label={`助手人格：${selected.label}`}
		aria-expanded={open}
		aria-controls="chat-persona-panel"
		{disabled}
		onclick={ontoggle}
	>
		<Icon icon={selected.icon} class="shrink-0 text-[length:var(--chat-fs-icon,1.05rem)]" />
		{#if !iconOnly}
			<span class="truncate">{selected.label}</span>
		{/if}
	</button>

	{#if open && !disabled}
		<button
			type="button"
			class="fixed inset-0 z-30 cursor-default"
			aria-label="关闭人格设置"
			onclick={onclose}
		></button>
		<div
			id="chat-persona-panel"
			class="absolute right-0 top-10 z-40 w-[min(22rem,calc(100vw-2rem))] rounded-2xl border border-black/[0.08] bg-[var(--card-bg)] p-3 shadow-xl shadow-black/10 backdrop-blur-xl dark:border-white/10"
			role="dialog"
			aria-label="助手人格设置"
		>
			<p class="px-1 text-[length:var(--chat-fs-meta,0.72rem)] font-medium text-black/45 dark:text-white/45">
				选一个今天陪你聊天的助手
			</p>
			<div class="mt-2 space-y-1.5">
				{#each CHAT_PERSONAS as preset (preset.id)}
					<button
						type="button"
						class="flex w-full items-start gap-2.5 rounded-xl border px-3 py-2.5 text-left transition {settings.persona ===
						preset.id
							? 'border-[var(--primary)]/35 bg-[var(--primary)]/[0.08]'
							: 'border-transparent hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'}"
						aria-pressed={settings.persona === preset.id}
						onclick={() => selectPersona(preset.id)}
					>
						<Icon
							icon={preset.icon}
							class="mt-0.5 shrink-0 text-[length:var(--chat-fs-icon-lg,1.15rem)] {settings.persona === preset.id
								? 'text-[var(--primary)]'
								: 'text-black/45 dark:text-white/45'}"
						/>
						<span class="min-w-0 flex-1">
							<span class="block text-[length:var(--chat-fs-lead,0.82rem)] font-medium text-90">{preset.label}</span>
							<span class="mt-0.5 block text-[length:var(--chat-fs-meta,0.7rem)] leading-relaxed text-black/45 dark:text-white/45">
								{preset.description}
							</span>
						</span>
						{#if settings.persona === preset.id}
							<Icon icon="material-symbols:check-rounded" class="mt-0.5 text-[length:var(--chat-fs-icon,1rem)] text-[var(--primary)]" />
						{/if}
					</button>
				{/each}
			</div>

			<div class="mt-3 border-t border-black/[0.07] pt-3 dark:border-white/10">
				<div class="flex items-center justify-between gap-2 px-1">
					<label for="chat-custom-prompt" class="text-[length:var(--chat-fs-ui,0.75rem)] font-medium text-90">
						自定义提示词
					</label>
					<span class="text-[length:var(--chat-fs-caption,0.65rem)] text-black/35 dark:text-white/35">
						{customLength}/{MAX_CUSTOM_PROMPT_CHARS}
					</span>
				</div>
				<textarea
					id="chat-custom-prompt"
					value={settings.customPrompt}
					maxlength={MAX_CUSTOM_PROMPT_CHARS * 2}
					rows="4"
					class="mt-2 w-full resize-y rounded-xl border border-black/10 bg-black/[0.025] px-3 py-2 text-[length:var(--chat-fs-ui,0.78rem)] leading-relaxed text-90 outline-none transition placeholder:text-black/30 focus:border-[var(--primary)]/50 dark:border-white/10 dark:bg-white/[0.04] dark:placeholder:text-white/25"
					placeholder="直接用大白话写，比如：回答简短一点，吐槽我的想法，但别骂人。"
					oninput={(event) => updateCustomPrompt(event.currentTarget.value)}
				></textarea>
				<div class="mt-1.5 flex items-center justify-between gap-2 px-1 text-[length:var(--chat-fs-caption,0.65rem)] text-black/35 dark:text-white/35">
					<span>会自动保存，下一条消息生效</span>
					{#if settings.customPrompt}
						<button
							type="button"
							class="transition hover:text-[var(--primary)]"
							onclick={() => updateCustomPrompt("")}
						>
							清空
						</button>
					{/if}
				</div>
			</div>
		</div>
	{/if}
</div>
