<script lang="ts">
import Icon from "@iconify/svelte";
import {
	type ConversationMeta,
	MAX_CONVERSATIONS,
	type SessionStatus,
	canMutate,
	canSelect,
	canStartNew,
	deriveTitle,
	nextStatus,
	parseHistoryMessages,
	planEdit,
	planRegenerate,
	pushMirror,
	removeConversation,
	renameConversation,
	touchConversation,
	toolTraceFromParts,
	truncateBefore,
	upsertConversation,
} from "@utils/chat-core";
import {
	CHAT_TOOL_LABELS,
	UNTITLED_CONVERSATION,
	buildExportFileName,
	buildMarkdown,
	buildShareCardUrl,
	collectToolTags,
	dateStamp,
	firstQuestionSentence,
	hasExportableContent,
	toExportTurns,
} from "@utils/chat-export";
import { stepPreviewIndex } from "@utils/chat-image-preview";
import { readArticleContext } from "@utils/article-context";
import {
	COMPRESS_LADDER,
	type CompressStep,
	MAX_IMAGES_PER_TURN,
	MAX_SOURCE_BYTES,
	checkImageBudget,
	mirrorForRequest,
} from "@utils/chat-images";
import {
	createChatMarkdown,
	loadChatMarkdownWithMath,
	mayContainMath,
	renderChatMarkdown,
} from "@utils/chat-markdown";
import { WIPE_MS, motionMs } from "@utils/chat-motion";
import {
	type ChatPersonaSettings,
	limitCustomPrompt,
	normalizeChatPersona,
	normalizeChatPersonaSettings,
} from "@utils/chat-persona-core";
import {
	type CitationSource,
	type WebResult,
	buildCitationsForTexts,
	extractWebResults,
} from "@utils/citations";
import type { SupportedLanguage } from "@utils/code-highlight";
import {
	codeHighlightVersion,
	ensureCodeHighlight,
	highlightCode,
	mayContainCodeFence,
} from "@utils/code-highlight-runtime.svelte";
import { buildFollowups, hasCodeBlock } from "@utils/followups";
import {
	SPEECH_INPUT_OPTIONS,
	type SpeechRecognitionCtor,
	type SpeechRecognitionErrorEventLike,
	type SpeechRecognitionEventLike,
	type SpeechRecognitionLike,
	VOICE_AUTOSEND_KEY,
	type VoiceState,
	canUseSpeechInput,
	flushTranscript,
	isSilentSpeechError,
	mergeTranscript,
	readAutoSend,
	readRecognitionResults,
	rebaseDraft,
	selectionAtEnd,
	speechErrorNotice,
	voiceTransition,
	writeAutoSend,
} from "@utils/speech-input-core";
import { reader, stopReading } from "@utils/speech-reader.svelte";
import {
	estimateCost,
	formatCost,
	formatTokens,
	hasUsage,
} from "@utils/usage-cost";
import type MarkdownIt from "markdown-it";
import { tick, untrack } from "svelte";
import { prefersReducedMotion } from "svelte/motion";
import { slide } from "svelte/transition";
import type { ChatConfig } from "../../types/config";
import AnimeCard from "../anime/AnimeCard.svelte";
import { strayAnimeCard, toolAnimeCard } from "../anime/anime-card";
import { player, togglePlay } from "../music/player.svelte";
import ChatHistory from "./ChatHistory.svelte";
import ChatOrb from "./ChatOrb.svelte";
import ChatPersonaPicker from "./ChatPersonaPicker.svelte";
import ChatPostCards from "./ChatPostCards.svelte";
import ImagePreview from "./ImagePreview.svelte";
import MessageActions from "./MessageActions.svelte";
import RadioCard from "./RadioCard.svelte";
import * as sessionStore from "./chat-session.svelte";
import { MAX_PARALLEL_RUNS } from "./chat-session.svelte";
import type {
	AssistantMsg,
	Msg,
	Part,
	QueuedMsg,
	ToolPart,
} from "./chat-session.svelte";
import { toolCategories, toolPostHits } from "./post-hits";
import { strayRadioCard, toolRadioCard } from "./radio-card";

/**
 * /chat/ 聊天页的主体 —— 一个通用 AI 助手：什么都聊，需要时自己联网查、自己翻站内文章。
 *
 * 真正干活的是 /assistant（agents/assistant）：联网走腾讯云元宝搜索，站内检索复用 /find 那套索引。
 * 接口不能跟页面同路径：页面占着 /chat/，同名时静态文件会把 POST 请求整个吃掉（见 agent 头部注释）。
 * 这里只负责把工具调用过程如实显示出来，以及历史消息的存取。
 *
 * 会话：多会话。当前会话 id 存 `eo_chat_conversation_id`（跟胶囊助手 /find 用不同的 key，
 * 两边是两段独立的对话）；会话**列表索引**存 `eo_chat_conversations`，只活在浏览器里 ——
 * 服务端的 `store.listConversations` 是账号级的、没有 userId 维度，取出来等于把整个
 * EdgeOne 项目下所有访客的会话标题一起列出去。正文仍旧从 /history 按 id 拉。
 *
 * 图片：粘贴 / 拖拽 / 选择 → 客户端压到最长边 1024 的 JPEG → 直接转 data URL 塞进消息。
 * 不做上传、没有图床、没有中转：模型收到的本来就是 base64，中间那一圈纯属多余
 * （而且图床 token 没配时整条路是坏的）。体积闸门在 utils/chat-images.ts，别再往请求里塞原图。
 */

/**
 * 页面传进来的配置。两处 props 合成一次 `$props()` 调用（Svelte 5 每个组件只认一次）。
 *
 * - `usage`：`src/config.ts` 的 `chatConfig.usage`。不在组件里 import config：
 *   ChatPanel 是 client:only 的独立 chunk，把整份站点配置塞进去只为读一个开关不值当；
 *   传 props 也让它能脱离站点单独渲染。
 * - `ogImageBase`：分享图所在域名（云函数部署的 Pages 域名）。同样由 chat.astro
 *   构建期传进来，和 Layout/DataShareCard 传 data-attribute 的既有做法一致。
 * - `embedded`：全站悬浮面板形态。同一份组件、同一份后端（/assistant）、同一份会话索引，
 *   只是换成「右下角浮层 + 紧凑头部」，不再做整屏应用页。**不要再写第二个聊天组件** ——
 *   这一层就是为「两处功能永远一致」而加的开关。
 */
let {
	usage: usageCfg,
	ogImageBase = "",
	embedded = false,
	onclose,
}: {
	usage?: ChatConfig["usage"];
	ogImageBase?: string;
	embedded?: boolean;
	/** 悬浮形态下点「收起」的回调（挂载它的外壳负责真正收起面板） */
	onclose?: () => void;
} = $props();

/**
 * 悬浮面板的「收起」：优先走 `onclose`；没传就派发一个 DOM 事件，
 * 这样任何外壳都能用 `window.addEventListener("chat-panel-close", ...)` 接住。
 */

/** 会话累计 / 单轮两档；见 src/types/config.ts 的 ChatConfig */
let usageScope = $derived(usageCfg?.scope ?? "session");
let usageOn = $derived(!!usageCfg?.enable);

/** 单价没配就只显示 token（`estimateCost` 自己会返回 null） */
let usagePricing = $derived(usageCfg?.pricing);

/** 一条待发送的图片 */
type Attachment = {
	id: string;
	/** 气泡里显示的图：处理中是本地 objectURL，压完换成 data URL（省一次 objectURL 生命周期） */
	preview: string;
	/** 真正发出去的 data URL；处理中为空 */
	dataUrl: string;
	status: "processing" | "done" | "error";
	error?: string;
};

const convKey = "eo_chat_conversation_id";
const listKey = "eo_chat_conversations";
const personaKey = "eo_chat_persona";

/** 输入框长高的上限，必须和 .chat-input 的 `max-height: 160px` 一致（见 autoGrow） */
const MAX_INPUT_H = 160;
/** 软键盘弹起判据：可见高度比窗口矮这么多才算（URL 栏伸缩通常远小于 80px） */
const KEYBOARD_MIN_DELTA = 80;
/** 补偿高度要扣掉的底部呼吸（与 Layout 里那条高度规则里的 1rem 对齐） */
const VISIBLE_GAP = 16;
/** 可见区太矮时不做补偿，交给页面自己滚 */
const KEYBOARD_MIN_ROOM = 200;

/**
 * 工具名 → 界面上说人话的标签。
 *
 * 导出文本也用同一份（`@utils/chat-export` 的 CHAT_TOOL_LABELS）：界面写「联网搜索」、
 * 导出的 .md 里冒出 `web_search` 会很怪。
 */
const TOOL_LABELS: Record<string, string> = CHAT_TOOL_LABELS;

const TOOL_RUNNING_TEXT: Record<string, string> = {
	web_search: "正在联网搜索…",
	search: "正在翻站内文章…",
	radio_tracks: "正在找歌…",
	radio_play: "正在整理播放卡…",
	anime_search: "正在搜种子…",
};

const TOOL_ICONS: Record<string, string> = {
	web_search: "material-symbols:travel-explore-rounded",
	search: "material-symbols:menu-book-outline-rounded",
	radio_tracks: "material-symbols:library-music-outline-rounded",
	radio_play: "material-symbols:radio-rounded",
	anime_search: "material-symbols:travel-explore-rounded",
};

/**
 * 当前页面是不是一篇文章（全站悬浮面板才有意义；/chat/ 页面永远是 null）。
 *
 * 只在**打开面板 / 换页**时重算，不在渲染里读 DOM：抽取要遍历整篇正文，
 * 每帧跑一次会把浮层拖卡。`readArticleContext()` 不在文章页时返回 null。
 */
let pageArticle = $state<{ slug: string; title: string } | null>(null);

/** 重新读一次当前页文章（打开面板 / Swup 换页后调） */
function refreshPageArticle() {
	pageArticle = embedded ? readArticleContext() : null;
}

/**
 * 空的输入框建议。文章页换成「讲解 / 出题 / 批改」那一组 —— 悬浮面板在文章页时
 * 这三个动作才是访客最可能想要的（和改造前的胶囊助手一致）。
 */
const SUGGESTIONS_DEFAULT = [
	{
		icon: "material-symbols:newspaper-outline-rounded",
		text: "最近有什么值得关注的 AI 新闻？",
	},
	{
		icon: "material-symbols:menu-book-outline-rounded",
		text: "站内有没有讲 Redis 的文章？",
	},
	{
		icon: "material-symbols:lightbulb-outline-rounded",
		text: "用大白话解释一下 CAP 定理",
	},
	{
		icon: "material-symbols:travel-explore-rounded",
		text: "帮我找找《葬送的芙莉莲》的资源",
	},
];

/** 文章页的开场白：讲解 / 出题 / 批改直接摆在用户面前 */
const SUGGESTIONS_ARTICLE = [
	{
		icon: "material-symbols:school-outline-rounded",
		text: "讲解这篇",
	},
	{
		icon: "material-symbols:quiz-outline-rounded",
		text: "出题考考我",
	},
	{
		icon: "material-symbols:lightbulb-outline-rounded",
		text: "这篇文章讲了什么？",
	},
];

let suggestions = $derived(
	embedded && pageArticle?.title ? SUGGESTIONS_ARTICLE : SUGGESTIONS_DEFAULT,
);

/**
 * 悬浮面板的「收起」：优先走 `onclose`；没传就派发一个 DOM 事件，
 * 这样任何外壳都能用 `window.addEventListener("chat-panel-close", ...)` 接住。
 */
function dispatchEmbeddedClose() {
	if (onclose) onclose();
	else if (typeof window !== "undefined") {
		window.dispatchEvent(new CustomEvent("chat-panel-close"));
	}
}

/**
 * 悬浮形态下，Esc 收起整个面板（捕获阶段）。
 *
 * 顺序：人格面板 → 会话抽屉 → 整个浮层。放在捕获阶段是为了先于抽屉自己的
 * （window 冒泡）监听判定：抽屉开着时只收抽屉并 `preventDefault()`，
 * 抽屉那边看到 `defaultPrevented` 就不再重复处理，浮层也不会被顺手关掉。
 */
function onEmbeddedKeydownCapture(e: KeyboardEvent) {
	if (e.key !== "Escape" || e.defaultPrevented) return;
	if (personaOpen) {
		personaOpen = false;
		e.preventDefault();
		return;
	}
	if (historyOpen) {
		historyOpen = false;
		e.preventDefault();
		return;
	}
	dispatchEmbeddedClose();
}

function readPersonaSettings(): ChatPersonaSettings {
	try {
		return normalizeChatPersonaSettings(
			JSON.parse(localStorage.getItem(personaKey) ?? "{}"),
		);
	} catch {
		return { persona: "default", customPrompt: "" };
	}
}

function savePersonaSettings(next: ChatPersonaSettings) {
	personaSettings = {
		persona: normalizeChatPersona(next.persona),
		customPrompt: limitCustomPrompt(next.customPrompt),
	};
	try {
		localStorage.setItem(personaKey, JSON.stringify(personaSettings));
	} catch {
		// 隐私模式 / 配额满时只在当前页面生效
	}
}

function getOrCreateConversationId(): string {
	const cached = localStorage.getItem(convKey);
	if (cached) return cached;
	const fresh = crypto.randomUUID();
	localStorage.setItem(convKey, fresh);
	return fresh;
}

function rotateConversationId(): string {
	const fresh = crypto.randomUUID();
	localStorage.setItem(convKey, fresh);
	return fresh;
}

/** 读会话索引；脏数据一律当空处理，坏掉的 localStorage 不该让整页打不开 */
function readIndex(): ConversationMeta[] {
	try {
		const raw = JSON.parse(localStorage.getItem(listKey) ?? "[]");
		if (!Array.isArray(raw)) return [];
		return raw
			.filter(
				(c): c is ConversationMeta =>
					!!c &&
					typeof c.id === "string" &&
					!!c.id &&
					typeof c.title === "string" &&
					typeof c.updatedAt === "number",
			)
			.slice(0, MAX_CONVERSATIONS);
	} catch {
		return [];
	}
}

function writeIndex(next: ConversationMeta[]) {
	conversations = next;
	try {
		localStorage.setItem(listKey, JSON.stringify(next));
	} catch {
		// 隐私模式 / 配额满：列表只在内存里活得下去，不影响聊天
	}
}

/** 有指针无索引的旧数据：先建一条占位，回放成功后用首条用户消息回填标题 */
function migrateLegacy(): ConversationMeta[] {
	const index = readIndex();
	if (index.length) return index;
	const pointer = localStorage.getItem(convKey);
	if (!pointer) return [];
	const seeded: ConversationMeta[] = [
		{ id: pointer, title: "之前的对话", updatedAt: Date.now() },
	];
	try {
		localStorage.setItem(listKey, JSON.stringify(seeded));
	} catch {
		/* 忽略 */
	}
	return seeded;
}

/**
 * 代码块高亮：交给 shiki 运行时（`utils/code-highlight-runtime.svelte.ts`，动态 import）。
 *
 * 这里**先读一下就绪版本号**再转手 —— 这是本文件最容易漏的一处：气泡 HTML 来自
 * `citedParts(m)`，它的依赖只有 `m`，光把高亮器从 null 赋成实例不会让气泡重算，
 * 表现就是「进页面一直是灰的，切一次会话才变彩」。读一次 `$state` 就把「高亮就绪」
 * 挂到了这段模板的依赖上，shiki 到位 / 语言包补齐时气泡自己重渲染。
 */
function highlightCodeForChat(
	code: string,
	lang: SupportedLanguage,
): string | null {
	codeHighlightVersion();
	return highlightCode(code, lang);
}

// 正文里的外链一律新窗口打开（站内相对链接照旧）；公式与流式兜底见 utils/chat-markdown
const md = createChatMarkdown({
	externalLinksInNewTab: true,
	highlightCode: highlightCodeForChat,
});
// 表格 wrap 在 createChatMarkdown 里随实例一起注册，这里不必再调（气泡与文章侧一致）

/**
 * 带公式的实例按需加载：模型第一次在回答里吐 `$` 才去拉插件。
 * 静态引入会给全站每页多背一个 katex（文章侧的公式是构建期渲染的，客户端本来没有这包）。
 */
let mdMath = $state<MarkdownIt | null>(null);
let mathLoading = false;

function ensureMathMarkdown() {
	if (mdMath || mathLoading) return;
	mathLoading = true;
	void loadChatMarkdownWithMath({
		externalLinksInNewTab: true,
		highlightCode: highlightCodeForChat,
	}).then((m) => {
		mdMath = m;
	});
}

/**
 * 渲染一段正文：公式实例还没到位时先按纯 Markdown 出，同时后台拉插件。
 *
 * `links` 是这一段的脚注表（见 `citedParts`）：给了就把 `[n](url)` 渲染成上标，
 * 与下方的来源列表编号一一对应。
 */
function renderPart(content: string, links?: Map<string, number>): string {
	if (!mdMath && mayContainMath(content)) ensureMathMarkdown();
	// 有代码围栏才去拉 shiki（几百 KB 的 chunk，绝大多数回答用不上）
	if (mayContainCodeFence(content)) ensureCodeHighlight();
	return renderChatMarkdown(mdMath ?? md, content, links);
}
/** 输入框里待发的那条（全局一份：切会话时清空，见 design 决策 7） */
let input = $state("");
let shellEl = $state<HTMLDivElement | null>(null);
let listEl = $state<HTMLDivElement | null>(null);
let inputEl = $state<HTMLTextAreaElement | null>(null);
let fileEl = $state<HTMLInputElement | null>(null);
let personaSettings = $state(readPersonaSettings());
let personaOpen = $state(false);

let conversations = $state<ConversationMeta[]>([]);
/** 界面正在看哪条会话 —— 和「哪条在跑」无关，后者在 sessionStore 里按 id 存 */
let currentId = $state("");
/**
 * 会话列表：桌面端是常驻侧栏，窄屏是抽屉。
 * 组件是 client:only 的，初始化时就能问 matchMedia —— 不要先写 true 再在 $effect 里改，
 * 那样手机端会先闪一下抽屉再收回去。
 *
 * 悬浮面板（embedded）里没有「常驻侧栏」：浮层本来就只有 24rem 宽，再拆一列就放不下
 * 消息了。列表一律走覆盖式抽屉，所以这里从 false 起步。
 */
const XLP_QUERY = "(min-width: 1280px)";
let historyOpen = $state(
	!embedded && typeof window !== "undefined" && window.matchMedia(XLP_QUERY).matches,
);
/**
 * 桌面端（xl 以上）。移动端那份抽屉在 DOM 里一直存在、只是被 `xl:hidden` 藏掉，
 * 它照样会收到 open 并去锁 body —— 桌面端 page 就滚不动了。所以宽度这层要单独判一次：
 * 宽屏时把移动端抽屉的 open 直接压成 false。
 *
 * 悬浮面板不适用：它没有 xl 常驻列，抽屉在浮层里任何宽度都该能开。
 */
let wide = $state(
	!embedded && typeof window !== "undefined" && window.matchMedia(XLP_QUERY).matches,
);

$effect(() => {
	if (embedded) return; // 悬浮面板没有常驻侧栏，宽度不影响列表形态
	const mq = window.matchMedia(XLP_QUERY);
	function onChange(e: MediaQueryListEvent) {
		wide = e.matches;
	}
	mq.addEventListener("change", onChange);
	return () => mq.removeEventListener("change", onChange);
});
/**
 * 触摸设备判定。用它而不是 `max-md`：iPad 竖屏 768px 宽、桌面窄窗口 375px 宽都真实存在，
 * 真正决定「有没有 Shift 键、要不要 16px 字号防 iOS 缩放」的是输入方式，不是宽度。
 * 组件是 client:only 的，这里可以直接问 matchMedia。
 */
let coarse = $state(
	typeof window !== "undefined" &&
		window.matchMedia("(pointer: coarse)").matches,
);

// 接了外接鼠标 / 拔掉平板键盘，输入方式会变，回车行为和提示文案跟着变就行
$effect(() => {
	const mq = window.matchMedia("(pointer: coarse)");
	function onChange(e: MediaQueryListEvent) {
		coarse = e.matches;
	}
	mq.addEventListener("change", onChange);
	return () => mq.removeEventListener("change", onChange);
});
let attachments = $state<Attachment[]>([]);
let dragging = $state(false);
/**
 * 正在看的那组图。`images` 是**快照**：打开时拷一份，别直接持有响应式数组 ——
 * `clearAttachments()` 会把 `attachments` 清空，预览会当场变空。
 */
let preview = $state<{ images: string[]; index: number } | null>(null);
/**
 * 正在编辑的 user 消息。带上 `sessionId`：切走再切回来不该还停在那条上，
 * 索引也只在同一条会话里才有意义。
 */
let editing = $state<{ sessionId: string; index: number } | null>(null);
/** 编辑框里的草稿（全局一份，和输入区同理：一次只编辑一条） */
let editDraft = $state("");

/**
 * 消息列正在「擦除」：删 / 清空**当前**会话时，整列淡出 → 换内容 → 淡入。
 *
 * 只在服务端**成功之后**才置真 —— 请求一发出就开始淡出的话，Slow 3G 下输入框
 * 会淡着好几秒。请求期间屏幕上动的是会话列表那一行的行内转圈。
 */
let wiping = $state(false);
/** 顶栏「清空」正在等服务端：按钮转圈 + 禁用，防止连点 */
let clearing = $state(false);
/** 减少动效：JS 侧决定「等不等」，CSS 侧另有 media query */
let reducedMotion = $derived(prefersReducedMotion.current);

function waitMotion(ms: number): Promise<void> {
	const wait = motionMs(ms, reducedMotion);
	return wait > 0
		? new Promise((resolve) => setTimeout(resolve, wait))
		: Promise.resolve();
}

/**
 * 删 / 清空之后换掉消息列的内容，中间垫一层淡出淡入。
 *
 * `swap` 负责真正换内容（重置 store / 切到新会话）；换完等一帧再撤掉淡出，
 * 空态才有机会先挂上去再淡进来。`wiping` 期间不再跟随滚动。
 */
async function wipeColumn(swap: () => void): Promise<void> {
	// 减少动效时整段跳过：不置 `wiping`，否则虽然 CSS 过渡被关了，
	// 换内容那一帧仍会闪一次 opacity: 0 的空列
	if (motionMs(WIPE_MS, reducedMotion) === 0) {
		swap();
		return;
	}
	wiping = true;
	await waitMotion(WIPE_MS);
	swap();
	await tick();
	// 等下一帧：这一帧里新内容刚挂上，仍在 opacity: 0 上，直接撤掉就没有淡入了
	await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
	wiping = false;
}

/**
 * 正在解码 / 压缩的图片数。它们还没进 attachments，但「处理中」要算上它们，
 * 否则压缩这一步的空窗期里发送按钮是可点的，那几张图就被悄悄丢了。
 */
let pendingOps = $state(0);

/**
 * 有没有图还在路上：解码 / 压缩中，或者已经有槽位但还没转成 data URL。
 *
 * 一律算出来而不是各处手写赋值 —— 漏改一处就会「按钮可点但图还没准备好」，
 * 用户点发送时那几张图被悄悄丢掉（旧实现踩过这个坑）。
 */
let processing = $derived(
	pendingOps > 0 || attachments.some((a) => a.status === "processing"),
);

/**
 * 当前会话的运行时（只读视图）。
 *
 * 写入一律走 `sessionStore.patch(...)`：`$derived` 拿到的是只读代理，改不动。
 * **不要**为了少改几行把 msgs / status 再声明成组件级 `$state` 去和 store 对齐 ——
 * 两套真相，并发下一定会漏。
 */
let current = $derived(sessionStore.get(currentId));
let msgs = $derived(current.msgs);
let queue = $derived(current.queue);
let notices = $derived(current.notices);
let error = $derived(current.error);
let expandedTools = $derived(current.expandedTools);
let stickToBottom = $derived(current.stickToBottom);
/** 当前这条会话自己在跑（别的会话在跑不算） */
let streaming = $derived(current.status === "streaming");
let restoring = $derived(current.status === "restoring");

/**
 * 会话累计用量条：当前会话从进页面起所有问答的 token 之和。
 *
 * 数字含义见 `chat-session.svelte.ts` 的 `SessionRuntime.usage` —— 一轮 tool loop 里
 * 每次模型调用都累进一次，所以「问一句 + 搜一次」天然是单轮的两倍多。文案据此写
 * 「本轮累计（含工具调用）」，别改成「这条回答的用量」。
 *
 * 刷新即归零（可接受）：`/history` 不返回 usage，服务端历史里也没存过。
 */
let usageTotals = $derived(current.usage);
let usageCost = $derived(estimateCost(usageTotals, usagePricing));
/** 全 0 不显示：上游没开 `include_usage` 时事件里就是三个 0，别写「0 tokens」 */
let showUsage = $derived(usageOn && hasUsage(usageTotals));
/** token 用量条默认折叠成一个小徽标，点开才看明细（常驻一行太吵） */
let usageOpen = $state(false);

/** 列表里某条会话的状态（ChatHistory 按条判定用） */
function statusOf(id: string): SessionStatus {
	return sessionStore.get(id).status;
}

function unreadOf(id: string): boolean {
	return sessionStore.get(id).unread;
}

/** 当前会话没在用 store 里的空壳（还没 ensure）时，写入前先建出来 */
function patchCurrent(fn: Parameters<typeof sessionStore.patch>[1]) {
	sessionStore.patch(currentId, fn);
}

function setStick(value: boolean) {
	if (current.stickToBottom === value) return;
	patchCurrent((rt) => {
		rt.stickToBottom = value;
	});
}

// ── 来源脚注：正文外链 → `[n]` 上标 + 气泡底部来源列表 ───────────────────

/**
 * 一条 assistant 消息的正文渲染结果。
 *
 * 编号必须**跨 text part 连续**：工具调用前后各有一段正文，第二段不能又从 1 开始。
 * 所以整条消息的 text part 一起交给 `buildCitationsForTexts`，它在内部只开一张编号表。
 * 依赖只到 `m`（`$derived.by` 会自己追 `m.parts` 的字段），流式追加文字时会重算。
 */
function citedParts(m: AssistantMsg): {
	htmls: string[];
	sources: CitationSource[];
} {
	const texts = m.parts.map((p) => (p.kind === "text" ? p.content : null));
	// 同轮的联网搜索结果拿来补标题（按 URL 匹配，匹配不到就用链接文字 / 域名）
	const webResults: WebResult[] = [];
	for (const p of m.parts) {
		if (p.kind !== "tool" || p.name !== "web_search") continue;
		webResults.push(...extractWebResults(p.content));
	}
	const cited = buildCitationsForTexts(
		texts.filter((t): t is string => t !== null),
		webResults,
	);
	let cursor = 0;
	const htmls = texts.map((text) => {
		if (text === null) return "";
		// parts 与入参一一对应；万一错位也别让整轮渲染炸掉（`?? text` 兜底）
		const piece = cited.parts[cursor++];
		// 走 renderPart 而不是裸的 renderMarkdown：公式实例按需升级，脚注表一起带过去
		return renderPart(piece?.markdown ?? text, cited.links);
	});
	return { htmls, sources: cited.sources };
}

/** 站内文章走卡片（见 ChatPostCards），这里只挑外链和单页结果 */
function toolLinks(part: ToolPart): { text: string; url: string }[] {
	if (!part.content) return [];
	try {
		const parsed = JSON.parse(part.content);
		if (Array.isArray(parsed?.results)) {
			return parsed.results
				.slice(0, 6)
				.map((r: any) => ({
					text: String(r?.title || r?.url || ""),
					url: String(r?.url || ""),
				}))
				.filter((l: { text: string; url: string }) => l.url);
		}
		if (typeof parsed?.url === "string" && parsed.url) {
			return [{ text: parsed.url, url: parsed.url }];
		}
	} catch {
		// 解析不了就不列链接，原始内容在「查看返回内容」里
	}
	return [];
}

// ── 图片：选择 / 粘贴 / 拖拽 → 压缩 → data URL ────────────────────────────

/**
 * 往**当前**会话挂一条提示。
 *
 * 后台会话答完 / 失败时的提示也挂在当前会话上（带 `sessionId`），点一下切过去 ——
 * 用户此刻看的就是这块屏幕，提示得落在他眼前。
 */
function pushNotice(
	level: "info" | "warn",
	message: string,
	sessionId?: string,
) {
	patchCurrent((rt) => {
		rt.notices.push({
			id: crypto.randomUUID(),
			level,
			message,
			...(sessionId ? { sessionId } : {}),
		});
		// 同时最多挂 3 条，旧的自动退场
		if (rt.notices.length > 3) rt.notices.splice(0, rt.notices.length - 3);
	});
}

function dropNotice(id: string) {
	patchCurrent((rt) => {
		const i = rt.notices.findIndex((n) => n.id === id);
		if (i >= 0) rt.notices.splice(i, 1);
	});
}

/** Blob → data URL。MIME 跟着 blob 走，跟实际编码保持一致（jpeg 就写 jpeg） */
function blobToDataUrl(blob: Blob): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result ?? ""));
		reader.onerror = () => reject(reader.error ?? new Error("读不出这张图"));
		reader.readAsDataURL(blob);
	});
}

/** 报错时别只丢一个 MIME：HEIC 是 iPhone 用户唯一认得的说法 */
function imageFormatLabel(file: File): string {
	if (/hei[cf]/i.test(file.type) || /\.(hei[cf])$/i.test(file.name))
		return "HEIC/HEIF";
	const sub = file.type.split("/")[1];
	return sub ? sub.toUpperCase() : file.name || "未知格式";
}

/** 解不开、又不能原样直传时的可读错误 */
function imageFormatError(file: File): Error {
	return new Error(
		`这张图是 ${imageFormatLabel(file)}，浏览器解不开。换成 JPG / PNG 再试（iPhone 可在「设置 → 相机 → 格式」里选「兼容性最佳」）。`,
	);
}

/**
 * 按给定档位压一次。环境缺 `createImageBitmap` / `OffscreenCanvas` 时原样退回 ——
 * 这条路的输出体积由 `compressToDataUrl` 的闸门兜着，别在这里假设"压了就会变小"。
 *
 * 这里同时是**格式闸门**：选择框放开到 `image/*`（iPhone 相册里 HEIC 才选得中），
 * 服务端只认 png / jpeg / webp / gif 的字节头。能解码就重编码成 JPEG，格式问题就地消掉；
 * 解不开就只剩「服务端本来就认的原图」这一条路，其余当场抛可读错误（见 imageFormatError）。
 */
async function shrink(file: File, step: CompressStep): Promise<Blob> {
	// GIF 不走 canvas：重编码只剩第一帧，动图就没了；反正它也压不小
	if (file.type === "image/gif") return file;
	if (
		typeof createImageBitmap !== "function" ||
		typeof OffscreenCanvas !== "function"
	) {
		if (SERVER_IMAGE_TYPES.includes(file.type)) return file;
		throw imageFormatError(file);
	}
	let bitmap: ImageBitmap | null = null;
	try {
		bitmap = await createImageBitmap(file);
		const scale = Math.min(
			1,
			step.edge / Math.max(bitmap.width, bitmap.height),
		);
		const width = Math.max(1, Math.round(bitmap.width * scale));
		const height = Math.max(1, Math.round(bitmap.height * scale));
		const canvas = new OffscreenCanvas(width, height);
		const ctx = canvas.getContext("2d");
		if (!ctx) {
			// 拿不到 2d 上下文：同样是「解不开」，走同一条兜底
			if (SERVER_IMAGE_TYPES.includes(file.type)) return file;
			throw imageFormatError(file);
		}
		// JPEG 没有透明通道，先铺白底，否则 png 的透明区域会变黑
		ctx.fillStyle = "#ffffff";
		ctx.fillRect(0, 0, width, height);
		ctx.drawImage(bitmap, 0, 0, width, height);
		const blob = await canvas.convertToBlob({
			type: "image/jpeg",
			quality: step.quality,
		});
		return blob.size && blob.size < file.size ? blob : file;
	} catch (e) {
		// 解不开：多半是浏览器不支持的格式（HEIC 在部分浏览器上就会走到这里）。
		// 我们已经自己抛的格式错误原样往上走，别被包成「这张图处理失败」。
		if (e instanceof Error && e.message.includes("浏览器解不开")) throw e;
		if (SERVER_IMAGE_TYPES.includes(file.type)) return file;
		throw imageFormatError(file);
	} finally {
		bitmap?.close?.();
	}
}

function formatMB(bytes: number): string {
	return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}

/**
 * 压缩 → 转 data URL → 体积闸门，一档一档往下退，最多试 `COMPRESS_LADDER` 那几档。
 *
 * 闸门不能省：`shrink()` 在旧 Safari / 微信内置浏览器里会原样返回原图，
 * 5MB 原图 base64 后 6.7MB，直接撞平台 6MB 的上限拿 500 —— 那是不可解释的失败，
 * 不如在这里明说"这张太大，换一张"。
 */
async function compressToDataUrl(file: File): Promise<string> {
	let lastSize = 0;
	for (const step of COMPRESS_LADDER) {
		// GIF 每一档都是原文件，试一次就够了
		if (step !== COMPRESS_LADDER[0] && file.type === "image/gif") break;
		const dataUrl = await blobToDataUrl(await shrink(file, step));
		if (!dataUrl.startsWith("data:image/"))
			throw new Error("这张图没转成 base64");
		if (checkImageBudget([], dataUrl).ok) return dataUrl;
		// 一档都没压小：浏览器根本没有 canvas（`shrink` 原样返回），再试几档
		// 也只是把同一个 blob 重复读四遍，直接认输
		if (lastSize && dataUrl.length === lastSize) break;
		lastSize = dataUrl.length;
	}
	throw new Error(
		`压到最小一档还是 ${(lastSize / 1024 / 1024).toFixed(1)}MB，换张小一点的图吧`,
	);
}

async function addFiles(files: File[] | FileList) {
	const list = Array.from(files ?? []);
	if (!list.length) return;
	const room = MAX_IMAGES_PER_TURN - attachments.length;
	if (room <= 0) {
		pushNotice("warn", `一条消息最多 ${MAX_IMAGES_PER_TURN} 张图片。`);
		return;
	}
	const accepted: File[] = [];
	for (const file of list.slice(0, room)) {
		// 格式不在选择框里也能从拖拽 / 粘贴进来，先挡掉明显不是图片的
		if (!file.type.startsWith("image/")) {
			pushNotice(
				"warn",
				`不是图片：${file.name || file.type || "未知"}。只收图片文件。`,
			);
			continue;
		}
		if (file.size > MAX_SOURCE_BYTES) {
			pushNotice(
				"warn",
				`${file.name || "这张图"} 是 ${formatMB(file.size)}，超过 5MB，压缩后再试。`,
			);
			continue;
		}
		accepted.push(file);
	}
	if (list.length > room)
		pushNotice(
			"warn",
			`一条消息最多 ${MAX_IMAGES_PER_TURN} 张图片，多出的没加进来。`,
		);
	if (!accepted.length) return;

	const slots = accepted.map((file) => {
		const slot: Attachment = {
			id: crypto.randomUUID(),
			preview: URL.createObjectURL(file),
			dataUrl: "",
			status: "processing",
		};
		attachments = [...attachments, slot];
		return slot;
	});
	// 串行处理：三张图很快，而并行会让"整轮合计体积"这道闸门互相看不见对方
	for (let i = 0; i < accepted.length; i++) {
		const slot = slots[i];
		// 计数增减而不是一次性赋值：解码这条 await 期间用户可能又选了一批图，
		// 直接赋值会把上一批还在路上的那几张从账上抹掉
		pendingOps += 1;
		try {
			const dataUrl = await compressToDataUrl(accepted[i]);
			// 期间用户可能已经把这张删了：那就别再加回去
			if (!attachments.some((a) => a.id === slot.id)) continue;
			const verdict = checkImageBudget(
				attachments
					.filter((a) => a.id !== slot.id && a.status === "done")
					.map((a) => a.dataUrl),
				dataUrl,
			);
			if (!verdict.ok) throw new Error(verdict.message);
			// 压完就换成 data URL 预览，把 objectURL 还回去：它现在有几百 KB，
			// 挂到页面卸载才失效，早放早省内存
			if (slot.preview.startsWith("blob:")) URL.revokeObjectURL(slot.preview);
			attachments = attachments.map((a) =>
				a.id === slot.id
					? { ...a, preview: dataUrl, dataUrl, status: "done" as const }
					: a,
			);
		} catch (e) {
			const message = (e as Error).message || "这张图处理失败";
			attachments = attachments.map((a) =>
				a.id === slot.id
					? { ...a, status: "error" as const, error: message }
					: a,
			);
			pushNotice("warn", `图片没发出去：${message}`);
		} finally {
			pendingOps -= 1;
		}
	}
}

function removeAttachment(id: string) {
	const target = attachments.find((a) => a.id === id);
	if (target?.preview.startsWith("blob:")) URL.revokeObjectURL(target.preview);
	attachments = attachments.filter((a) => a.id !== id);
}

function clearAttachments() {
	for (const a of attachments)
		if (a.preview.startsWith("blob:")) URL.revokeObjectURL(a.preview);
	attachments = [];
	// 图都没了，预览就别开着：否则关掉时焦点还要归还给一张已经不存在的缩略图
	preview = null;
}

/**
 * 打开预览。`srcs` 进的是快照 —— 待发缩略图走的是 `attachments`，发送 / 清空时会被清掉，
 * 直接持有那份响应式数组，预览会当场空掉。
 */
function openPreview(srcs: string[], index: number) {
	if (!srcs.length) return;
	preview = {
		images: [...srcs],
		index: stepPreviewIndex(index, 0, srcs.length),
	};
}

function closePreview() {
	preview = null;
}

function onPaste(e: ClipboardEvent) {
	const files = Array.from(e.clipboardData?.files ?? []);
	if (!files.length) return;
	e.preventDefault();
	void addFiles(files);
}

function onDrop(e: DragEvent) {
	dragging = false;
	const files = Array.from(e.dataTransfer?.files ?? []);
	if (!files.length) return;
	e.preventDefault();
	void addFiles(files);
}

function onFilePick(e: Event) {
	const input = e.currentTarget as HTMLInputElement;
	if (input.files?.length) void addFiles(input.files);
	input.value = "";
}

// ── 会话索引 ─────────────────────────────────────────────────────────

/** 把当前会话写回索引（首条消息发出、点新对话、离开页面前都调它） */
function rememberCurrent(title?: string, id = currentId) {
	if (!id) return;
	const existing = conversations.find((c) => c.id === id);
	const next = upsertConversation(conversations, {
		id,
		title: title ?? existing?.title ?? "新对话",
		updatedAt: Date.now(),
	});
	writeIndex(next);
	if (title)
		sessionStore.patch(id, (rt) => {
			rt.titled = true;
		});
}

/**
 * 切到另一条会话。
 *
 * 与改造前的关键差别：**不再掐断上一条**。平台按 conversation_id 粘性路由，
 * 两条流本来就各跑各的，切走只是把界面挪个位置（design 决策 1）。
 */
function selectConversation(id: string) {
	// 列表最上面的「新对话」传空串过来
	if (!id) {
		newChat();
		return;
	}
	if (!canSelect({ status: statusOf(id), isCurrent: id === currentId })) return;
	if (id === currentId) return;
	// 切会话 = 换一个语境：正在念的那条立刻掐掉（cancelSpeech，不是只 pause 当前段），
	// 麦克风也一起收 —— 否则「说完自动发送」会把这一句送进刚切过去的那条会话
	stopReading();
	abortVoice();
	// 换了一条会话，手上那组图就不再是「当前语境」了，先把预览收掉
	closePreview();
	// 待发图片不按会话存（输入区只有一份），切走就按现有行为清掉，并说一声
	if (attachments.length) {
		pushNotice("info", "已清空未发送的图片。");
		clearAttachments();
	}
	sessionStore.clearUnread(id);
	localStorage.setItem(convKey, id);
	currentId = id;
	writeIndex(touchConversation(conversations, id));
	// 已经有内容（后台跑着 / 刚才看过）就不覆盖，只有空壳才去拉历史
	if (!sessionStore.get(id).msgs.length) void restore(id);
	void scrollToBottom(true);
	// 窄屏上抽屉收起来，把位置让给正文；桌面端侧栏常驻，不动它。
	// 悬浮面板没有常驻列（任何宽度都是抽屉），选完会话一律收起抽屉。
	if (embedded || !window.matchMedia("(min-width: 1280px)").matches) historyOpen = false;
}

function renameCurrent(id: string, title: string) {
	writeIndex(renameConversation(conversations, id, title));
}

/**
 * 清空这条会话的消息，但会话本身留着（和 removeCurrent 的区别：
 * delete 会把本地列表那条一起抹掉，clear 不会）。
 *
 * 返回是否成功：false 时调用方（桌面端顶栏）保持原样，只弹提示；
 * 会话列表那边不依赖返回值 —— 失败时服务端还留着消息，下次 restore 还能拉回来。
 */
async function clearCurrent(id: string): Promise<boolean> {
	// 正在擦除 / 正在等另一条请求：再点一次就是对同一份数据写两遍
	if (wiping || clearing) return false;
	// 正在流的那一轮还没 append 完，先清服务端再落库就成了「越清越多」，直接拒绝。
	// 判定按**该条**走：别的会话在跑不影响清空这一条。
	if (!canMutate({ status: statusOf(id), isCurrent: id === currentId })) {
		pushNotice("info", "这条正在回答，先点「停止」再清空。");
		return false;
	}
	const isCurrent = id === currentId;
	if (isCurrent) clearing = true;
	try {
		const resp = await fetch("/history", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"makers-conversation-id": id,
			},
			body: JSON.stringify({ conversation_id: id, action: "clear" }),
		});
		if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
	} catch (e) {
		pushNotice("warn", `清空失败（${(e as Error).message}），消息还在。`);
		return false;
	} finally {
		// 失败也要把顶栏那个转圈放掉，否则它一直转下去
		if (isCurrent) clearing = false;
	}

	// 标题是从首条用户消息推出来的，消息清掉了它就名不副实了 —— 一并回到「新对话」。
	// 手工改过的标题同样会丢，但清空本来就是「这段对话从头再来」的意思。
	// 不动 updatedAt：清空一条旧会话不该把它顶到列表最上面（那是「最近聊过」的排序）。
	// 消息都没了，正在念的那条也没了着落
	const swap = () => {
		writeIndex(renameConversation(conversations, id, "新对话"));
		stopReading();
		sessionStore.reset(id);
		sessionStore.patch(id, (rt) => {
			rt.titled = false;
		});
		if (isCurrent) clearAttachments();
	};
	if (isCurrent) {
		// 当前这条：整列淡出 → 换内容 → 空态淡入。**先发完请求**才动消息列，
		// 顺序反过来的话 Slow 3G 下输入框会淡着好几秒
		await wipeColumn(swap);
	} else {
		swap();
	}
	pushNotice("info", "已清空这条会话的消息。");
	return true;
}

/**
 * 给会话列表用的清空入口。
 *
 * `clearCurrent` 返回 `Promise<boolean>`（桌面端顶栏要看成功没），而列表那一行
 * 只需要一个「等它做完就撤掉转圈」的 promise —— 包一层把返回值吃掉，
 * 别为了省这个包装把 props 放宽成 `Promise<unknown>`。
 */
async function clearForList(id: string): Promise<void> {
	await clearCurrent(id);
}

/**
 * 删掉一条会话（服务端 + 本地索引）。
 *
 * 顺序（和 issue #62 的时序要求一一对应）：
 * 1. 先等 `/history` 返回 —— 期间只有会话列表那一行的行内转圈，消息列不动；
 * 2. 成功之后同时做两件事：`writeIndex` 让列表行开始退场，`wiping = true` 让消息列淡出；
 * 3. 等一个退场时长（与行的塌陷并行），再丢掉运行时、切到新会话；
 * 4. 等一帧再撤掉 `wiping`，空态才有淡入。
 *
 * 失败分支**不擦除**：提示要落在**切走之后**的会话上，否则挂在被删那条的
 * runtime 上，`newChat` 之后谁也看不见。
 */
async function removeCurrent(id: string) {
	if (wiping) return;
	// 判定按该条走：它自己在跑就不能删（服务端还在往里 append）
	if (!canMutate({ status: statusOf(id), isCurrent: id === currentId })) {
		pushNotice("info", "这条正在回答，先点「停止」再删除。");
		return;
	}
	// 先删服务端，成功了才移出本地索引 —— 反过来的话服务端消息会成孤儿
	try {
		const resp = await fetch("/history", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"makers-conversation-id": id,
			},
			body: JSON.stringify({ conversation_id: id, action: "delete" }),
		});
		if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
	} catch (e) {
		// 删不掉就别假装删了：从列表隐藏 + 明说，下次刷新服务端还在
		const wasCurrent = id === currentId;
		writeIndex(removeConversation(conversations, id));
		// 提示必须在切走之后发（见函数注释）：先 newChat 再 pushNotice。
		// 切走时同样不许把这条登记回去，它已经从列表里隐藏了
		if (wasCurrent) newChat({ rememberPrevious: false });
		pushNotice(
			"warn",
			`服务端删除失败（${(e as Error).message}），已从列表隐藏。`,
		);
		return;
	}

	const wasCurrent = id === currentId;
	// 列表行开始退场（与下面消息列的淡出并行）
	writeIndex(removeConversation(conversations, id));
	if (!wasCurrent) {
		stopReading();
		dropSession(id);
		return;
	}
	await wipeColumn(() => {
		stopReading();
		dropSession(id);
		// **不登记**上一条：它已经被删了，`rememberCurrent` 会把它连同「新对话」
		// 标题一起写回索引并顶到最上面 —— 就是「删了又冒回来」那个 bug
		newChat({ rememberPrevious: false });
	});
}

/**
 * 丢掉一条会话的运行时。有流在跑就先断本地读取、再补一枪 `/stop`，
 * 免得「会话删了，服务端还在往里写」。
 */
function dropSession(id: string) {
	if (sessionStore.drop(id)) void stopServerRun(id);
}

// ── 分享 / 导出 ───────────────────────────────────────────────────────
//
// 两者的取舍写在这里，免得下次有人问「为什么分享图不是问答卡」：
// `/api/og` 的 `type` 只认 playlist / bangumi / monitor / year（cloud-functions/api/og
// 的 CARD_TYPES + 那段校验），传别的直接 400。所以分享图走现有**文章卡**形态
// （方案 A，不动云函数）；专属问答卡要改 cloud-functions/，而那个文件里每个路由
// 都各自内嵌一份字体与 wasm，加卡型得连冷启动和体积一起实测，风险不值当。
//
// 会话本身没有可访问的地址：索引只在浏览器 localStorage（见 utils/chat-core.ts
// 顶部注释），所以「给个链接点开就是这段对话」做不到，只能导文件 + 一张图。

/**
 * 拿一条会话的消息 → 导出用的轮次。
 *
 * 内存里没有正文（这条还没点开过 / 被回收了）就先去 `/history` 拉一次：
 * 从抽屉里导一条几天前的会话是很正常的用法，不该要求用户先点开它。
 * 正在回答的那条**不拉**，按已经收到的内容导（拉也拉不到正在流的部分）。
 */
async function exportTurnsOf(
	id: string,
): Promise<ReturnType<typeof toExportTurns>> {
	const runtime = sessionStore.get(id);
	if (runtime.msgs.length || runtime.status === "streaming")
		return toExportTurns(runtime.msgs);
	try {
		const resp = await fetch("/history", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"makers-conversation-id": id,
			},
			body: JSON.stringify({ conversation_id: id, limit: 50 }),
		});
		if (!resp.ok) return [];
		const data = await resp.json();
		return toExportTurns(parseHistoryMessages(data?.messages, 50));
	} catch {
		return [];
	}
}

/** 索引里的原始标题（可能还是占位的「新对话」，也可能为空） */
function rawTitleOf(id: string): string {
	return (conversations.find((c) => c.id === id)?.title ?? "").trim();
}

function titleOf(id: string): string {
	return rawTitleOf(id) || UNTITLED_CONVERSATION;
}

/**
 * 导出成 `.md`。
 *
 * Blob + `<a download>`：不装 file-saver，也不走后端（会话本来就在浏览器里）。
 * objectURL 要 revoke，但**不能立刻**：Safari 还没来得及把 blob 读成文件就失效，
 * 存下来是个空文件，所以给它 10 秒。
 */
async function exportMarkdown(id: string) {
	const turns = await exportTurnsOf(id);
	if (!hasExportableContent(turns)) {
		pushNotice("info", "这条会话还没有可导出的内容。");
		return;
	}
	const now = new Date();
	const text = buildMarkdown(turns, {
		title: titleOf(id),
		exportedAt: now,
		origin: window.location.origin,
		sourcePath: "/chat/",
	});
	const fileName = buildExportFileName(titleOf(id), now);
	const blob = new Blob([text], { type: "text/markdown;charset=utf-8" });
	const url = URL.createObjectURL(blob);
	try {
		const link = document.createElement("a");
		link.href = url;
		link.download = fileName;
		link.rel = "noopener";
		document.body.appendChild(link);
		link.click();
		link.remove();
	} finally {
		// 立刻 revoke 会让 Safari 拿到一个空文件，给它一点时间把流读完
		setTimeout(() => URL.revokeObjectURL(url), 10_000);
	}
	pushNotice(
		"info",
		`已导出 ${fileName}（图片不导出；文件含个人信息，请自行保管）。`,
	);
}

/**
 * 生成分享图：直接开新标签页，不 fetch 再转 blob。
 *
 * 云函数回 `Cache-Control: public, max-age=86400`，让浏览器自己缓存那张图更省事；
 * 卡片上只有标题、工具标签、日期，不带会话 id，也不带精确到秒的时间。
 */
async function shareCard(id: string) {
	const turns = await exportTurnsOf(id);
	// 标题还是占位的「新对话」时用第一问兜底：一张写着「新对话」的卡没有信息量
	const raw = rawTitleOf(id);
	const useTitle =
		raw && raw !== "新对话"
			? raw
			: firstQuestionSentence(turns) || raw || UNTITLED_CONVERSATION;
	const url = buildShareCardUrl(ogImageBase, {
		title: useTitle,
		tags: collectToolTags(turns),
		date: dateStamp(new Date()),
	});
	const opened = window.open(url, "_blank", "noopener");
	if (!opened) pushNotice("warn", "浏览器拦下了新窗口，允许弹窗后再试一次。");
	else pushNotice("info", "分享图已在新标签页打开（卡片内容只有标题与标签）。");
}

function prettyArgs(args: string): string {
	if (!args?.trim()) return "";
	try {
		return JSON.stringify(JSON.parse(args));
	} catch {
		return args;
	}
}

/** 折叠状态下的一行参数提示（联网搜索的查询词之类），太长就截断 */
function shortArgs(args: string): string {
	const pretty = prettyArgs(args);
	return pretty.length > 48 ? `${pretty.slice(0, 48)}…` : pretty;
}

function nearBottom(): boolean {
	const el = listEl;
	if (!el) return true;
	return el.scrollHeight - el.scrollTop - el.clientHeight < 96;
}

/** 新发一轮、切换会话时强制回底；流式追加时只在用户仍停在底部才跟随 */
async function scrollToBottom(force = false) {
	await tick();
	// 擦除中不跟随：内容正在被换掉，这时候滚一下只会看见一段白
	if (wiping) return;
	if (!listEl) return;
	if (!force && !stickToBottom) return;
	listEl.scrollTo({ top: listEl.scrollHeight, behavior: "smooth" });
	setStick(true);
}

function onListScroll() {
	setStick(nearBottom());
}

// ── 代码块一键复制 ────────────────────────────────────────────────────

/**
 * 复制按钮是 fence 规则拼出来的字符串，`{@html}` 插进来的 DOM 挂不了 Svelte 事件，
 * 所以走**消息列表上的事件委托**（`closest(".md-code-copy")`）。
 *
 * 原始代码从同一个 `.md-code` 容器里的 `pre.textContent` 取 —— 不塞 `data-` 属性：
 * 转义麻烦、体积翻倍，而且高亮后 `pre` 里那堆 `<span>` 的文本拼起来正好就是原代码
 * （shiki 只切分不增删字符，`<span class="line">` 之间的换行也保留）。
 */
let copiedButton = $state<HTMLElement | null>(null);
let copiedTimer = 0;

/** 把按钮上两态留下的类清干净（复原到「可以再点一次」） */
function resetCopyButton(button: HTMLElement) {
	button.classList.remove("is-copied", "is-failed");
	button.title = "复制代码";
}

/**
 * 复制成功 / 失败的反馈：按钮换成对勾 1 秒，然后复原。
 *
 * 计时器是全局一份的：连点两个代码块时，前一个按钮得先复原 —— 否则它会一直挂着对勾，
 * 下次渲染出新按钮时看起来像「复制过了」。所以复原计时器里要认准当时那个按钮。
 */
function markCopied(button: HTMLElement, ok: boolean) {
	clearTimeout(copiedTimer);
	if (copiedButton && copiedButton !== button) resetCopyButton(copiedButton);
	copiedButton = null;
	if (!ok) {
		button.classList.remove("is-copied");
		button.classList.add("is-failed");
		button.title = "复制失败，请手动选中复制";
		copiedTimer = window.setTimeout(() => resetCopyButton(button), 1600);
		return;
	}
	button.classList.remove("is-failed");
	button.classList.add("is-copied");
	button.title = "已复制";
	copiedButton = button;
	copiedTimer = window.setTimeout(() => {
		resetCopyButton(button);
		copiedButton = null;
	}, 1000);
}

/** http 域名 / 老浏览器上 clipboard API 不可用或被拒，退回 execCommand 再试一次 */
function legacyCopy(text: string): boolean {
	try {
		const area = document.createElement("textarea");
		area.value = text;
		area.setAttribute("readonly", "");
		area.style.position = "fixed";
		area.style.top = "-1000px";
		area.style.opacity = "0";
		document.body.appendChild(area);
		area.select();
		const copied = document.execCommand("copy");
		area.remove();
		return copied;
	} catch {
		return false;
	}
}

async function copyCodeText(text: string): Promise<boolean> {
	try {
		if (navigator.clipboard?.writeText) {
			await navigator.clipboard.writeText(text);
			return true;
		}
	} catch {
		// 被拒（无用户手势 / 权限）时继续走 execCommand 兜底
	}
	return legacyCopy(text);
}

async function onListClick(e: MouseEvent) {
	const button = (e.target as HTMLElement | null)?.closest<HTMLElement>(
		".md-code-copy",
	);
	if (!button) return;
	const code =
		button.closest(".md-code")?.querySelector("pre")?.textContent ?? "";
	markCopied(button, await copyCodeText(code));
}

/**
 * 委托挂到列表容器上。用 `$effect` 而不是模板里的 `onclick` 属性：滚动容器带 click 属性
 * 会被 Svelte 判成「非交互元素却有交互」，得再补一堆 ARIA 才干净；而这本来就是委托，
 * 真正可点的元素是气泡里那些 `<button>`。
 */
$effect(() => {
	const el = listEl;
	if (!el) return;
	el.addEventListener("click", onListClick);
	return () => el.removeEventListener("click", onListClick);
});

/**
 * 跑一轮问答。**按会话**：`sessionId` 决定这一轮的流写进谁的消息里。
 *
 * 三条不变式：
 * 1. 同一会话同时只有一个流（入口处兜底，`status === "streaming"` 就转排队），
 *    服务端「messages 末尾只有一个 user」的裁切依赖它；
 * 2. 这一轮的 assistant 消息用**对象引用** `turn` 一路带着走，
 *    不靠「msgs 最后一条」去猜——并发时那就是串台现场；
 * 3. 失败 / 中止只影响本条会话，别的会话照跑。
 */
async function post(
	sessionId: string,
	question: string,
	images: string[] = [],
) {
	if (!sessionId) return;
	const runtime = sessionStore.ensure(sessionId);
	// 「同一会话同时只有一个流」的兜底。判 abortCtl 而不是 status：上一轮在 finally 里
	// 先把 abortCtl 清掉、再把 status 按 nextStatus 置成 streaming（还有排队），
	// flushQueue 紧接着调进来续跑，这时候 status 已经是 streaming 了。
	if (runtime.abortCtl) {
		// 正常路径上 submit 已经转排队，走到这里说明有别的入口绕过来
		enqueue(sessionId, question, images);
		return;
	}

	// 标题在真正开跑时写：排队里的消息也会走到这里，索引不会漏
	if (!runtime.msgs.length)
		rememberCurrent(deriveTitle(question || "（图片）"), sessionId);
	else rememberCurrent(undefined, sessionId);

	// 先把这一轮的两条消息推进去，再把 assistant 拿回来当引用（拿到的是代理，
	// 直接改裸对象不会触发界面更新）
	runtime.msgs.push({
		role: "user",
		content: question,
		...(images.length ? { images } : {}),
	});
	runtime.msgs.push({ role: "assistant", parts: [] });
	const turn = runtime.msgs[runtime.msgs.length - 1] as AssistantMsg;

	runtime.mirror = pushMirror(runtime.mirror, {
		role: "user",
		content: question,
		...(images.length ? { images } : {}),
	});

	const controller = new AbortController();
	sessionStore.patch(sessionId, (rt) => {
		rt.status = "streaming";
		rt.error = "";
		rt.stickToBottom = true;
		rt.abortCtl = controller;
	});

	let sawDone = false;
	let failed = false;
	let aborted = false;
	const isCurrent = () => sessionId === currentId;

	try {
		// 悬浮面板在文章页时把正文一起递上去：read_article 工具只有这一条路能拿到正文。
		// 每次都重新抽（用户可能刚滚到别的文章 / Swup 刚换页），不在渲染期读 DOM。
		const article = embedded ? readArticleContext() : null;
		const resp = await fetch("/assistant", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"makers-conversation-id": sessionId,
			},
			body: JSON.stringify({
				// 只发最后一轮的图：服务端就只读 latestImages，历史轮次带 data URL
				// 纯粹是拿请求体撞平台 6MB 上限（见 utils/chat-images.ts 的 mirrorForRequest）
				messages: mirrorForRequest(runtime.mirror),
				query: question || "（图片）",
				persona: personaSettings.persona,
				customPrompt: personaSettings.customPrompt,
				// 电台串词要用当地时间的兜底：位置查不到时按访客自己的时区算几点
				timezone:
					typeof Intl !== "undefined"
						? Intl.DateTimeFormat().resolvedOptions().timeZone
						: undefined,
				// /chat/ 页面不带这一组字段（article 为 null，整个展开就是空的）
				...(article
					? {
							slug: article.slug,
							title: article.title || pageArticle?.title || "",
							article: article.text,
							sections: article.sections,
						}
					: {}),
			}),
			signal: controller.signal,
		});
		if (!resp.ok || !resp.body) throw new Error(`HTTP ${resp.status}`);

		const reader = resp.body.getReader();
		const decoder = new TextDecoder();
		let buffer = "";

		while (!sawDone) {
			const { done, value } = await reader.read();
			if (done) break; // 提前断开：sawDone 仍是 false
			buffer += decoder.decode(value, { stream: true });

			let idx: number;
			while ((idx = buffer.indexOf("\n")) !== -1) {
				const line = buffer.slice(0, idx).trim();
				buffer = buffer.slice(idx + 1);
				if (!line.startsWith("data:")) continue;
				const payload = line.slice(5).trim();
				if (payload === "[DONE]") {
					sawDone = true;
					break;
				}
				if (!payload) continue;
				const ev = JSON.parse(payload);
				if (ev.type === "ai_response") {
					sessionStore.appendTextTo(turn, String(ev.content ?? ""));
					follow(sessionId);
				} else if (ev.type === "tool_call") {
					turn.parts.push({
						kind: "tool",
						id: String(ev.id ?? turn.parts.length),
						name: String(ev.name ?? "tool"),
						args: String(ev.arguments ?? ""),
						status: "running",
					});
					follow(sessionId);
				} else if (ev.type === "tool_result") {
					const part = [...turn.parts]
						.reverse()
						.find(
							(p): p is ToolPart =>
								p.kind === "tool" &&
								p.status === "running" &&
								p.id === String(ev.id ?? ""),
						);
					const target =
						part ??
						turn.parts.filter((p): p is ToolPart => p.kind === "tool").pop();
					if (target) {
						target.status = ev.ok === false ? "error" : "done";
						target.summary = String(ev.summary ?? "");
						target.content = String(ev.content ?? "");
					}
					follow(sessionId);
				} else if (ev.type === "notice") {
					// 流里带来的提示属于**这条**会话；不是当前这条就先攒着，
					// 但后台会话也不该悄悄攒一堆——只在当前会话时展示
					if (isCurrent())
						pushNotice(
							ev.level === "warn" ? "warn" : "info",
							String(ev.message ?? ""),
						);
				} else if (ev.type === "error_message") {
					throw new Error(ev.content ?? "未知错误");
				} else if (ev.type === "usage") {
					// 整轮 tool loop 收尾时的累计用量（agents/_agent-loop.ts:453）。
					// 不是「最后那句回答的用量」：每轮模型调用都把当时的 prompt 再计一遍，
					// 带工具调用的问答数字偏大是正常的。全 0 的被 recordUsage 丢掉，
					// 上游没开 include_usage 时不会凭空冒出「0 tokens」。
					const turnUsage = sessionStore.recordUsage(sessionId, ev);
					// 单轮那一行是可选的：/history 不返回 usage，刷新就没了，
					// 所以只在配置要它时才写进消息里
					if (turnUsage && usageScope === "message") turn.usage = turnUsage;
				}
				// ping 之类的控制事件照旧静默
			}
		}

		if (!sawDone && !controller.signal.aborted)
			throw new Error("连接中断，请重试");

		const text = sessionStore.turnText(turn.parts).trim();
		// 这一轮的工具轨迹随 assistant 回灌，下一轮模型才记得读过/搜过什么。
		// 提取与体积控制（≤8 条、content ≤1400、整轮 ≤6000）在 chat-core 的纯函数里
		const toolTrace = toolTraceFromParts(turn.parts);
		if (text)
			sessionStore.patch(sessionId, (rt) => {
				rt.mirror = pushMirror(rt.mirror, {
					role: "assistant",
					content: text,
					...(toolTrace ? { toolTrace } : {}),
				});
			});
		else
			// 只出卡片不说话的那轮不进 mirror（对齐约定，见 chat-core 的截断计划）
			turn.parts.push({
				kind: "text",
				content: "（这次没有回答，换个说法再问问？）",
			});
	} catch (e) {
		const err = e as Error;
		if (err.name === "AbortError" || controller.signal.aborted) {
			aborted = true;
			// 中止那轮不挂追问：用户是主动不要这段回答了，再推「接着问」不合时宜
			turn.aborted = true;
			const text = sessionStore.turnText(turn.parts).trim();
			// 中止那轮如果已经跑过工具，同样把轨迹带上（模型下一轮还能接着用）
			const toolTrace = toolTraceFromParts(turn.parts);
			if (text)
				sessionStore.patch(sessionId, (rt) => {
					rt.mirror = pushMirror(rt.mirror, {
						role: "assistant",
						content: text,
						...(toolTrace ? { toolTrace } : {}),
					});
				});
		} else {
			failed = true;
			sessionStore.patch(sessionId, (rt) => {
				rt.error = rt.queue.length
					? `${err.message}（排队中的消息已取消）`
					: err.message;
				rt.msgs = rt.msgs.map((m) =>
					m.role === "user" ? { ...m, failed: true } : m,
				);
				rt.mirror = [];
				// 这一轮已经失败，队列里的消息继续发只会连着失败：清掉，
				// 让用户看着错误决定。服务端报的错（500 / 超时）往往只影响那一轮。
				rt.queue = [];
			});
			// 失败那轮的图片还挂在本地，放回输入区让用户自己决定重发还是删掉。
			// 输入区只有一份，所以只在这条是当前会话时才放回。
			if (isCurrent()) {
				const lastUser = [...runtime.msgs]
					.reverse()
					.find((m) => m.role === "user");
				if (lastUser?.role === "user" && lastUser.images?.length) {
					attachments = lastUser.images.map((dataUrl) => ({
						id: crypto.randomUUID(),
						preview: dataUrl,
						dataUrl,
						status: "done" as const,
					}));
				}
			}
		}
	} finally {
		// 会话可能在中途被删掉（drop → abort），这时别再 patch：会重建一条僵尸运行时
		if (!sessionStore.has(sessionId)) return;
		const queued = runtime.queue.length;
		sessionStore.patch(sessionId, (rt) => {
			rt.abortCtl = null;
			rt.status = nextStatus({ aborted, failed, queued });
		});
		if (isCurrent()) autoGrow();
		follow(sessionId, true);
		// 后台会话答完 / 失败：列表打个点，并在**当前**会话里说一声。
		// 用户主动停的那条不算「答完」，不报。
		if (!isCurrent() && !aborted)
			notifyBackground(sessionId, failed ? "error" : "done");
		// 生成期间排队的消息，等这一轮收尾后按顺序接着发
		void flushQueue(sessionId, true);
	}
}

/** 后台会话收尾时的提示：别静默，也别吵 */
function notifyBackground(sessionId: string, kind: "done" | "error") {
	sessionStore.markUnread(sessionId);
	if (!currentId) return;
	const title =
		conversations.find((c) => c.id === sessionId)?.title ?? "另一条会话";
	const detail = sessionStore.get(sessionId).error;
	pushNotice(
		kind === "error" ? "warn" : "info",
		kind === "error"
			? `《${title}》回答失败${detail ? `：${detail}` : ""}`
			: `《${title}》已答完，点这里查看`,
		sessionId,
	);
}

/** 流式追加时跟随滚动——只在这条是当前会话、且用户还停在底部时才动 */
function follow(sessionId: string, force = false) {
	if (sessionId !== currentId) return;
	void scrollToBottom(force);
}

// ── 重答 / 编辑重发 ─────────────────────────────────────────────────
//
// 这两个动作都是「丢掉最后一轮，用同一轮 user 再跑一次」，区别只在正文换不换。
// 要改的有三处，漏一处就是验收里那条「刷新出两条」：
//   1. 本地 `msgs`（气泡）
//   2. 本地 `mirror`（回灌给 /assistant 的历史；服务端只用这个拼 prompt）
//   3. 服务端 store（`/history` 回放读的是它，截不干净刷新就是重复回答）
// 1、2 的截断位置由纯函数算（见 chat-core 的 planRegenerate / planEdit），
// 三处都在下面这一个函数里落，别再各自散开写。

/**
 * 正在跑「截断 + 重发」的那条会话。
 *
 * 截断要等一次 `/history` 往返，这段窗口里 `status` 还是 idle，按钮也还是可点的；
 * 连点两下就会并发截断同一条会话。这里只是个防重入的闸门，不驱动界面，
 * 所以不进 `$state`。
 */
const truncating = new Set<string>();

/**
 * 请求服务端删掉最后一轮。
 *
 * 走方案 A（新增 `action:'truncate'`），不用「clear 再重放整段 mirror」：
 * 会话长了重放要发几十轮正文，中途失败就整段历史都没了。
 *
 * `expect` 是「我以为服务端最后一条 user 是什么」。服务端对不上就一条都不删 ——
 * 上一轮在落库前就失败（网关 502）时服务端根本没那条 user，按结构删会误伤上一轮。
 *
 * 失败**不阻断**前端重跑：本地已经截干净，重答本身是成立的；
 * 但要让用户知道「刷新可能会看到旧回答」，而不是默默吞掉。
 */
async function truncateRemote(
	sessionId: string,
	expect: string,
): Promise<boolean> {
	try {
		const resp = await fetch("/history", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"makers-conversation-id": sessionId,
			},
			body: JSON.stringify({
				conversation_id: sessionId,
				action: "truncate",
				expect,
			}),
		});
		if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
		return true;
	} catch (e) {
		sessionStore.pushNotice(
			sessionId,
			"warn",
			`服务端历史没截干净（${(e as Error).message}），刷新后可能看到重复回答。`,
		);
		return false;
	}
}

/**
 * 截断本地两份状态。`plan` 里的两个位置已经在 chat-core 算好，这里只负责落。
 *
 * 两份状态各按自己的下标切 —— 它们的下标不同源（只出卡片的那轮 assistant
 * 有气泡、不进 mirror），所以对齐物是「第几个 user 轮」而不是消息下标。
 */
function applyTruncate(
	sessionId: string,
	plan: {
		msgCut: number;
		mirrorCut: number;
		question: string;
		images: string[];
	},
): void {
	sessionStore.patch(sessionId, (rt) => {
		rt.msgs = truncateBefore(rt.msgs, plan.msgCut);
		rt.mirror = truncateBefore(rt.mirror, plan.mirrorCut);
		// 截断后界面会突然变短，回到底部比停在半空自然
		rt.stickToBottom = true;
	});
}

/**
 * 重答：丢掉最后一条回答，用同一个问题重跑。
 *
 * 只对**最后一轮**开放（`MessageActions` 里判过），所以这里不再校验下标。
 */
async function regenerate(sessionId: string): Promise<void> {
	if (!sessionId) return;
	// 判定的真相在 store：按**这条**会话算，别的会话在跑不拦（不用全局 busy）
	if (
		!canMutate({
			status: statusOf(sessionId),
			isCurrent: sessionId === currentId,
		})
	)
		return;
	if (truncating.has(sessionId)) return;
	const runtime = sessionStore.get(sessionId);
	const plan = planRegenerate(runtime.msgs, runtime.mirror);
	if (!plan) {
		sessionStore.pushNotice(sessionId, "info", "这一轮没有可以重答的问题。");
		return;
	}
	// 编辑态先收掉：重答和编辑是互斥的两个入口
	if (editing?.sessionId === sessionId) editing = null;
	truncating.add(sessionId);
	try {
		applyTruncate(sessionId, plan);
		// 先删服务端再重跑：反过来的话，跑的过程中 /history 里还是「旧回答 + 新回答」。
		// expect 传被丢掉那轮的正文：服务端拿它核对「要删的是不是同一轮」
		await truncateRemote(sessionId, plan.question);
	} finally {
		truncating.delete(sessionId);
	}
	await post(sessionId, plan.question, plan.images);
}

/**
 * `MessageActions` 的回调入口：签名是 `(sessionId, messageIndex)`，
 * 判定已经在组件里做过，这里直接转给实现。
 */
function onRegenerate(sessionId: string, _messageIndex: number): void {
	void regenerate(sessionId);
}

/** 进入编辑态：把正文填进草稿，真正的输入框在 user 气泡里 */
function beginEdit(sessionId: string, messageIndex: number): void {
	const plan = planEdit(
		sessionStore.get(sessionId).msgs,
		sessionStore.get(sessionId).mirror,
		messageIndex,
	);
	if (!plan) return;
	editing = { sessionId, index: messageIndex };
	editDraft = plan.question;
	// 输入框是刚渲染出来的，等一拍再聚焦
	void tick().then(() => {
		const el = document.getElementById(
			"chat-edit-input",
		) as HTMLTextAreaElement | null;
		el?.focus();
		// 光标放到末尾：大部分时候用户是要接着改，而不是全选重写
		const end = el?.value.length ?? 0;
		el?.setSelectionRange(end, end);
		void scrollToBottom(true);
	});
}

/** 供 user 气泡里的编辑框用（组件的回调契约统一成 (sessionId, messageIndex)） */
function onEdit(sessionId: string, messageIndex: number): void {
	beginEdit(sessionId, messageIndex);
}

function cancelEdit(): void {
	editing = null;
	editDraft = "";
}

/**
 * 编辑重发：用改过的正文重跑这一轮及其之后。
 *
 * `planEdit` 会给新的截断位置；它用**编辑前**的 msgs 算，所以必须在截断之前取。
 */
async function submitEdit(): Promise<void> {
	const target = editing;
	if (!target) return;
	const sessionId = target.sessionId;
	if (
		!canMutate({
			status: statusOf(sessionId),
			isCurrent: sessionId === currentId,
		})
	)
		return;
	const text = editDraft.trim();
	const runtime = sessionStore.get(sessionId);
	const before = planEdit(runtime.msgs, runtime.mirror, target.index);
	if (!before) {
		cancelEdit();
		return;
	}
	// 一个字都没改就直接退出，不白跑一次模型
	if (text === before.question.trim()) {
		cancelEdit();
		return;
	}
	// 图片沿用被编辑那条（编辑框只改文字）；纯图那条被改成空正文时留着原图
	const images = before.images;
	if (!text && !images.length) {
		sessionStore.pushNotice(sessionId, "info", "内容不能为空。");
		return;
	}
	const plan = {
		msgCut: before.msgCut,
		mirrorCut: before.mirrorCut,
		question: text,
		images,
	};
	if (truncating.has(sessionId)) return;
	truncating.add(sessionId);
	try {
		applyTruncate(sessionId, plan);
		cancelEdit();
		// 核对用的是**改之前**的正文：服务端存的是老那条，本地已经换新的了
		await truncateRemote(sessionId, before.question);
	} finally {
		truncating.delete(sessionId);
	}
	await post(sessionId, text, images);
}

/** 把队首发出去。post 的 finally 会再调回来，形成「一轮接一轮」的链 */
async function flushQueue(sessionId: string, resume = false) {
	const rt = sessionStore.get(sessionId);
	if (!rt.queue.length) return;
	// resume 是「上一轮刚收尾、状态已被 nextStatus 置成 streaming」的续跑通道；
	// 其它入口只在 idle 时才敢发，避免同一会话里跑出两条流
	if (!resume && rt.status !== "idle") return;
	const next = rt.queue[0];
	sessionStore.patch(sessionId, (r) => {
		r.queue = r.queue.slice(1);
	});
	await post(sessionId, next.content, next.images);
}

/** 排进这条会话的队列：同会话内串行，跨会话互不影响 */
function enqueue(sessionId: string, q: string, images: string[]) {
	if (!sessionId) return;
	sessionStore.patch(sessionId, (rt) => {
		rt.queue.push({ id: crypto.randomUUID(), content: q, images });
	});
}

function dequeue(sessionId: string, id: string) {
	sessionStore.patch(sessionId, (rt) => {
		const i = rt.queue.findIndex((m) => m.id === id);
		if (i >= 0) rt.queue.splice(i, 1);
	});
}

function submit() {
	if (!currentId || restoring) return;
	// 上传没完成的图先别发（排队时同理，不然排进去的是一张空图）
	if (processing) return;
	// 识别中用户点了发送：**先**收麦克风把已定稿 / 中间那半句落进输入框，再取内容。
	// 顺序反过来的话，刚说完的那半句会被漏在本地、跟着这条消息一起留在输入框里，
	// 用户看到的就是「发了半句、剩下半句还赖在框里」。
	stopVoiceForSubmit();
	const q = input.trim();
	const images = attachments
		.filter((a) => a.status === "done" && a.dataUrl)
		.map((a) => a.dataUrl);
	if (!q && !images.length) return;

	const takeInput = () => {
		input = "";
		clearAttachments();
		autoGrow();
	};

	// 这条会话正在生成：不打断当前回答，收进它的队列等这一轮说完
	if (current.status === "streaming") {
		enqueue(currentId, q, images);
		takeInput();
		return;
	}
	// 队列里有残留（不该有，兜底）：排进去然后接着冲，别抢到队首前面
	if (queue.length) {
		enqueue(currentId, q, images);
		takeInput();
		void flushQueue(currentId, true);
		return;
	}
	// 要开新的一条并发了 —— 满了就明说，不静默丢弃（输入框内容原样留着）
	if (!canStartNew(sessionStore.streamingCount())) {
		pushNotice(
			"warn",
			`同时最多 ${MAX_PARALLEL_RUNS} 条在回答，先停一条再问。`,
		);
		return;
	}

	takeInput();
	void post(currentId, q, images);
}

/** 「停止」只停当前这条会话；别的会话在后台继续跑 */
async function stop() {
	const controller = current.abortCtl;
	if (!controller) return;
	// 「停止」是彻底停：这条会话排队里的消息也一并作废，否则刚停就又自己跑起来了
	const queued = current.queue.length;
	sessionStore.patch(currentId, (rt) => {
		rt.queue = [];
	});
	if (queued) pushNotice("info", "已停止生成，排队中的消息也一并取消了。");
	// 先断本地读取再通知服务端：上游被 abort 后会直接关流，
	// 等到那时才断的话，「没收到 [DONE] 的结束」会被当成连接中断而报错。
	controller.abort();
	await stopServerRun(currentId);
}

/**
 * 通知服务端停掉某个会话的 runner。
 *
 * **不带 `makers-conversation-id`**：平台会按它做 sticky 路由，把 `/stop` 钉回
 * 卡住的那个实例上，`abortActiveRun` 反而够不到真正的 runner
 * （见 edgeone-makers-tools 的 platform/conversation-id.md）。目标 id 只走 body，
 * `agents/stop/index.ts` 本来就只读 `body.conversation_id`。
 */
async function stopServerRun(sessionId: string) {
	if (!sessionId) return;
	await fetch("/stop", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ conversation_id: sessionId }),
	}).catch(() => {});
}

/**
 * 开一条新会话。
 *
 * `rememberPrevious` 只在**删除**路径上传 false：那条已经被 `removeConversation`
 * 摘掉了，再 `rememberCurrent()` 会用 `upsertConversation` 把它连同「新对话」
 * 标题写回索引、还把 `updatedAt` 顶到最上面 —— 就是「删了又冒回来」。
 *
 * 不要改成在 `rememberCurrent` 里查列表判断：新建会话的第一次 `post()` 也要走
 * `rememberCurrent()` 写标题，那时列表里本来就没有它，会被一起误伤。
 */
function newChat(opts: { rememberPrevious?: boolean } = {}) {
	// 当前会话在跑也不停：它在后台继续，只是界面挪到一条新的
	const previous = currentId;
	// 离开这条会话去聊新话题：朗读跟着停，别让上一条的声音跟到新对话里
	stopReading();
	abortVoice();
	// 先把当前会话写回索引，再换 id —— 否则旧消息就成了没人认领的孤儿
	if (previous && opts.rememberPrevious !== false) rememberCurrent();
	clearAttachments();
	const fresh = rotateConversationId();
	sessionStore.ensure(fresh);
	currentId = fresh;
	if (previous && sessionStore.get(previous).status === "streaming")
		pushNotice("info", "上一轮在后台继续，答完会提示你。", previous);
	void tick().then(() => inputEl?.focus());
}

/**
 * 从 `/history` 拉一条会话的正文。**按 id**：并发切会话时，各拉各的。
 *
 * 用「目标 id 的 msgs 还是空的」判断要不要覆盖，而不是一个全局 `restoring`：
 * 拉的过程中用户可能已经在那条会话里开口了，那时候不能把历史拍上去。
 */
async function restore(sessionId = currentId) {
	if (!sessionId) return;
	const runtime = sessionStore.ensure(sessionId);
	if (runtime.status === "streaming") return; // 正在跑的不拉，流就是最新
	const startedEmpty = !runtime.msgs.length;
	sessionStore.patch(sessionId, (rt) => {
		rt.status = "restoring";
	});
	try {
		const resp = await fetch("/history", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"makers-conversation-id": sessionId,
			},
			body: JSON.stringify({ conversation_id: sessionId, limit: 50 }),
		});
		if (!resp.ok) return;
		const data = await resp.json();
		const turns = parseHistoryMessages(data?.messages, 50);
		const restored: Msg[] = turns.map((t) =>
			t.role === "user"
				? {
						role: "user" as const,
						content: t.content,
						...(t.images.length ? { images: t.images } : {}),
					}
				: {
						role: "assistant" as const,
						// 回放出来的轮次不挂追问 chip（见 AssistantMsg.restored）
						restored: true,
						// 有片段就照着还原（卡片才能回来）；老数据没有片段，整段正文当一条 text
						parts: t.parts.length
							? t.parts.map((part) =>
									part.kind === "text"
										? { kind: "text" as const, content: part.content }
										: {
												kind: "tool" as const,
												id: part.id,
												name: part.name,
												args: part.args,
												status: part.status,
												summary: part.summary,
												content: part.content,
											},
								)
							: [{ kind: "text" as const, content: t.content }],
					},
		);
		if (!restored.length) return;
		// 期间用户已经开口（或这条已经被回收重建过）就不覆盖
		if (!startedEmpty || runtime.msgs.length || runtime.status === "streaming")
			return;
		sessionStore.patch(sessionId, (rt) => {
			rt.msgs = restored;
			rt.mirror = restored.map((m) => {
				if (m.role === "user")
					return {
						role: "user" as const,
						content: m.content,
						...(m.images?.length ? { images: m.images } : {}),
					};
				// 回放出来的 assistant 轮若带工具片段，同样提取轨迹回灌（老数据无片段则原样）
				const toolTrace = toolTraceFromParts(m.parts);
				return {
					role: "assistant" as const,
					content: sessionStore.turnText(m.parts),
					...(toolTrace ? { toolTrace } : {}),
				};
			});
		});
		// 旧数据迁移过来的占位标题，回放成功后用首条用户消息回填
		const entry = conversations.find((c) => c.id === sessionId);
		const firstUser = turns.find((t) => t.role === "user");
		if (entry && entry.title === "之前的对话" && firstUser) {
			writeIndex(
				renameConversation(
					conversations,
					sessionId,
					deriveTitle(firstUser.content, "之前的对话"),
				),
			);
		} else if (entry) {
			writeIndex(touchConversation(conversations, sessionId));
		}
		if (sessionId === currentId) void scrollToBottom(true);
	} catch {
		// /history 不可用时静默，不影响新对话
	} finally {
		// restoring 只在「还停在 restoring」时才回落，别把期间开跑的流打回 idle
		if (runtime.status === "restoring")
			sessionStore.setStatus(sessionId, "idle");
	}
}

/**
/**
 * 编辑态只在「那条消息还在、还在看这条会话」时成立。
 *
 * 切走、清空、或者被一次重答/截断顶掉之后，`editing` 里存的下标就指向别的东西了 ——
 * 留着会让下一条 user 消息凭空变成输入框。
 */
$effect(() => {
	const target = editing;
	if (!target) return;
	if (target.sessionId !== currentId) {
		editing = null;
		editDraft = "";
		return;
	}
	const msg = msgs[target.index];
	if (!msg || msg.role !== "user") {
		editing = null;
		editDraft = "";
	}
});

/**
 * 输入框跟着内容长高，最多到 MAX_INPUT_H。
 *
 * 上限和 .chat-input 里的 `max-height: 160px` 是同一个数，改一个就得改另一个。
 * 两者都写 px 是有原因的：`<html>` 在移动端是 text-[12px]，rem 会缩水到 120px，
 * 和内联 height 对不上就会出现滚动错位。触屏字号 16px、行高 1.625 = 一行 26px，
 * 160px 大约 6 行；超出之后由 textarea 自己滚（默认 overflow-y: auto）。
 */
function autoGrow() {
	if (!inputEl) return;
	inputEl.style.height = "auto";
	inputEl.style.height = `${Math.min(inputEl.scrollHeight, MAX_INPUT_H)}px`;
}

// ── 语音输入（Web Speech API） ────────────────────────────────────────────
//
// 只做浏览器原生识别：不新增服务端 ASR、不引依赖。状态机与文本合并的纯逻辑在
// `utils/speech-input-core.ts`，这里只做三件事：拿识别实例、把结果写进 textarea、
// 收尾（自动发送 / 提示 / 光标归位）。
//
// 几个绕不开的坑，写在这儿免得下次重踩：
// - **iOS Safari 不认 `continuous`**：一段说完就 `onend`，用户并没有要停。
//   所以 `onend` 要按状态判断是「续听」还是「收摊」，见 voiceTransition。
// - **`onresult` 回的是整段累积列表**，不是增量。按条数记账（readRecognitionResults）
//   才不会把同一句拼上好几遍 —— 那就是「停止后又多出一截」的来源。
// - **中间结果不能覆盖已输入的文字**：草稿分两层，`voiceBase` 是已定稿，中间结果
//   只是临时叠在上面显示。

/** 浏览器把构造器挂在 window 上；两个名字都得认（Safari / 老 Chrome 是 webkit 前缀） */
function recognitionCtor(): SpeechRecognitionCtor | null {
	const w = window as unknown as {
		SpeechRecognition?: SpeechRecognitionCtor;
		webkitSpeechRecognition?: SpeechRecognitionCtor;
	};
	return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/** 特性检测 + 安全上下文都满足才渲染麦克风，否则连按钮都不出现（点了没反应最烦人） */
const voiceSupported = canUseSpeechInput({
	supported: !!recognitionCtor(),
	secureContext: typeof window !== "undefined" && window.isSecureContext,
});

function readVoiceAutoSend(): boolean {
	try {
		return readAutoSend(localStorage.getItem(VOICE_AUTOSEND_KEY));
	} catch {
		// 隐私模式下 localStorage 直接抛：当关就行，不影响识别
		return false;
	}
}

let voiceState = $state<VoiceState>("idle");
let voiceAutoSend = $state(readVoiceAutoSend());

/** 识别实例；不放进 $state —— 它没有要渲染的部分 */
let recognition: SpeechRecognitionLike | null = null;
/** 本次识别已经结算过的定稿条数（`results` 是累积列表，见文件头注释） */
let voiceConsumed = 0;
/** 已定稿的草稿：中间结果只是叠在它上面显示，不写回这里 */
let voiceBase = "";
/** 当前显示中的中间结果（还没定稿的那截） */
let voiceInterimShown = "";
/** 「点了停但浏览器一直不给 onend」的兜底定时器 */
let voiceWatchdog: ReturnType<typeof setTimeout> | undefined;

/** 点了停之后等这么久还没 onend 就自己收摊，别让按钮一直红着 */
const VOICE_STOP_TIMEOUT_MS = 1500;

/** 已定稿草稿 + 中间结果 = 输入框里该显示的内容 */
function voiceRender(): string {
	return mergeTranscript(voiceBase, voiceInterimShown);
}

/**
 * 写回输入框并把光标放回末尾（不然接着打字会插到中间去）。
 *
 * 光标和 autoGrow 都得等 `bind:value` 把新值刷进 DOM 之后再做：Svelte 的状态更新
 * 是异步落盘的，同步改 selectionStart 量到的是上一版文本，光标会跳一下。
 */
function writeVoiceInput() {
	input = voiceRender();
	const el = inputEl;
	if (!el) return;
	void tick().then(() => {
		const [start, end] = selectionAtEnd(el.value.length);
		el.selectionStart = start;
		el.selectionEnd = end;
		autoGrow();
	});
}

/**
 * 结算前先对一次账：这期间用户有没有自己动过输入框？
 *
 * 动过就以他改的为准 —— 识别文本只追加，绝不能把人家手写的字冲掉。
 * 返回 true 表示「用户改过，中间结果已经撤下来了」。
 */
function syncVoiceBase(): boolean {
	const rendered = voiceRender();
	if (input === rendered) return false;
	voiceBase = rebaseDraft(input, voiceInterimShown.trim());
	voiceInterimShown = "";
	return true;
}

function clearVoiceWatchdog() {
	if (voiceWatchdog !== undefined) {
		clearTimeout(voiceWatchdog);
		voiceWatchdog = undefined;
	}
}

/**
 * 收尾：把还在显示中的中间结果落成正文，按需自动发送，然后彻底撒手。
 *
 * `autosend` 只对「正常说完」为 true：报错和被打断的时候不该替用户把半句话发出去。
 * 也不该在「用户自己点了发送」时再发一次 —— 那条路径传 false，由调用方接手。
 */
/**
 * 把还在显示中的中间结果落成正文。
 *
 * 中间结果只是「这一句会变成什么样子」的预览，收口时不落到草稿里，用户眼睁睁
 * 看到的那一整句就会凭空消失。先对账再追加：用户手动改过时以他改的为准，
 * 但语音说的那半句照样补在末尾，一个字都不丢。
 */
function commitInterim() {
	// 用户在识别期间动过输入框：以他写的为准，中间那截就地丢掉 ——
	// 它很快会以「定稿」的形式再从 onresult 回来，那时按追加处理才不会重复一遍。
	// 硬拼的话「帮我 + 看看代码」被手动补成「帮我看看代码X」时，
	// 后半句会被拼两遍。
	if (syncVoiceBase()) return;
	const interim = voiceInterimShown;
	voiceInterimShown = "";
	if (!interim) return;
	voiceBase = mergeTranscript(voiceBase, interim);
	writeVoiceInput();
}

function settleVoice(autosend: boolean) {
	commitInterim();
	killRecognition();
	clearVoiceWatchdog();
	// 自动发送只在「说完」这条路上触发，且必须有内容 —— 空着发一次等于白丢一条气泡
	if (autosend && voiceAutoSend && input.trim()) submit();
}

function handleVoiceResult(e: SpeechRecognitionEventLike) {
	const parsed = readRecognitionResults(e.results, voiceConsumed);
	voiceConsumed = parsed.consumedFinals;
	// **每一条结果都先对账**，不只是定稿那一下：用户可能在听的过程中自己往输入框
	// 里敲字，这时如果直接把中间结果写回去，他刚敲的字就被整段覆盖了。
	const edited = syncVoiceBase();
	if (parsed.finals.length) {
		voiceBase = flushTranscript(voiceBase, parsed.finals);
	}
	// 中间结果整体替换而不是追加：它本来就是「这一句会变成什么样子」的预览
	voiceInterimShown = parsed.interim;
	if (!parsed.finals.length && !parsed.interim && !edited) return;
	writeVoiceInput();
}

function handleVoiceEnd() {
	const t = voiceTransition(voiceState, "end");
	voiceState = t.next;
	clearVoiceWatchdog();
	if (t.restart) {
		// iOS 停顿：用户没喊停，接着听。重开之前做两件事：
		// 1) 把还没定稿的那截落进草稿 —— 新会话的 results 从空开始，
		//    留着的中间结果会在下一次 onresult 里被整个替换掉，那句话就丢了；
		// 2) 记账清零，不然新会话的定稿全被当成「已结算」跳过。
		commitInterim();
		voiceConsumed = 0;
		try {
			recognition?.start();
		} catch {
			// Safari 偶尔不让同一个实例重开：换一个新的接着听
			killRecognition();
			spawnRecognition();
		}
		return;
	}
	if (t.flush) settleVoice(true);
}

function handleVoiceError(e: SpeechRecognitionErrorEventLike) {
	const t = voiceTransition(voiceState, "error");
	voiceState = t.next;
	// `no-speech`（没听到声音）/ `aborted`（自己掐的）是正常路径，不打扰用户
	if (isSilentSpeechError(e.error)) {
		settleVoice(false);
		return;
	}
	const message =
		speechErrorNotice(e.error) ??
		`语音识别出错（${e.error}），可以继续用键盘输入。`;
	pushNotice("warn", message);
	settleVoice(false);
}

/** 起一个新识别会话（首次点麦克风、以及收尾之后的重新开始都走它） */
function spawnRecognition() {
	const Ctor = recognitionCtor();
	if (!Ctor) {
		voiceState = "idle";
		pushNotice(
			"warn",
			speechErrorNotice("unsupported") ?? "这个浏览器不支持语音输入。",
		);
		return;
	}
	const rec = new Ctor();
	rec.lang = SPEECH_INPUT_OPTIONS.lang;
	rec.continuous = SPEECH_INPUT_OPTIONS.continuous;
	rec.interimResults = SPEECH_INPUT_OPTIONS.interimResults;
	rec.onresult = handleVoiceResult;
	rec.onerror = handleVoiceError;
	rec.onend = handleVoiceEnd;
	recognition = rec;
	voiceConsumed = 0;
	try {
		rec.start();
	} catch (err) {
		// 重复 start 会抛 InvalidStateError；这里只可能是别的原因，说一声就退
		recognition = null;
		voiceState = "idle";
		pushNotice("warn", `语音输入没起来（${(err as Error).message}）。`);
	}
}

function startVoice() {
	if (!voiceSupported || voiceState !== "idle") return;
	// 免提对话的前提是别自己听自己：正在朗读就掐朗读，电台在放就暂停（结束不自动恢复）
	if (reader.status !== "idle") stopReading();
	if (player.playing) togglePlay();
	voiceBase = input;
	voiceInterimShown = "";
	voiceState = voiceTransition("idle", "start").next;
	spawnRecognition();
}

function stopVoice() {
	if (voiceState === "idle") return;
	voiceState = voiceTransition(voiceState, "stop").next;
	try {
		recognition?.stop();
	} catch {
		// 已经停掉了：交给 onend / 兜底定时器收尾
	}
	clearVoiceWatchdog();
	voiceWatchdog = setTimeout(() => {
		if (voiceState !== "finalizing") return;
		voiceState = "idle";
		settleVoice(true);
	}, VOICE_STOP_TIMEOUT_MS);
}

/** 麦克风是点按切换，不是按住：一下开始，再一下停 */
function toggleVoice() {
	if (voiceState === "idle") startVoice();
	else stopVoice();
}

function toggleVoiceAutoSend() {
	voiceAutoSend = !voiceAutoSend;
	try {
		localStorage.setItem(VOICE_AUTOSEND_KEY, writeAutoSend(voiceAutoSend));
	} catch {
		/* 存不了就只在这次会话里生效 */
	}
}

/**
 * 掐掉在飞的识别，**不**碰输入框。
 *
 * 先把三个回调摘掉再 abort：abort() 会派发一个 `aborted` 错误事件，
 * 留着回调就等于让已经收过的摊再收一遍（重复提示 / 重复写光标）。
 */
function killRecognition() {
	const rec = recognition;
	recognition = null;
	if (!rec) return;
	rec.onresult = null;
	rec.onerror = null;
	rec.onend = null;
	try {
		rec.abort();
	} catch {
		// 已经停掉了，没什么可收拾的
	}
}

/** 用户自己点了发送：先收口，保住已定稿的文本，再由 submit 接着发 */
function stopVoiceForSubmit() {
	if (voiceState === "idle") return;
	killRecognition();
	clearVoiceWatchdog();
	voiceState = "idle";
	settleVoice(false);
}

/**
 * 组件卸载 / 换页 / 切会话：麦克风必须撒手，否则 Swup 换页后还在听。
 *
 * 中间那截照样落进草稿：`input` 是全局一份，用户回来还能接着看、接着改。
 */
function abortVoice() {
	clearVoiceWatchdog();
	killRecognition();
	if (voiceState !== "idle") commitInterim();
	voiceState = "idle";
	voiceInterimShown = "";
}

/** 当前会话标题（索引里没有就是「新对话」） */
let currentTitle = $derived(
	conversations.find((c) => c.id === currentId)?.title ?? "新对话",
);

let canSend = $derived(
	!processing &&
		!!(input.trim() || attachments.some((a) => a.status === "done")),
);

// ── 追问建议 ────────────────────────────────────────────────────────────
//
// 一轮答完给 2–3 个能接着点的下一问。**只在最后一轮、且这条会话 idle 时**出现：
// 历史轮次一律不挂，否则滚上去满屏都是 chip。
// 句子来自 utils/followups.ts 的本地规则（ISSUE #39 方案 A），不走模型。

/** 这一轮真正跑完的工具名 */
function turnToolNames(turn: AssistantMsg): string[] {
	return turn.parts
		.filter((p): p is ToolPart => p.kind === "tool" && p.status === "done")
		.map((p) => p.name);
}

/** 这一轮背后有没有可点的来源：联网 / 站内检索拿回了实东西 */
function turnHasSources(turn: AssistantMsg): boolean {
	return turn.parts.some(
		(p) =>
			p.kind === "tool" &&
			p.status === "done" &&
			!!p.content &&
			(p.name === "web_search" || p.name === "search"),
	);
}

/**
 * 最后一轮的追问建议。空数组表示这轮不挂 —— 正在生成、排队中、
 * 失败、被中止、或者这条会话看的不是最后一轮，都不算「答完了」。
 */
function lastTurnFollowups(): string[] {
	if (current.status !== "idle" || current.queue.length) return [];
	const idx = msgs.length - 1;
	const last = msgs[idx];
	if (!last || last.role !== "assistant" || last.aborted || last.restored)
		return [];
	const answer = sessionStore.turnText(last.parts);
	if (!answer.trim()) return [];
	// 这一轮的问题：紧挨着的那条 user 消息（中间不会有别的角色）
	const prev = msgs[idx - 1];
	const question = prev && prev.role === "user" ? prev.content : "";
	return buildFollowups({
		question,
		answer,
		toolNames: turnToolNames(last),
		hasCode: hasCodeBlock(answer),
		hasSources: turnHasSources(last),
		used: current.usedFollowups,
	});
}

let followupChips = $derived(lastTurnFollowups());

/** 上一次点 chip 的时间 / 内容：挡住手快连点（重渲染前 chip 还在，会发两条） */
let lastFollowup = { text: "", at: 0 };

/**
 * 点一条追问：走**现有排队路径**（`enqueue` + `flushQueue`），不碰 `input`。
 *
 * 为什么不调 `submit()`：它读的是输入框里的 `input`，拿来发建议要么覆盖用户
 * 正在写的内容，要么得先塞进去再清空 —— 两条路都会弄丢草稿。
 */
function sendFollowup(text: string) {
	const q = text.trim();
	if (!currentId || !q) return;
	// 连点：第一下已经把状态推成 streaming，但 chip 要等重渲染才消失，
	// 这一下会走进「排队」分支，变成同一句发两次。同一句 400ms 内只认一次。
	const now = Date.now();
	if (lastFollowup.text === q && now - lastFollowup.at < 400) return;
	lastFollowup = { text: q, at: now };

	// 同一会话内记下来：同一条建议不再推第二遍
	sessionStore.patch(currentId, (rt) => {
		if (!rt.usedFollowups.includes(q)) rt.usedFollowups.push(q);
	});
	const resumeNow = current.status === "idle" && !current.queue.length;
	enqueue(currentId, q, []);
	// 已经 idle 就立刻冲；正在跑（理论上此时不显示 chip）就当排队，别抢跑
	if (resumeNow) void flushQueue(currentId, true);
}

function toggleTool(key: string) {
	patchCurrent((rt) => {
		rt.expandedTools = { ...rt.expandedTools, [key]: !rt.expandedTools[key] };
	});
}

$effect(() => {
	// 只跑一次：ensure / restore 都会读写 store，包在 untrack 里免得变成依赖
	untrack(() => {
		const id = getOrCreateConversationId();
		sessionStore.ensure(id);
		currentId = id;
		conversations = migrateLegacy();
		void restore(id);
		void tick().then(() => inputEl?.focus());
	});
});

/**
 * 悬浮面板（embedded）打开 / 首次挂载时把焦点放回输入框。
 *
 * 外壳 FindAgent 挂载 ChatPanel 后只在打开时发 `chat-panel-open`；
 * 输入框获得焦点后用户能直接打字，不用再点一下输入区。
 */
$effect(() => {
	if (!embedded) return;
	function focusInput() {
		void tick().then(() => inputEl?.focus({ preventScroll: true }));
	}
	focusInput();
	window.addEventListener("chat-panel-open", focusInput);
	return () => window.removeEventListener("chat-panel-open", focusInput);
});

/**
 * 关页面时给每条还在跑的会话补一枪 `/stop`，别让服务端白跑完再落库。
 *
 * `sendBeacon` 带不了自定义头 —— 正好，`/stop` 本来就只认 body 里的
 * `conversation_id`（去头那条规则见 stopServerRun）。Blob 的 type 保持
 * application/json，平台解析 `request.body` 时才认得字段。
 */
$effect(() => {
	function onUnload() {
		for (const id of sessionStore.runningIds()) {
			const body = JSON.stringify({ conversation_id: id });
			try {
				navigator.sendBeacon(
					"/stop",
					new Blob([body], { type: "application/json" }),
				);
			} catch {
				// 发不出去就算了：顶多白跑一笔 token，不该在卸载时抛错
			}
		}
	}
	window.addEventListener("beforeunload", onUnload);
	return () => window.removeEventListener("beforeunload", onUnload);
});

/**
 * 离开 /chat（Swup 换页会卸载这个岛）或组件被替换时，把朗读彻底掐掉。
 *
 * 走 `stopReading()` 里的 `cancelSpeech()`：它同时断掉未完成的合成请求、暂停并
 * 释放共用的 <audio>、取消浏览器合成。只 pause 当前一段的话，下一段还会接着念，
 * 而人已经不在这个页面了。
 */
$effect(() => {
	return () => {
		stopReading();
		// Swup 换页只是卸载这个岛，浏览器的识别实例不会自己停 —— 不掐掉的话
		// 人已经离开 /chat 了，麦克风还在收着音
		abortVoice();
	};
});

// 别的标签页改了列表，这里的列表跟着走（localStorage 的 storage 事件只在其它标签页触发）
$effect(() => {
	function onStorage(e: StorageEvent) {
		if (e.key === listKey) {
			conversations = readIndex();
			return;
		}
		// 别的标签页换了当前会话指针：跟着挪，但**不动**正在跑的会话
		if (e.key === convKey && e.newValue && e.newValue !== currentId) {
			const id = e.newValue;
			currentId = id;
			if (!sessionStore.get(id).msgs.length) void restore(id);
		}
	}
	window.addEventListener("storage", onStorage);
	return () => window.removeEventListener("storage", onStorage);
});

/**
 * 悬浮面板跟着页面走：挂载时读一次，Swup 换页后再读一次。
 *
 * 只在 embedded 下需要 —— /chat/ 页面本身不是文章页，`pageArticle` 永远是 null。
 * 真正发给后端的是 `post()` 里现抽的那份，这里只负责空态提示文案（「这一页是《…》」）。
 */
$effect(() => {
	if (!embedded) return;
	refreshPageArticle();
	const swup = (
		window as unknown as {
			swup?: { hooks?: { on: (event: string, cb: () => void) => void } };
		}
	).swup;
	if (!swup?.hooks) return;
	swup.hooks.on("page:view", refreshPageArticle);
	// Swup 的 hooks 没有 off 语义（它是全局单例），这里不复用闭包状态就够安全：
	// 回调只写一个组件级 $state，组件卸载后写入也是无害的
});

/**
 * 软键盘补偿。
 *
 * 两条路子各管一半：
 * - Android Chrome 认 `<meta name="viewport" content="... interactive-widget=resizes-content">`，
 *   键盘弹起时布局视口（dvh）会一起缩，`.chat-shell` 自己就算对了；
 * - **iOS Safari 至今不支持 `interactive-widget`**，键盘只缩 visual viewport，
 *   dvh 一点不变，dock 被压在键盘底下。只能自己量 `visualViewport.height`，
 *   写成 `--chat-visible-h` 让 Layout 里那条高度规则去 min() 取小值。
 *
 * 判据里带 `KEYBOARD_MIN_DELTA`：只有「可见高度比窗口矮了一大截」才认成键盘。
 * 不这么写的话，iOS 上地址栏收放时 vv.height 也会抖，面板会跟着一起抽。
 * 捏合缩放（scale ≠ 1）时 vv.height 是缩放后的可见高度，拿它当布局高度只会让面板莫名变窄，
 * 这时直接不写变量、退回 100dvh。
 */
$effect(() => {
	const shell = shellEl;
	const vv = window.visualViewport;
	if (!shell || !vv) return;
	// 悬浮形态的高度在外层 .find-panel 上（bottom sheet），变量要写在它身上
	// 才能被 max-height 读到；/chat/ 整页写回 .chat-shell（Layout 的高度规则在用它）。
	const target = embedded
		? (shell.closest(".find-panel") ?? shell)
		: shell;

	function apply() {
		if (!vv) return;
		const zoomed = Math.abs(vv.scale - 1) > 0.01;
		const shrunk = window.innerHeight - vv.height > KEYBOARD_MIN_DELTA;
		if (zoomed || !shrunk) {
			target.style.removeProperty("--chat-visible-h");
			return;
		}
		// 量的是「面板顶边到可见视口底边」这段：光有 vv.height 不够，
		// 面板本身还顶在导航栏下面，键盘弹起时 iOS 也会把页面往上顶一截。
		const top = shell.getBoundingClientRect().top;
		const bottom = vv.offsetTop + vv.height;
		const room = Math.floor(bottom - top - VISIBLE_GAP);
		if (room < KEYBOARD_MIN_ROOM) {
			// 键盘把可见区挤得比一条消息还矮：与其给出一个什么都放不下的高度，不如不写
			target.style.removeProperty("--chat-visible-h");
			return;
		}
		target.style.setProperty("--chat-visible-h", `${room}px`);
	}

	apply();
	vv.addEventListener("resize", apply);
	vv.addEventListener("scroll", apply);
	window.addEventListener("resize", apply);
	return () => {
		vv.removeEventListener("resize", apply);
		vv.removeEventListener("scroll", apply);
		window.removeEventListener("resize", apply);
		target.style.removeProperty("--chat-visible-h");
	};
});
</script>

<svelte:window onkeydowncapture={embedded ? onEmbeddedKeydownCapture : undefined} />

<!-- 输入区复用在两处：空态居中一份，有对话之后沉到底部一份 -->
{#snippet composer()}
	<div class="chat-composer">
		{#if attachments.length}
			<div class="flex flex-wrap gap-2 px-3 pt-3">
				{#each attachments as a, ai (a.id)}
					<!-- 预览和删除必须是**兄弟** button：套在一起就是按钮嵌套按钮，点删除会连带打开预览 -->
					<div class="relative h-14 w-14">
						<button
							type="button"
							class="block h-full w-full cursor-zoom-in overflow-hidden rounded-xl border border-black/10 dark:border-white/15"
							aria-label="预览第 {ai + 1} 张，共 {attachments.length} 张"
							onclick={() => openPreview(attachments.map((x) => x.preview), ai)}
						>
							<img src={a.preview} alt="待发送的图片" class="h-full w-full object-cover" />
						</button>
						{#if a.status === "processing"}
							<div class="pointer-events-none absolute inset-0 flex items-center justify-center rounded-xl bg-black/45">
								<span class="chat-spin h-3.5 w-3.5 rounded-full border-2 border-white/35 border-t-white"></span>
							</div>
						{:else if a.status === "error"}
							<div class="pointer-events-none absolute inset-0 flex items-center justify-center rounded-xl bg-red-600/70 text-[length:var(--chat-fs-caption,0.55rem)] text-white" title={a.error}>
								失败
							</div>
						{/if}
						<button
							type="button"
							class="absolute right-0 top-0 flex h-4 w-4 items-center justify-center rounded-bl-lg rounded-tr-xl bg-black/55 text-white transition hover:bg-black/75"
							aria-label="移除图片"
							onclick={() => removeAttachment(a.id)}
						>
							<Icon icon="material-symbols:close-rounded" class="text-[length:var(--chat-fs-icon-sm,0.7rem)]" />
						</button>
					</div>
				{/each}
			</div>
		{/if}

		<div class="flex items-end gap-1.5 p-2">
			<input
				bind:this={fileEl}
				type="file"
				accept="image/*"
				multiple
				class="hidden"
				onchange={onFilePick}
			/>
			<button
				class="chat-add-image flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-black/45 transition hover:bg-black/[0.06] hover:text-[var(--primary)] disabled:opacity-35 dark:text-white/45 dark:hover:bg-white/10"
				title="添加图片（也可以直接粘贴或拖进来）"
				aria-label="添加图片"
				disabled={attachments.length >= MAX_IMAGES_PER_TURN}
				onclick={() => fileEl?.click()}
			>
				<Icon icon="material-symbols:add-photo-alternate-outline-rounded" class="text-[length:var(--chat-fs-icon-xl,1.25rem)]" />
			</button>

			{#if voiceSupported}
				<!--
					点按切换，不是按住：一下开始听，再一下停。录音中变红并脉冲（只动
					transform / opacity，减少动效时整条停掉，见样式里的 @media）。
					h-9 w-9 就是 36px 的触屏目标，和旁边几个按钮对齐。
				-->
				<button
					type="button"
					class="chat-mic relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition"
					class:is-listening={voiceState !== "idle"}
					aria-pressed={voiceState !== "idle"}
					aria-label={voiceState === "idle" ? "语音输入" : "停止语音输入"}
					title={voiceState === "idle"
						? voiceAutoSend
							? "说一句（说完自动发送）"
							: "说一句（说完停在输入框里）"
						: voiceState === "finalizing"
							? "正在收尾…"
							: "在听，再点一下停"}
					disabled={voiceState === "finalizing"}
					onclick={toggleVoice}
				>
					<Icon icon="material-symbols:mic-rounded" class="text-[length:var(--chat-fs-icon-xl,1.25rem)]" />
					{#if voiceState === "listening"}
						<span class="chat-mic-pulse" aria-hidden="true"></span>
					{/if}
				</button>

				<!--
					「说完自动发送」小开关就在麦克风旁，状态存 localStorage。
					录音中不隐藏 —— 一藏一露整排按钮会跟着跳，反而更容易点错；
					窄屏只留图标，把宽度让给输入框。
				-->
				<button
					type="button"
					class="chat-voice-auto flex h-9 shrink-0 items-center gap-1 rounded-full px-2 text-[length:var(--chat-fs-meta,0.7rem)] font-medium transition"
					class:is-on={voiceAutoSend}
					aria-pressed={voiceAutoSend}
					disabled={voiceState === "finalizing"}
					aria-label={voiceAutoSend ? "关闭说完自动发送" : "开启说完自动发送"}
					title={voiceAutoSend ? "说完自动发送：开" : "说完自动发送：关"}
					onclick={toggleVoiceAutoSend}
				>
					<Icon icon="material-symbols:bolt-outline-rounded" class="text-[length:var(--chat-fs-icon-sm,0.95rem)]" />
					<span class="hidden sm:inline">自动发送</span>
				</button>
			{/if}

			<!--
				字号交给 .chat-input 的样式表：iOS 在 font-size < 16px 的输入框获得焦点时会
				整页放大且不缩回，那条规则按输入方式（而不是宽度）判定。
				enterkeyhint 跟着回车行为走：桌面上 Enter 是发送，触屏上 Enter 是换行。
			-->
			<textarea
				bind:this={inputEl}
				id="chat-page-input"
				name="chat-message"
				rows="1"
				enterkeyhint={coarse ? "enter" : "send"}
				class="chat-input min-h-9 min-w-0 flex-1 resize-none bg-transparent px-1 py-2 leading-relaxed text-90 outline-none placeholder:text-black/35 dark:placeholder:text-white/35"
				bind:value={input}
				placeholder={streaming
					? coarse
						? "先把下一条写下来，答完自动发"
						: "先把下一条写下来，答完自动发（Enter 排队）"
					: "问点什么…"}
				oninput={autoGrow}
				onpaste={onPaste}
				onkeydown={(e) => {
					// 触摸设备没有 Shift 键，Enter 只能用来换行，发送交给右边的按钮；
					// 判据是 pointer: coarse 而不是屏宽 —— 桌面窄窗口的 Shift+Enter 照旧。
					if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !coarse) {
						e.preventDefault();
						submit();
					}
				}}
			></textarea>

			{#if streaming}
				<button
					class="chat-queue-btn flex h-9 shrink-0 items-center gap-1 rounded-full bg-[var(--primary)]/12 px-3 text-[length:var(--chat-fs-ui,0.78rem)] font-medium text-[var(--primary)] transition hover:bg-[var(--primary)]/20 disabled:opacity-40"
					disabled={!canSend}
					title="先排队，等这一轮答完自动发送"
					onclick={submit}
				>
					<Icon icon="material-symbols:schedule-send-rounded" class="text-[length:var(--chat-fs-icon,1rem)]" />
					排队
				</button>
				<button
					class="chat-stop-btn flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-red-500/10 text-red-500 transition hover:bg-red-500/20"
					title="停止生成"
					aria-label="停止生成"
					onclick={stop}
				>
					<Icon icon="material-symbols:stop-rounded" class="text-[length:var(--chat-fs-icon-lg,1.15rem)]" />
				</button>
			{:else}
				<button
					class="chat-send flex h-9 w-9 shrink-0 items-center justify-center rounded-full disabled:opacity-35"
					disabled={!canSend}
					title={coarse ? "发送" : "发送（Enter）"}
					aria-label="发送"
					onclick={submit}
				>
					<Icon icon="material-symbols:arrow-upward-rounded" class="text-[length:var(--chat-fs-icon-lg,1.2rem)]" />
				</button>
			{/if}
		</div>
	</div>
{/snippet}

<div
	bind:this={shellEl}
	class="chat-shell relative flex h-[calc(100dvh-13rem)] overflow-hidden rounded-[1.5rem]"
	class:is-embedded={embedded}
>
	{#if !embedded}
		<ChatHistory
			inline
			open={historyOpen}
			{conversations}
			{currentId}
			{statusOf}
			{unreadOf}
			select={selectConversation}
			rename={renameCurrent}
			clear={clearForList}
			remove={removeCurrent}
			exportMarkdown={(id) => void exportMarkdown(id)}
			shareCard={(id) => void shareCard(id)}
			close={() => (historyOpen = false)}
		/>
	{/if}

	<div class="relative flex min-w-0 flex-1 flex-col">
		<!--
			顶栏：标题 + 能力说明 + 操作。
			悬浮面板只有 ~25rem 宽：带文字的按钮一多，会话标题就只剩十几像素。
			所以 embedded 下操作一律收成纯图标（title / aria-label 说清楚），
			副标题也不占行，把整行宽度让给会话标题；/chat/ 全宽页则保持带字的样子。
		-->
		<header class="chat-header flex h-14 shrink-0 items-center gap-1.5 px-2 sm:gap-2 sm:px-4" class:is-embedded={embedded}>
			<button
				class="chat-header-list flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-black/45 transition hover:bg-black/[0.06] hover:text-black/75 dark:text-white/45 dark:hover:bg-white/10 dark:hover:text-white/85 {embedded ? '' : 'xl:hidden'}"
				aria-label="会话列表"
				title="会话列表"
				onclick={() => (historyOpen = true)}
			>
				<Icon icon="material-symbols:left-panel-open-outline-rounded" class="text-[length:var(--chat-fs-icon-lg,1.15rem)]" />
			</button>
			<!-- 桌面端把侧栏收起来之后，这里得留一个重新打开的入口 -->
			{#if !embedded && !historyOpen}
				<button
					class="hidden h-8 w-8 shrink-0 items-center justify-center rounded-full text-black/45 transition hover:bg-black/[0.06] hover:text-black/75 dark:text-white/45 dark:hover:bg-white/10 dark:hover:text-white/85 xl:flex"
					aria-label="展开会话列表"
					title="展开会话列表"
					onclick={() => (historyOpen = true)}
				>
					<Icon icon="material-symbols:left-panel-open-outline-rounded" class="text-[length:var(--chat-fs-icon-lg,1.15rem)]" />
				</button>
			{/if}

			<!-- 侧栏展开时它已经写着会话标题，这里让位；收起来之后顶栏补回来 -->
			<div class="min-w-0 flex-1">
				<h2 class="truncate text-[length:var(--chat-fs-body,0.9rem)] font-medium text-90">{currentTitle}</h2>
				{#if !embedded || pageArticle?.title}
					<p class="chat-header-sub truncate text-[length:var(--chat-fs-caption,0.68rem)] text-black/40 dark:text-white/40">
						{#if embedded}
							当前文章：{pageArticle?.title}
						{:else}
							联网搜 · 翻站内文章 · 看图回答
						{/if}
					</p>
				{/if}
			</div>

			<ChatPersonaPicker
				settings={personaSettings}
				open={personaOpen}
				disabled={streaming || restoring}
				onchange={savePersonaSettings}
				ontoggle={() => (personaOpen = !personaOpen)}
				onclose={() => (personaOpen = false)}
				iconOnly={embedded}
			/>

			<button
				class="chat-header-act flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-black/[0.05] px-2 text-[length:var(--chat-fs-ui,0.75rem)] font-medium text-black/65 transition hover:bg-black/[0.09] disabled:opacity-40 sm:px-3 dark:bg-white/[0.08] dark:text-white/65 dark:hover:bg-white/[0.14]"
				title={clearing ? "正在清空…" : "清空这条会话的消息，保留会话本身"}
				aria-label="清空会话消息"
				aria-disabled={clearing || !canMutate({ status: current.status, isCurrent: true }) || !msgs.length ? "true" : undefined}
				disabled={clearing || !canMutate({ status: current.status, isCurrent: true }) || !msgs.length}
				onclick={() => void clearCurrent(currentId)}
			>
				{#if clearing}
					<span class="chat-spin h-3.5 w-3.5 rounded-full border-2 border-black/20 border-t-black/60 dark:border-white/25 dark:border-t-white/70"></span>
				{:else}
					<Icon icon="material-symbols:delete-sweep-outline-rounded" class="text-[length:var(--chat-fs-icon,1.05rem)]" />
				{/if}
				<span class="chat-header-act-label hidden sm:inline">清空</span>
			</button>

			<button
				class="chat-header-act flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-black/[0.05] px-2.5 text-[length:var(--chat-fs-ui,0.75rem)] font-medium text-black/65 transition hover:bg-black/[0.09] disabled:opacity-40 sm:px-3 dark:bg-white/[0.08] dark:text-white/65 dark:hover:bg-white/[0.14]"
				title="开始一段新对话（当前这条会继续在后台跑）"
				aria-label="新对话"
				onclick={() => newChat()}
			>
				<Icon icon="material-symbols:add-rounded" class="text-[length:var(--chat-fs-icon,1.05rem)]" />
				<span class="chat-header-act-label hidden sm:inline">新对话</span>
			</button>

			{#if embedded}
				<button
					class="chat-collapse-btn flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-black/[0.05] text-black/65 transition hover:bg-black/[0.09] dark:bg-white/[0.08] dark:text-white/65 dark:hover:bg-white/[0.14]"
					title="收起助手面板"
					aria-label="收起助手面板"
					onclick={() => dispatchEmbeddedClose()}
				>
					<Icon icon="material-symbols:keyboard-arrow-down-rounded" class="text-[length:var(--chat-fs-icon-lg,1.1rem)]" />
				</button>
			{/if}
		</header>

		<div
			class="relative flex min-h-0 flex-1 flex-col"
			ondragover={(e) => {
				if (!e.dataTransfer?.types?.includes("Files")) return;
				e.preventDefault();
				dragging = true;
			}}
			ondragleave={() => (dragging = false)}
			ondrop={onDrop}
		>
			{#if dragging}
				<div class="pointer-events-none absolute inset-3 z-20 flex flex-col items-center justify-center gap-2 rounded-[1.25rem] border-2 border-dashed border-[var(--primary)]/50 bg-[var(--primary)]/[0.07] text-sm font-medium text-[var(--primary)] backdrop-blur-sm">
					<Icon icon="material-symbols:add-photo-alternate-outline-rounded" class="text-[length:var(--chat-fs-icon-xl,1.8rem)]" />
					松手，把图片加进这条消息
				</div>
			{/if}

			<div
				bind:this={listEl}
				onscroll={onListScroll}
				class="chat-list min-h-0 flex-1 overflow-y-auto"
			>
				<div
					class="chat-column mx-auto flex min-h-full w-full max-w-[47rem] flex-col px-4 pb-6 pt-2 sm:px-6"
					class:is-wiping={wiping}
				>
					{#each notices as notice (notice.id)}
						<div
							class="chat-msg-in mb-2.5 flex items-start gap-2 rounded-2xl px-3 py-2 text-[length:var(--chat-fs-meta,0.72rem)] {notice.level === 'warn'
								? 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
								: 'bg-black/[0.04] text-black/55 dark:bg-white/[0.06] dark:text-white/60'}"
						>
							<Icon
								icon={notice.level === "warn" ? "material-symbols:warning-outline-rounded" : "material-symbols:info-outline-rounded"}
								class="mt-px shrink-0 text-[length:var(--chat-fs-body,0.95rem)]"
							/>
							{#if notice.sessionId}
								<!-- 后台会话答完 / 失败的提示：点正文就切过去，看的是哪条一目了然 -->
								<button
									class="min-w-0 flex-1 text-left leading-relaxed underline decoration-dotted underline-offset-2 transition hover:opacity-75"
									onclick={() => {
										selectConversation(notice.sessionId ?? "");
										dropNotice(notice.id);
									}}
								>{notice.message}</button>
							{:else}
								<span class="min-w-0 flex-1 leading-relaxed">{notice.message}</span>
							{/if}
							<button class="shrink-0 opacity-50 transition hover:opacity-100" aria-label="关闭提示" onclick={() => dropNotice(notice.id)}>
								<Icon icon="material-symbols:close-rounded" class="text-[length:var(--chat-fs-icon-sm,0.9rem)]" />
							</button>
						</div>
					{/each}

					{#if !msgs.length}
						<!-- 空态：一进来先看到助手本身，然后是输入框。建议只留 4 条、排得更紧，
						     悬浮面板里也不过是「助手 + 输入框 + 四条能点的开头」。 -->
						<div class="chat-empty chat-msg-in mx-auto my-auto flex w-full max-w-[38rem] flex-col items-center pb-2 pt-5 text-center {embedded ? 'sm:pt-6' : 'sm:pt-10'}">
							<ChatOrb size={embedded ? "md" : "lg"} />
							<h1 class="mt-4 text-[length:var(--chat-fs-h1,1.65rem)] font-medium tracking-tight text-90 sm:text-[length:var(--chat-fs-h1-lg,1.9rem)]">
								{#if restoring}
									正在恢复上次的对话…
								{:else if embedded && pageArticle?.title}
									这一页是《{pageArticle.title}》
								{:else}
									今天想聊点什么？
								{/if}
							</h1>
							<p class="mt-1.5 max-w-[26rem] text-[length:var(--chat-fs-lead,0.82rem)] leading-relaxed text-black/55 dark:text-white/55">
								{#if embedded && pageArticle?.title}
									想让我讲解、出题，还是批改你的答案？也可以问技术问题，或者让我在站内找别的文章。
								{:else}
									技术问题、概念解释、写段代码都行。涉及事实和时效的问题我会先查再答，
									也可以直接贴张图让我看图说话。
								{/if}
							</p>

							<div class="mt-4 w-full">
								{@render composer()}
							</div>

							<div class="chat-suggestions mt-3.5 w-full">
								{#each suggestions as s}
									<button
										class="chat-suggestion flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[length:var(--chat-fs-lead,0.82rem)] text-black/65 transition hover:bg-black/[0.05] hover:text-90 dark:text-white/65 dark:hover:bg-white/[0.07]"
										onclick={() => {
											// 输入框里已经有字就别覆盖，直接把建议排进队列
											if (input.trim()) enqueue(currentId, s.text, []);
											else {
												input = s.text;
												submit();
											}
										}}
									>
										<Icon icon={s.icon} class="shrink-0 text-[length:var(--chat-fs-icon-lg,1.15rem)] text-[var(--primary)]/85" />
										<span class="min-w-0 flex-1 truncate">{s.text}</span>
									</button>
								{/each}
							</div>
						</div>
					{/if}

					{#each msgs as m, mi}
						{#if m.role === "user"}
							<div class="chat-msg-in mb-5 flex flex-col items-end gap-1.5">
								{#if m.images?.length}
									<!--
										统一进预览（原图链接挪进预览里）：缩略图本身仍是裁过的 object-cover，
										点开才看得到完整的那张。老会话的 http 图以前是包 <a target="_blank">，
										点了整页跳走，回退一次才能继续聊，这里一并收掉。
									-->
									<div class="flex max-w-[85%] flex-wrap justify-end gap-1.5">
										{#each m.images as src, si}
											<button
												type="button"
												class="block cursor-zoom-in"
												aria-label="第 {si + 1} 张，共 {m.images.length} 张"
												onclick={() => openPreview(m.images ?? [], si)}
											>
												<img
													{src}
													alt="发送的图片"
													class="max-h-44 max-w-[11rem] rounded-2xl border border-black/10 object-cover shadow-sm dark:border-white/15"
													loading="lazy"
												/>
											</button>
										{/each}
									</div>
								{/if}
								{#if editing?.sessionId === currentId && editing.index === mi}
									<!-- 编辑态：就地换成输入框，图片沿用这条原本带的 -->
									<div class="w-full max-w-[92%]">
										<div class="chat-editing rounded-[1.35rem] px-3 py-2.5">
											<textarea
												id="chat-edit-input"
												name="chat-edit-message"
												rows="2"
												class="chat-input max-h-40 w-full resize-none bg-transparent px-1 py-1 text-[length:var(--chat-fs-body,0.92rem)] leading-relaxed text-90 outline-none"
												bind:value={editDraft}
												onkeydown={(e) => {
													if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
														e.preventDefault();
														void submitEdit();
													}
													if (e.key === "Escape") cancelEdit();
												}}
											></textarea>
										</div>
										<div class="mt-1.5 flex items-center justify-end gap-1.5">
											<button
												class="flex h-8 items-center gap-1 rounded-full px-2.5 text-[length:var(--chat-fs-meta,0.72rem)] text-black/55 transition hover:bg-black/[0.06] dark:text-white/55 dark:hover:bg-white/10"
												onclick={cancelEdit}
											>
												取消
											</button>
											<button
												class="flex h-8 items-center gap-1 rounded-full bg-[var(--primary)] px-3 text-[length:var(--chat-fs-meta,0.72rem)] font-medium text-white transition hover:brightness-105 dark:text-black/80"
												disabled={streaming || restoring}
												title="改完重发（这一轮及之后的对话会重新生成）"
												onclick={() => void submitEdit()}
											>
												<Icon icon="material-symbols:check-rounded" class="text-[length:var(--chat-fs-icon,1rem)]" />
												重新发送
											</button>
										</div>
									</div>
								{:else}
									{#if m.content}
										<div
											class="max-w-[85%] whitespace-pre-wrap rounded-[1.35rem] bg-black/[0.055] px-4 py-2.5 text-[length:var(--chat-fs-body,0.92rem)] leading-relaxed text-90 dark:bg-white/[0.09] {m.failed
												? 'line-through opacity-60'
												: ''}"
										>
											{m.content}
										</div>
									{/if}
									<!-- 判定全在 MessageActions 里，这里只给回调 -->
									<MessageActions
										sessionId={currentId}
										messageIndex={mi}
										source="user"
										{onEdit}
									/>
								{/if}
							</div>
						{:else}
							<!-- 编号跨 text part 连续，所以整条消息一次算完（见 citedParts） -->
							{@const cited = citedParts(m)}
							<div class="chat-msg-in mb-6 flex gap-3">
								<!-- 只有正在生成的那一轮头像在动，翻历史的时候不会满屏都在跳 -->
								<ChatOrb
									size="md"
									busy={streaming && mi === msgs.length - 1}
									class="mt-0.5"
								/>
								<div class="min-w-0 flex-1 space-y-3 pt-1">
									{#each m.parts as part, pi}
										{#if part.kind === "tool"}
											{@const radio = toolRadioCard(part.content)}
											{@const anime = radio ? null : toolAnimeCard(part.content)}
											{@const hits = radio || anime ? [] : toolPostHits(part.content)}
											{@const categories = hits.length || radio || anime ? [] : toolCategories(part.content)}
											{@const links = hits.length || categories.length || radio || anime ? [] : toolLinks(part)}
											{@const key = `${mi}-${pi}`}
											{@const open = !!expandedTools[key]}
											{@const running = part.status === "running"}
											<div class="chat-tool" class:is-running={running}>
												<button
													class="chat-tool-head flex w-full items-center gap-2 px-3 py-2 text-left"
													aria-expanded={open}
													onclick={() => toggleTool(key)}
												>
													<span
														class="chat-tool-icon {part.status === 'error' ? 'is-error' : ''} {part.status === 'done' ? 'is-done' : ''}"
													>
														{#if running}
															<Icon icon="material-symbols:progress-activity" class="chat-spin text-[length:var(--chat-fs-icon,1rem)]" />
														{:else if part.status === "error"}
															<Icon icon="material-symbols:error-outline-rounded" class="text-[length:var(--chat-fs-icon,1rem)]" />
														{:else}
															<Icon icon={TOOL_ICONS[part.name] ?? "material-symbols:build-outline-rounded"} class="text-[length:var(--chat-fs-icon,1rem)]" />
														{/if}
													</span>
													<span class="shrink-0 text-[length:var(--chat-fs-ui,0.78rem)] font-medium text-black/70 dark:text-white/70">
														{TOOL_LABELS[part.name] ?? part.name}
													</span>
													<span class="chat-tool-status truncate {running ? 'is-running' : ''}">
														{running
															? TOOL_RUNNING_TEXT[part.name] ?? "正在调用…"
															: part.status === "error"
																? part.summary || "这次没成功"
																: part.summary || shortArgs(part.args) || "已完成"}
													</span>
													<Icon
														icon="material-symbols:keyboard-arrow-down-rounded"
														class="ml-auto shrink-0 text-[length:var(--chat-fs-icon,1rem)] text-black/30 transition dark:text-white/30 {open ? 'rotate-180' : ''}"
													/>
												</button>

												{#if radio}
													<div class="px-2.5 pb-2.5" transition:slide={{ duration: 180 }}>
														<RadioCard card={radio} />
													</div>
												{:else if anime}
													<div class="px-2.5 pb-2.5" transition:slide={{ duration: 180 }}>
														<AnimeCard card={anime} />
													</div>
												{:else if hits.length}
													<div class="px-2.5 pb-2.5" transition:slide={{ duration: 180 }}>
														<ChatPostCards posts={hits} />
													</div>
												{:else if categories.length}
													<div class="flex flex-wrap gap-1.5 px-3 pb-2.5" transition:slide={{ duration: 180 }}>
														{#each categories as c}
															<span class="rounded-full bg-black/[0.045] px-2 py-0.5 text-[length:var(--chat-fs-caption,0.68rem)] text-black/55 dark:bg-white/[0.08] dark:text-white/55">{c}</span>
														{/each}
													</div>
												{:else if links.length}
													<ul class="space-y-1 px-3 pb-2.5" transition:slide={{ duration: 180 }}>
														{#each links as link}
															<li class="truncate text-[length:var(--chat-fs-meta,0.72rem)]">
																<a
																	href={link.url}
																	target={link.url.startsWith("http") ? "_blank" : undefined}
																	rel={link.url.startsWith("http") ? "noopener noreferrer" : undefined}
																	class="text-[var(--primary)] hover:underline"
																>{link.text}</a>
															</li>
														{/each}
													</ul>
												{/if}

												{#if part.content && part.status !== "running" && open}
													<pre class="chat-json mx-2.5 mb-2.5 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-black/[0.03] p-2.5 dark:bg-white/[0.05]" transition:slide={{ duration: 180 }}>{part.content}</pre>
												{/if}
											</div>
										{:else if part.content}
											{@const stray = strayRadioCard(part.content)}
											{@const strayAnime = stray ? null : strayAnimeCard(part.content)}
											{#if stray}
												<!-- 旧会话里漏进正文的曲目 JSON：就地还原成播放卡（见 radio-card.ts） -->
												<RadioCard card={stray} />
											{:else if strayAnime}
												<!-- 同款兜底：模型把找番结果 JSON 写进了正文（见 anime-card.ts） -->
												<AnimeCard card={strayAnime} />
											{:else}
												<div class="chat-md custom-md text-[length:var(--chat-fs-body,0.92rem)] leading-relaxed text-90">
													<!-- 脚注锚点由 `link_open` 规则渲染成上标，见文件头 -->
													{@html cited.htmls[pi]}
												</div>
											{/if}
										{/if}
									{/each}

									{#if cited.sources.length}
										<!-- 来源列表：整条消息共用一份，编号与正文上标一一对应 -->
										<div class="chat-cites">
											<span class="chat-cites-label">来源</span>
											<ol class="chat-cites-list">
												{#each cited.sources as source (source.n)}
													<li class="chat-cites-item">
														<a
															class="chat-cites-link"
															href={source.url}
															target="_blank"
															rel="noopener noreferrer"
															title={source.url}
														>
															<span class="chat-cites-n">{source.n}</span>
															<span class="chat-cites-title">{source.title}</span>
															<span class="chat-cites-host">{source.domain}</span>
														</a>
													</li>
												{/each}
											</ol>
										</div>
									{/if}

									{#if usageScope === "message" && hasUsage(m.usage)}
										<!--
											单轮那一行：可选增强。刷新就没了 —— `/history` 不返回 usage，
											所以这是「刚看完这一轮」的补充，不是能回看的数据。
										-->
										{@const turnCost = formatCost(estimateCost(m.usage, usagePricing))}
										<p class="chat-turn-usage text-[length:var(--chat-fs-caption,0.66rem)] text-black/35 dark:text-white/35">
											这一轮累计（含工具调用）：{formatTokens(m.usage?.input ?? 0)} 输入 · {formatTokens(m.usage?.output ?? 0)} 输出
											{#if turnCost}· ≈ {turnCost}{/if}
										</p>
									{/if}

									<!-- 追问建议：只挂最后一轮，答完（idle）才出现 -->
									{#if mi === msgs.length - 1 && followupChips.length}
										<div class="chat-followups" aria-label="继续追问">
											{#each followupChips as f (f)}
												<button
													type="button"
													class="chat-followup"
													title={f}
													aria-label="继续追问：{f}"
													onclick={() => sendFollowup(f)}
												>
													<span class="truncate">{f}</span>
													<Icon icon="material-symbols:subdirectory-arrow-right-rounded" class="chat-followup-icon" />
												</button>
											{/each}
										</div>
									{/if}

									<!-- 一个字段都还没来：这一轮在思考 -->
									{#if !m.parts.length && streaming && mi === msgs.length - 1}
										<div class="chat-thinking" role="status" aria-label="正在思考">
											<span>思考中</span>
											<span class="chat-thinking-dots" aria-hidden="true">
												<i></i><i></i><i></i>
											</span>
										</div>
									{/if}

									<!--
										只有最后一轮才真的渲染出按钮；中间轮次这块是空的，不占位置。
										朗读（含降级 / 被电台顶掉的提示）也在这个操作条里。
									-->
									<MessageActions
										sessionId={currentId}
										messageIndex={mi}
										source="assistant"
										{onRegenerate}
										onNotice={pushNotice}
									/>
								</div>
							</div>
						{/if}
					{/each}

					{#if error}
						<div class="chat-msg-in flex items-start gap-2 rounded-2xl bg-red-500/10 px-3 py-2 text-[length:var(--chat-fs-ui,0.78rem)] leading-relaxed text-red-500">
							<Icon icon="material-symbols:error-outline-rounded" class="mt-px shrink-0 text-[length:var(--chat-fs-icon,1rem)]" />
							<span>{error}</span>
						</div>
					{/if}
				</div>
			</div>

			{#if msgs.length && !stickToBottom}
				<button
					class="chat-jump absolute left-1/2 z-10 flex h-8 w-8 -translate-x-1/2 items-center justify-center rounded-full bg-[var(--float-panel-bg)] text-black/55 shadow-lg ring-1 ring-black/[0.06] transition hover:text-[var(--primary)] dark:text-white/55 dark:ring-white/10"
					aria-label="回到最新消息"
					title="回到最新消息"
					onclick={() => void scrollToBottom(true)}
				>
					<Icon icon="material-symbols:arrow-downward-rounded" class="text-[length:var(--chat-fs-icon-lg,1.1rem)]" />
				</button>
			{/if}

			<!-- 有对话之后，输入框沉到底部；上缘一层渐隐盖住滚动的正文 -->
			{#if msgs.length}
				<div class="chat-dock shrink-0 px-3 pb-3 sm:px-5 sm:pb-4">
					{#if showUsage}
						<!--
							会话用量：一条会话从进页面起到现在所有问答的累计。
							默认只留一枚可点的小徽标（合计 tokens），点开才看输入 / 输出 / 费用明细 ——
							常驻一行数字在输入框上方是噪音。
							「含工具调用」这几个字不能省 —— 数字是整轮 tool loop 的累计，
							不是最后那句回答的价签（见 agents/_agent-loop.ts:324）。
						-->
						<div class="chat-usage mx-auto mb-2 max-w-[47rem] px-1">
							<button
								type="button"
								class="chat-usage-toggle inline-flex items-center gap-1 rounded-full bg-black/[0.04] px-2 py-0.5 text-[length:var(--chat-fs-caption,0.68rem)] font-medium text-black/50 transition hover:bg-black/[0.07] hover:text-black/70 dark:bg-white/[0.06] dark:text-white/50 dark:hover:bg-white/10 dark:hover:text-white/75"
								aria-expanded={usageOpen}
								aria-controls="chat-usage-detail"
								title={usageOpen ? "收起用量明细" : "查看本轮 token 用量（含工具调用）"}
								onclick={() => (usageOpen = !usageOpen)}
							>
								<Icon icon="material-symbols:toll-outline-rounded" class="shrink-0 text-[length:var(--chat-fs-icon-sm,0.9rem)] opacity-70" />
								<span class="tabular-nums">本轮 {formatTokens(usageTotals.total)} tokens</span>
								{#if usageCost}
									<span class="tabular-nums opacity-75">≈ {formatCost(usageCost)}</span>
								{/if}
								<Icon
									icon="material-symbols:keyboard-arrow-down-rounded"
									class="shrink-0 text-[length:var(--chat-fs-icon-sm,0.9rem)] transition {usageOpen ? 'rotate-180' : ''}"
								/>
							</button>
							{#if usageOpen}
								<div
									id="chat-usage-detail"
									class="chat-usage-detail mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-xl bg-black/[0.035] px-2.5 py-1 text-[length:var(--chat-fs-caption,0.68rem)] text-black/50 dark:bg-white/[0.05] dark:text-white/50"
								>
									<span class="shrink-0 font-medium text-black/60 dark:text-white/60">本轮累计（含工具调用）</span>
									<span class="shrink-0 tabular-nums">
										输入 {formatTokens(usageTotals.input)} · 输出 {formatTokens(usageTotals.output)} · 合计 {formatTokens(usageTotals.total)} tokens
									</span>
									{#if usageCost}
										<span class="shrink-0 tabular-nums opacity-80">≈ {formatCost(usageCost)}</span>
									{/if}
								</div>
							{/if}
						</div>
					{/if}
					{#if queue.length}
						<div class="mx-auto mb-2 max-w-[47rem] space-y-1">
							<p class="px-1 text-[length:var(--chat-fs-caption,0.68rem)] text-black/45 dark:text-white/45">
								{streaming ? "答完这一轮，会按顺序接着发：" : "准备发送："}
							</p>
							{#each queue as q (q.id)}
								<div class="chat-msg-in flex items-center gap-2 rounded-full bg-[var(--primary)]/[0.08] px-3 py-1.5 text-[length:var(--chat-fs-ui,0.75rem)] text-90">
									<Icon icon="material-symbols:schedule-send-rounded" class="shrink-0 text-[length:var(--chat-fs-icon-sm,0.95rem)] text-[var(--primary)]" />
									{#if q.images.length}
										<Icon icon="material-symbols:image-outline-rounded" class="shrink-0 text-[length:var(--chat-fs-icon-sm,0.95rem)] text-black/45 dark:text-white/45" />
									{/if}
									<span class="min-w-0 flex-1 truncate">{q.content || "（图片）"}</span>
									<button
										class="shrink-0 opacity-45 transition hover:opacity-100"
										aria-label="取消这条"
										onclick={() => dequeue(currentId, q.id)}
									>
										<Icon icon="material-symbols:close-rounded" class="text-[length:var(--chat-fs-icon-sm,0.9rem)]" />
									</button>
								</div>
							{/each}
						</div>
					{/if}
					<div class="mx-auto max-w-[47rem]">
						{@render composer()}
					</div>
					<p class="mt-2 text-center text-[length:var(--chat-fs-caption,0.66rem)] text-black/30 dark:text-white/30">
						{#if coarse}
							点右下角发送 · 回车换行 · 图片可从相册选
						{:else}
							Enter 发送 · Shift + Enter 换行 · 图片可直接粘贴或拖进来
						{/if}
					</p>
				</div>
			{/if}
		</div>
	</div>

	<!-- 窄屏抽屉：和常驻侧栏同一份组件，只是换成覆盖式布局。
	     open 用 wide 收一次口：这个节点在桌面端只是被 CSS 藏起来，逻辑上仍是「打开」，
	     不拦一下它会去锁 body，桌面端整页就滚不动了。
	     悬浮面板没有 xl 常驻列，抽屉在浮层里任何宽度都该能开 —— 所以 !embedded 才收这一口。 -->
	<div class="chat-drawer-host {embedded ? '' : 'xl:hidden'}">
		<ChatHistory
			open={historyOpen && (embedded || !wide)}
			{conversations}
			{currentId}
			{statusOf}
			{unreadOf}
			select={selectConversation}
			rename={renameCurrent}
			clear={clearForList}
			remove={removeCurrent}
			exportMarkdown={(id) => void exportMarkdown(id)}
			shareCard={(id) => void shareCard(id)}
			close={() => (historyOpen = false)}
		/>
	</div>

	<!--
		全屏预览。DOM 位置无所谓（`showModal()` 进 top layer），放这儿是为了让
		「谁开的预览、谁负责关」挨着一起看。真正的父级状态只有 `preview` 这一个。
	-->
	<ImagePreview
		open={preview !== null}
		images={preview?.images ?? []}
		index={preview?.index ?? 0}
		onclose={closePreview}
		onindexchange={(next) => {
			if (preview) preview = { ...preview, index: next };
		}}
	/>
</div>

<style>
	/* ── 面板自己的字号基准 ─────────────────────────────────────
	   Layout 的 <html> 在 md 以下是 text-[12px]，整个站点的 rem 都缩水一截；
	   聊天面板是「读回答」的地方，正文 / 次要文字 / 按钮文字都不能跟着缩到
	   9–11px。所以在这里把面板用到的字号统一成 CSS 变量：
	   - 桌面（16px 根）：保留原来的 rem 值，观感不变；
	   - 触屏（pointer: coarse，含 iPad 竖屏）与窄屏：用 px 钉死，
	     正文 15–16px、次要文字不低于 12px。icon-* 变量是图标尺寸，随字号略放大。
	   组件里的 text-[length:var(--chat-fs-*)] 都带原值兜底，脱离面板也能显示。 */
	.chat-shell {
		--chat-fs-body: 0.92rem;
		--chat-fs-lead: 0.82rem;
		--chat-fs-title: 0.85rem;
		--chat-fs-ui: 0.78rem;
		--chat-fs-meta: 0.72rem;
		--chat-fs-caption: 0.68rem;
		--chat-fs-h1: 1.65rem;
		--chat-fs-h1-lg: 1.9rem;
		--chat-fs-icon-sm: 0.9rem;
		--chat-fs-icon: 1rem;
		--chat-fs-icon-lg: 1.15rem;
		--chat-fs-icon-xl: 1.25rem;
	}

	/* 窄屏（手机 / 小平板）：整块面板放大到可读，正文 15px、最小 12px */
	@media (max-width: 767px) {
		.chat-shell {
			--chat-fs-body: 15px;
			--chat-fs-lead: 14px;
			--chat-fs-title: 14px;
			--chat-fs-ui: 13px;
			--chat-fs-meta: 12.5px;
			--chat-fs-caption: 12px;
			--chat-fs-h1: 1.35rem;
			--chat-fs-h1-lg: 1.5rem;
			--chat-fs-icon-sm: 1rem;
			--chat-fs-icon: 1.15rem;
			--chat-fs-icon-lg: 1.25rem;
			--chat-fs-icon-xl: 1.4rem;
		}
	}

	/* 触屏（不按屏宽）：iPad 竖屏 768px 也吃这一套，保证手指可读可点 */
	@media (pointer: coarse) {
		.chat-shell {
			--chat-fs-body: 15px;
			--chat-fs-lead: 14px;
			--chat-fs-title: 14px;
			--chat-fs-ui: 13px;
			--chat-fs-meta: 12.5px;
			--chat-fs-caption: 12px;
			--chat-fs-h1: 1.35rem;
			--chat-fs-h1-lg: 1.5rem;
			--chat-fs-icon-sm: 1rem;
			--chat-fs-icon: 1.15rem;
			--chat-fs-icon-lg: 1.25rem;
			--chat-fs-icon-xl: 1.4rem;
		}
	}

	/* 触屏上关键可点目标统一到 36–40px：发送 / 添加图片 / 麦克风 / 排队 / 停止 /
	   顶栏动作 / 消息操作条 / 滚到底按钮 / 会话抽屉行内按钮。
	   写 px 是因为 h-8/h-9 在 12px 根字号下只有 24–27px。 */
	@media (pointer: coarse) {
		.chat-shell :global(.chat-send),
		.chat-shell :global(.chat-mic),
		.chat-shell :global(.chat-stop-btn),
		.chat-shell :global(.chat-header-act),
		.chat-shell :global(.chat-jump),
		.chat-shell :global(.chat-header-list),
		.chat-shell :global(.chat-collapse-btn) {
			width: 38px;
			height: 38px;
		}

		.chat-shell :global(.chat-header-act) {
			width: auto;
			min-width: 38px;
			padding-inline: 10px;
		}

		/* 悬浮面板的顶栏动作在桌面端按 2rem 收窄（见下面 .chat-header.is-embedded），
		   触屏上仍需 38px 的方形目标 */
		.chat-shell :global(.chat-header.is-embedded .chat-header-act) {
			width: 38px;
			min-width: 38px;
			padding-inline: 0;
		}

		.chat-shell :global(.chat-header-act-label) {
			display: none;
		}

		.chat-shell :global(.chat-queue-btn) {
			height: 38px;
			padding-inline: 12px;
		}

		.chat-shell .chat-add-image {
			width: 38px;
			height: 38px;
		}

		/* 消息操作条（MessageActions）里的按钮与图标：≥ 38px 高、38px 宽 */
		.chat-shell :global(.chat-act) {
			min-height: 38px;
			min-width: 38px;
			font-size: 13px;
		}

		/* 空态建议项 / 追问 chip 在触屏上整行可点，高度提到 44 / 40px */
		.chat-shell :global(.chat-suggestion) {
			min-height: 44px;
		}

		.chat-shell :global(.chat-followup) {
			min-height: 40px;
		}

		/* 会话抽屉行内按钮的触屏尺寸在 ChatHistory.svelte 自己身上
		   （它不在本组件的 scope 里，写在这里匹配不到）。 */
	}

	/* ── 输入框 ───────────────────────────────────────────────────
	   iOS Safari 在 font-size < 16px 的 input / textarea 上聚焦会整页放大，
	   且不会自动缩回 —— 这是必现的。

	   注意这里必须写 px，不能写 1rem：Layout 的 <html> 是
	   `text-[12px] md:text-[16px]`，移动端 1rem 只有 12px，写 1rem 等于没修。
	   判据用 pointer: coarse 而不是屏宽：iPad 竖屏 768px 也吃这条规则，
	   桌面窄窗口则不该被放大字号。

	   max-height 也写 px 并和 autoGrow() 的 MAX_INPUT_H 对齐：
	   Tailwind 的 max-h-40 是 10rem，移动端只有 120px，而 autoGrow 上限是 160px，
	   对不上就会出现「内联 height 被 max-height 截掉、内容却按 160px 算」的滚动错位。 */
	.chat-input {
		max-height: 160px;
		font-size: 0.92rem;
	}

	@media (pointer: coarse) {
		.chat-input {
			font-size: 16px;
		}
	}

	/* 滚到头别再传给外层页面：iOS 上「拉一下整页跟着弹」比没有惯性更烦人 */
	.chat-list {
		overscroll-behavior: contain;
	}

	.chat-shell {
		/* 正文画布比页面底色亮一档（侧栏保持页面底色），靠明度分层而不是描边。
		   不用 card-bg：磨砂主题下它是半透明的，两层会互相透视。
		   只留一层柔和外阴影，去掉内描边，减少叠框的闷感。 */
		background: color-mix(in oklch, var(--page-bg) 58%, white);
		box-shadow: 0 24px 60px -44px rgba(0, 0, 0, 0.4);
	}

	:global(:root.dark) .chat-shell {
		background: color-mix(in oklch, var(--page-bg) 90%, white);
		box-shadow: 0 32px 70px -50px rgba(0, 0, 0, 0.8);
	}

	/* ── 悬浮面板形态（embedded）─────────────────────────────────────
	   同一份组件顶到右下角的浮层里：高度交给外壳（h-full），这里只管
	   贴边、收圆角和滚到底按钮的位置。页面级高度规则
	   `body:has(#chat-page) .chat-shell` 不会命中，互不干扰。 */
	.chat-shell.is-embedded {
		height: 100%;
		border-radius: 0;
		box-shadow: none;
	}

	/* 浮层自己已经有阴影 + 圆角，内层别再叠一层描边 */
	:global(:root.dark) .chat-shell.is-embedded {
		box-shadow: none;
	}

	/* 滚到底的按钮：浮层底部有输入区，比整屏应用页再抬高一点 */
	.chat-shell.is-embedded .chat-jump {
		bottom: 0.5rem;
	}

	/* 悬浮面板顶栏无论页面视口多宽都只留图标：
	   sm:inline 看的是视口宽度而不是面板宽度，浮层 25rem 宽时文字会照常显示，
	   把会话标题挤到只剩十几像素。这里按 is-embedded 收掉所有动作文字。 */
	.chat-header.is-embedded {
		gap: 0.25rem;
		padding-inline: 0.5rem;
	}
	.chat-header.is-embedded .chat-header-act {
		width: 2rem;
		min-width: 2rem;
		padding-inline: 0;
		justify-content: center;
	}
	.chat-header.is-embedded .chat-header-act-label {
		display: none;
	}

	/* ── 输入区 ─────────────────────────────────────────────────── */
	.chat-composer {
		border-radius: 1.4rem;
		background: color-mix(in oklch, var(--page-bg) 42%, white);
		box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.06);
		transition:
			box-shadow 0.2s ease,
			background 0.2s ease;
	}

	:global(:root.dark) .chat-composer {
		background: color-mix(in oklch, var(--page-bg) 78%, white);
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.08);
	}

	.chat-composer:focus-within {
		box-shadow: inset 0 0 0 1.5px color-mix(in oklch, var(--primary) 50%, transparent);
	}

	/* ── 语音输入 ──────────────────────────────────────────────────
	   麦克风：平时和旁边几个圆形按钮同一档灰，录音中变红并呼吸。
	   红色写死成 tailwind 的 red-500 一档是故意的 —— 录音中的「红」是状态语义，
	   不跟着主题色相走；亮暗两套只调背景透明度，见下面的 :global(:root.dark)。 */
	.chat-mic {
		color: rgba(0, 0, 0, 0.45);
	}

	.chat-mic:hover {
		background: rgba(0, 0, 0, 0.06);
		color: var(--primary);
	}

	:global(:root.dark) .chat-mic {
		color: rgba(255, 255, 255, 0.45);
	}

	:global(:root.dark) .chat-mic:hover {
		background: rgba(255, 255, 255, 0.1);
		color: var(--primary);
	}

	.chat-mic.is-listening,
	.chat-mic.is-listening:hover {
		background: rgba(239, 68, 68, 0.14);
		color: #ef4444;
		animation: chat-mic-breathe 1.6s ease-in-out infinite;
	}

	:global(:root.dark) .chat-mic.is-listening,
	:global(:root.dark) .chat-mic.is-listening:hover {
		background: rgba(248, 113, 113, 0.18);
		color: #f87171;
	}

	/* 收尾中：红还在但不呼吸了，一眼看出「已经点了停，正在等最后一句」 */
	.chat-mic:disabled {
		animation: none;
		opacity: 0.75;
	}

	/* 触屏上的可点目标统一在面板字号基准那段里按 px 撑到 38px：
	   添加图片 / 麦克风 / 自动发送 / 发送 / 停止 / 排队 / 顶栏动作 / 消息操作条 /
	   会话抽屉行内按钮，都吃 `.chat-shell` 上 `@media (pointer: coarse)` 的规则。
	   这里只留一下自动发送开关自己的排版（图标居中）。 */
	@media (pointer: coarse) {
		.chat-shell :global(.chat-voice-auto) {
			justify-content: center;
			padding-left: 6px;
			padding-right: 6px;
		}
	}

	/* 录音中的外圈脉冲：只动 transform / opacity，别碰 box-shadow（会整块重绘） */
	.chat-mic-pulse {
		position: absolute;
		inset: 0;
		border-radius: 999px;
		border: 1.5px solid currentColor;
		opacity: 0;
		animation: chat-mic-pulse 1.6s ease-out infinite;
		pointer-events: none;
	}

	@keyframes chat-mic-breathe {
		0%,
		100% {
			transform: scale(1);
		}
		50% {
			transform: scale(1.06);
		}
	}

	@keyframes chat-mic-pulse {
		0% {
			transform: scale(1);
			opacity: 0.45;
		}
		70%,
		100% {
			transform: scale(1.55);
			opacity: 0;
		}
	}

	/* 「说完自动发送」小开关：关着是低调灰，开着借 --primary 弱化色 */
	.chat-voice-auto {
		color: rgba(0, 0, 0, 0.4);
	}

	.chat-voice-auto:hover {
		background: rgba(0, 0, 0, 0.06);
		color: rgba(0, 0, 0, 0.62);
	}

	.chat-voice-auto.is-on,
	.chat-voice-auto.is-on:hover {
		background: color-mix(in oklch, var(--primary) 12%, transparent);
		color: var(--primary);
	}

	:global(:root.dark) .chat-voice-auto {
		color: rgba(255, 255, 255, 0.42);
	}

	:global(:root.dark) .chat-voice-auto:hover {
		background: rgba(255, 255, 255, 0.1);
		color: rgba(255, 255, 255, 0.68);
	}

	:global(:root.dark) .chat-voice-auto.is-on,
	:global(:root.dark) .chat-voice-auto.is-on:hover {
		background: color-mix(in oklch, var(--primary) 18%, transparent);
		color: var(--primary);
	}

	.chat-voice-auto:disabled {
		opacity: 0.5;
	}

	.chat-send {
		background: var(--primary);
		color: white;
		transition:
			transform 0.15s ease,
			filter 0.15s ease;
	}

	.chat-send:not(:disabled):hover {
		filter: brightness(1.06);
		transform: translateY(-1px);
	}

	:global(:root.dark) .chat-send {
		color: rgba(0, 0, 0, 0.78);
	}

	/* 编辑态的输入框：和输入区同一套语言，但一眼能看出「这是在改旧的」 */
	.chat-editing {
		background: color-mix(in oklch, var(--page-bg) 40%, white);
		box-shadow:
			inset 0 0 0 1.5px color-mix(in oklch, var(--primary) 45%, transparent),
			0 14px 30px -26px rgba(0, 0, 0, 0.5);
	}

	:global(:root.dark) .chat-editing {
		background: color-mix(in oklch, var(--page-bg) 76%, white);
	}

	/* 输入区上方那层渐隐，避免正文贴着输入框边缘被切断 */
	.chat-dock {
		background: linear-gradient(
			to bottom,
			transparent,
			color-mix(in oklch, var(--primary) 3%, var(--page-bg)) 32%
		);
	}

	:global(:root.dark) .chat-dock {
		background: linear-gradient(
			to bottom,
			transparent,
			color-mix(in oklch, var(--primary) 5%, var(--page-bg)) 32%
		);
	}

	/* 空态那组建议：紧凑两列（手机一列），不再一条占一整行把面板撑满 */
	.chat-suggestions {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 0.4rem;
	}

	@media (max-width: 480px) {
		.chat-suggestions {
			grid-template-columns: 1fr;
		}
	}

	/* 悬浮面板只有 ~25rem 宽：建议两列会把文字截成「最近有什么值得关…」，
	   改成单列，一条一行读得全 */
	.chat-shell.is-embedded .chat-suggestions {
		grid-template-columns: 1fr;
	}

	.chat-suggestion {
		border: 1px solid rgba(0, 0, 0, 0.06);
		background: color-mix(in oklch, var(--page-bg) 60%, white);
	}

	:global(:root.dark) .chat-suggestion {
		border-color: rgba(255, 255, 255, 0.08);
		background: color-mix(in oklch, var(--page-bg) 84%, white);
	}

	.chat-suggestion:hover {
		border-color: color-mix(in oklch, var(--primary) 40%, transparent);
	}

	/* 用量条：默认只露一枚小徽标，点开才看明细；圆角胶囊不抢输入框的视线 */
	.chat-usage-toggle:focus-visible {
		outline: 2px solid color-mix(in oklch, var(--primary) 55%, transparent);
		outline-offset: 2px;
	}

	.chat-usage-detail {
		border-radius: 0.75rem;
	}

	/* 来源脚注在 markdown-extend.styl 里写死 rem：移动端 12px 根字号下只有 8px，
	   在这里按面板字号变量压回来（选择器带 .chat-shell，特异度够）。 */
	.chat-shell :global(.chat-cites) {
		font-size: var(--chat-fs-meta);
	}

	.chat-shell :global(.chat-cites-label),
	.chat-shell :global(.chat-cites-host) {
		font-size: var(--chat-fs-caption);
	}

	/* ── 追问建议 chip ───────────────────────────────────────────────
	   和空态那组 .chat-suggestion 是两件事：那是开场固定推荐，这份按轮生成。
	   胶囊 + 低对比边框，hover 借 --primary 的弱化色，亮暗各一套。 */
	.chat-followups {
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem;
		padding-top: 0.15rem;
		animation: chat-msg-in 0.32s cubic-bezier(0.22, 1, 0.36, 1) both;
	}

	.chat-followup {
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
		max-width: 100%;
		/* 触屏可点区域不低于 32px，用 padding 撑出来而不是写死 height */
		min-height: 2rem;
		padding: 0.3rem 0.7rem;
		border-radius: 999px;
		border: 1px solid rgba(0, 0, 0, 0.1);
		background: color-mix(in oklch, var(--page-bg) 70%, white);
		color: rgba(0, 0, 0, 0.62);
		font-size: var(--chat-fs-ui);
		line-height: 1.35;
		transition:
			color 0.18s ease,
			border-color 0.18s ease,
			background 0.18s ease,
			transform 0.18s ease;
	}

	.chat-followup:hover {
		color: var(--primary);
		border-color: color-mix(in oklch, var(--primary) 45%, transparent);
		background: color-mix(in oklch, var(--primary) 9%, transparent);
		transform: translateY(-1px);
	}

	.chat-followup:focus-visible {
		outline: 2px solid color-mix(in oklch, var(--primary) 60%, transparent);
		outline-offset: 2px;
	}

	.chat-followup:active {
		transform: translateY(0);
	}

	.chat-followup-icon {
		flex-shrink: 0;
		font-size: var(--chat-fs-icon-sm);
		opacity: 0.5;
	}

	:global(:root.dark) .chat-followup {
		border-color: rgba(255, 255, 255, 0.12);
		background: color-mix(in oklch, var(--page-bg) 82%, white);
		color: rgba(255, 255, 255, 0.64);
	}

	:global(:root.dark) .chat-followup:hover {
		color: var(--primary);
		border-color: color-mix(in oklch, var(--primary) 52%, transparent);
		background: color-mix(in oklch, var(--primary) 14%, transparent);
	}

	.chat-list::-webkit-scrollbar {
		width: 6px;
	}
	.chat-list::-webkit-scrollbar-thumb {
		background: rgba(128, 128, 128, 0.28);
		border-radius: 3px;
	}

	/* ── 消息列擦除：删 / 清空当前会话时整列淡出再淡入 ───────────────
	   180ms 里连输入框一起淡：不为此把 composer 从 .chat-empty 里拆出去 ——
	   空态的居中靠 my-auto，拆了要重算高度，风险比收益大。 */
	.chat-column {
		transition:
			opacity 180ms ease,
			transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
	}

	.chat-column.is-wiping {
		opacity: 0;
		transform: translateY(-6px);
		pointer-events: none;
	}

	/* ── 消息入场与生成中状态 ───────────────────────────────────── */
	.chat-msg-in {
		animation: chat-msg-in 0.28s cubic-bezier(0.22, 1, 0.36, 1) both;
	}

	@keyframes chat-msg-in {
		from {
			opacity: 0;
			transform: translateY(8px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}

	.chat-thinking {
		display: inline-flex;
		align-items: center;
		font-size: var(--chat-fs-title);
		color: rgba(128, 128, 128, 1);
	}

	/* 用渐变扫光做「文字在呼吸」，比一个转圈更接近模型在打字的感觉 */
	.chat-thinking > span:first-child {
		background: linear-gradient(
			90deg,
			currentColor 0%,
			var(--primary) 50%,
			currentColor 100%
		);
		background-size: 200% 100%;
		-webkit-background-clip: text;
		background-clip: text;
		color: transparent;
		opacity: 0.75;
		animation: chat-shimmer 2.2s linear infinite;
	}

	@keyframes chat-shimmer {
		to {
			background-position: -200% 0;
		}
	}

	.chat-thinking-dots {
		display: inline-flex;
		gap: 0.16rem;
		align-items: center;
		margin-left: 0.2rem;
	}

	.chat-thinking-dots i {
		width: 0.22rem;
		height: 0.22rem;
		border-radius: 999px;
		background: var(--primary);
		opacity: 0.35;
		animation: chat-dot 1.2s ease-in-out infinite;
	}

	.chat-thinking-dots i:nth-child(2) {
		animation-delay: 0.16s;
	}
	.chat-thinking-dots i:nth-child(3) {
		animation-delay: 0.32s;
	}

	@keyframes chat-dot {
		0%,
		60%,
		100% {
			opacity: 0.25;
			transform: translateY(0);
		}
		30% {
			opacity: 1;
			transform: translateY(-2px);
		}
	}

	/* ── 工具调用卡 ─────────────────────────────────────────────── */
	.chat-tool {
		position: relative;
		border-radius: 0.95rem;
		/* 靠明度分层，不再叠内描边：工具卡本身已经比消息底色浅一档 */
		background: color-mix(in oklch, var(--page-bg) 68%, white);
		overflow: hidden;
		/* 工具卡是一轮回答里最先冒头的东西，给它自己的入场，
		   比整块消息一起淡入更能说明「这里开始干活了」 */
		animation: chat-tool-in 0.34s cubic-bezier(0.22, 1, 0.36, 1) both;
		transition:
			box-shadow 0.3s ease,
			background 0.3s ease;
	}

	:global(:root.dark) .chat-tool {
		background: color-mix(in oklch, var(--page-bg) 86%, white);
	}

	@keyframes chat-tool-in {
		from {
			opacity: 0;
			transform: translateY(6px) scale(0.985);
		}
		to {
			opacity: 1;
			transform: none;
		}
	}

	.chat-tool-head {
		transition: background 0.2s ease;
	}

	.chat-tool-head:hover {
		background: rgba(128, 128, 128, 0.06);
	}

	/* 运行中：沿卡片上缘跑一条渐隐光带（没有长度的「不确定进度条」）。
	   只动 transform —— 和尺寸无关，浏览器能在合成层上跑完。 */
	.chat-tool.is-running {
		box-shadow: inset 0 0 0 1px
			color-mix(in oklch, var(--primary) 28%, transparent);
	}

	:global(:root.dark) .chat-tool.is-running {
		box-shadow: inset 0 0 0 1px
			color-mix(in oklch, var(--primary) 38%, transparent);
	}

	.chat-tool.is-running::before {
		content: "";
		position: absolute;
		top: 0;
		left: 0;
		z-index: 1;
		width: 38%;
		height: 2px;
		pointer-events: none;
		background: linear-gradient(
			90deg,
			transparent,
			color-mix(in oklch, var(--primary) 80%, transparent),
			transparent
		);
		animation: chat-tool-sweep 1.5s cubic-bezier(0.45, 0, 0.55, 1) infinite;
	}

	@keyframes chat-tool-sweep {
		from {
			transform: translateX(-120%);
		}
		to {
			transform: translateX(360%);
		}
	}

	.chat-tool-icon {
		position: relative;
		display: flex;
		width: 1.6rem;
		height: 1.6rem;
		flex-shrink: 0;
		align-items: center;
		justify-content: center;
		border-radius: 999px;
		background: color-mix(in oklch, var(--primary) 14%, transparent);
		color: var(--primary);
		transition:
			background 0.25s ease,
			color 0.25s ease;
	}

	/* 转圈的是里面的 svg：class 传进 Icon 组件后不归本组件的样式表管，
	   不用 :global 的话 Svelte 会把这条规则当成「没用到」直接删掉 ——
	   这正是之前那圈图标一动不动的原因。 */
	.chat-tool-icon :global(.chat-spin) {
		animation: chat-spin 1.1s linear infinite;
	}

	/* 运行中：图标外圈再套一圈向外扩散的呼吸环，节奏比转圈慢，不至于很吵 */
	.chat-tool.is-running .chat-tool-icon::after {
		content: "";
		position: absolute;
		inset: -3px;
		border-radius: 999px;
		border: 1.5px solid color-mix(in oklch, var(--primary) 45%, transparent);
		pointer-events: none;
		animation: chat-tool-ring 1.7s ease-out infinite;
	}

	@keyframes chat-tool-ring {
		0% {
			opacity: 0.9;
			transform: scale(0.82);
		}
		70%,
		100% {
			opacity: 0;
			transform: scale(1.38);
		}
	}

	/* 完成：底圈弹一下，配合图标从「转圈」换回工具图标，收尾有个交代 */
	.chat-tool-icon.is-done {
		animation: chat-tool-pop 0.42s cubic-bezier(0.34, 1.56, 0.64, 1) both;
	}

	@keyframes chat-tool-pop {
		0% {
			transform: scale(0.82);
		}
		55% {
			transform: scale(1.12);
		}
		100% {
			transform: scale(1);
		}
	}

	.chat-tool-icon.is-error {
		background: rgba(239, 68, 68, 0.12);
		color: rgb(239, 68, 68);
	}

	.chat-tool-status {
		min-width: 0;
		font-size: var(--chat-fs-meta);
		color: rgba(128, 128, 128, 1);
	}

	/* 运行中的说明文字做扫光：和「思考中」同一套语言，一眼看出还没结束 */
	.chat-tool-status.is-running {
		background: linear-gradient(
			90deg,
			rgba(128, 128, 128, 1) 0%,
			var(--primary) 45%,
			rgba(128, 128, 128, 1) 90%
		);
		background-size: 220% 100%;
		-webkit-background-clip: text;
		background-clip: text;
		color: transparent;
		animation: chat-shimmer 2.4s linear infinite;
	}

	.chat-json {
		font-size: var(--chat-fs-caption);
		line-height: 1.5;
		color: rgba(128, 128, 128, 1);
	}

	/* 图片上传时那个纯 span 的转圈（本组件的元素，走作用域内规则） */
	.chat-spin {
		animation: chat-spin 1.1s linear infinite;
	}

	@keyframes chat-spin {
		to {
			transform: rotate(360deg);
		}
	}

	.chat-jump {
		animation: chat-msg-in 0.2s ease-out both;
	}


	/* 气泡里复用站点正文排版（custom-md），但它是按整篇文章设计的，这里收一收 */
	.chat-md :global(> :first-child) {
		margin-top: 0;
	}
	.chat-md :global(> :last-child) {
		margin-bottom: 0;
	}
	.chat-md :global(p) {
		margin: 0.55em 0;
		line-height: 1.75;
	}
	.chat-md :global(h1),
	.chat-md :global(h2),
	.chat-md :global(h3),
	.chat-md :global(h4) {
		margin: 1em 0 0.45em;
		font-size: 1.05em;
		font-weight: 600;
	}
	.chat-md :global(ul),
	.chat-md :global(ol) {
		margin: 0.5em 0 0.65em;
		padding-left: 1.5em;
	}
	/* 站点对正文 ul/ol 做了 reset（列表符号被去掉），对话里必须显式加回来，
	   否则序号全丢、几行并排看起来像缩进错乱 */
	.chat-md :global(ul) {
		list-style: disc outside;
	}
	.chat-md :global(ol) {
		list-style: decimal outside;
	}
	.chat-md :global(li) {
		margin: 0.25em 0;
		padding-left: 0.15em;
	}
	.chat-md :global(li > p) {
		margin: 0.2em 0;
	}
	.chat-md :global(li::marker) {
		color: var(--primary);
	}
	/* 这里不走 expressive-code（是运行时渲染的 markdown），代码块自己给个底。
	   两个 `:not` 把围栏块排除掉：它们的外壳是 `.md-code`（下面那组规则），
	   再给里面的 pre 刷一层底就会叠色（浅色模式下实测 pre 比外壳深一档）。
	   缩进式代码块（4 个空格）不走 fence 规则，没有外壳，还得靠这条撑住。 */
	.chat-md :global(pre:not(.shiki):not(.md-code-plain)) {
		max-width: 100%;
		overflow-x: auto;
		margin: 0.75em 0;
		padding: 0.75em 0.95em;
		border-radius: 0.75rem;
		background: color-mix(in oklch, var(--page-bg) 82%, black);
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.06);
		font-size: 0.8em;
		line-height: 1.65;
	}

	:global(:root:not(.dark)) .chat-md :global(pre:not(.shiki):not(.md-code-plain)) {
		background: color-mix(in oklch, var(--page-bg) 92%, black);
		box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.06);
	}

	/* 这两种是我们自己的 pre（外壳里那个），字号行高统一在外壳上给 */
	.chat-md :global(pre.shiki),
	.chat-md :global(pre.md-code-plain) {
		max-width: 100%;
		overflow-x: auto;
		font-size: 0.8em;
		line-height: 1.65;
	}

	.chat-md :global(pre code) {
		background: none;
		padding: 0;
		color: inherit;
	}

	/* ── 代码块：语言标签 + 复制按钮 ──────────────────────────────────
	   外壳由 fence 规则拼成字符串（见 utils/code-highlight.ts 的 codeBlockHtml），
	   灰色（高亮没就绪）与彩色（shiki 已就绪）共用同一个外壳，中间只换 pre 里的内容，
	   所以颜色到位时标签和按钮不会跳位置。

	   底和圆角挂在外壳上而不是 pre 上：这样标题行与代码共用一个面，边距也归外壳管
	   —— 气泡首尾的 `.chat-md > :first-child/:last-child` 规则正好接着生效。 */
	.chat-md :global(.md-code) {
		max-width: 100%;
		margin: 0.75em 0;
		border-radius: 0.75rem;
		background: color-mix(in oklch, var(--page-bg) 82%, black);
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.06);
		overflow: hidden;
	}

	:global(:root:not(.dark)) .chat-md :global(.md-code) {
		background: color-mix(in oklch, var(--page-bg) 92%, black);
		box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.06);
	}

	/* 首尾那一条必须自己让位：上面 `.chat-md > :first-child/:last-child` 的零边距规则
	   和 `.md-code` 的 `margin: 0.75em 0` 特异度打平，谁写在后面谁赢 —— 这里再压一次，
	   否则「一条回答最后只剩一个代码块」时气泡底部会多出 11px 的空隙。 */
	.chat-md :global(.md-code:first-child) {
		margin-top: 0;
	}

	.chat-md :global(.md-code:last-child) {
		margin-bottom: 0;
	}

	/* 外壳已经是那个面了，里面的 pre 只负责滚动和排版 */
	.chat-md :global(.md-code pre) {
		margin: 0;
		padding: 0 0.95em 0.7em;
		border-radius: 0;
		background: none;
		box-shadow: none;
		/* 代码块的 `.line` 是 span，站点的行号样式会给它加 ::before；对话里不要行号 */
		tab-size: 2;
	}

	.chat-md :global(.md-code-head) {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		padding: 0.3rem 0.35rem 0.3rem 0.75rem;
	}

	.chat-md :global(.md-code-lang) {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-family:
			"JetBrains Mono Variable", ui-monospace, SFMono-Regular, Menlo, Monaco,
			Consolas, monospace;
		font-size: var(--chat-fs-caption);
		letter-spacing: 0.02em;
		color: rgba(255, 255, 255, 0.4);
		user-select: none;
	}

	:global(:root:not(.dark)) .chat-md :global(.md-code-lang) {
		color: rgba(0, 0, 0, 0.4);
	}

	/* 复制按钮：h-6 w-6 太小，触屏按不准；32px 起步（和 MessageActions 的口径一致） */
	.chat-md :global(.md-code-copy) {
		position: relative;
		display: flex;
		flex: none;
		align-items: center;
		justify-content: center;
		width: 1.75rem;
		height: 1.75rem;
		border-radius: 0.5rem;
		color: rgba(255, 255, 255, 0.5);
		background: transparent;
		cursor: pointer;
		transition:
			background 0.15s ease,
			color 0.15s ease,
			opacity 0.15s ease;
	}

	:global(:root:not(.dark)) .chat-md :global(.md-code-copy) {
		color: rgba(0, 0, 0, 0.42);
	}

	.chat-md :global(.md-code-copy:hover) {
		background: rgba(255, 255, 255, 0.1);
		color: rgba(255, 255, 255, 0.85);
	}

	:global(:root:not(.dark)) .chat-md :global(.md-code-copy:hover) {
		background: rgba(0, 0, 0, 0.07);
		color: rgba(0, 0, 0, 0.72);
	}

	.chat-md :global(.md-code-copy:active) {
		transform: scale(0.92);
	}

	/* 有指针设备才做「平时半透明、指上去才实」；触屏一律常亮，否则根本找不到按钮 */
	@media (hover: hover) and (pointer: fine) {
		.chat-md :global(.md-code-copy) {
			opacity: 0.6;
		}
		.chat-md :global(.md-code:hover .md-code-copy),
		.chat-md :global(.md-code-copy:focus-visible) {
			opacity: 1;
		}
	}

	.chat-md :global(.md-code-icon) {
		width: 0.95rem;
		height: 0.95rem;
	}

	/* 复制成功的两态：对勾常驻 1 秒，失败给一次红色抖动（失败态在 .md-code-copy 上另写） */
	.chat-md :global(.md-code-icon-done) {
		display: none;
	}

	.chat-md :global(.md-code-copy.is-copied) {
		color: var(--primary);
	}

	.chat-md :global(.md-code-copy.is-copied .md-code-icon-copy) {
		display: none;
	}

	.chat-md :global(.md-code-copy.is-copied .md-code-icon-done) {
		display: block;
	}

	.chat-md :global(.md-code-copy.is-failed) {
		color: rgb(248 113 113);
	}

	/* ── 语法高亮配色 ──────────────────────────────────────────────────
	   shiki 的 `defaultColor: false` 双主题输出不给颜色，只把两套色写进
	   `--shiki-light` / `--shiki-dark`。站点暗色是 `<html class="dark">`（见 setting-utils），
	   不是 `data-theme`（那是 expressive-code 的主题名），所以这里按 `.dark` 挑。 */
	.chat-md :global(.shiki span) {
		color: var(--shiki-light);
	}

	:global(:root.dark) .chat-md :global(.shiki span) {
		color: var(--shiki-dark);
	}

	/* 纯文本回退（没有语言标记 / 未知语言 / 高亮还没就绪）的底色沿用同一套 */
	.chat-md :global(.md-code pre.md-code-plain) {
		color: inherit;
	}

	/* 站点样式给 `.custom-md code span.line` 挂了行号（expressive-code 用），
	   shiki 出来的每一行也正好是 `span.line` —— 不清掉就会凭空多出一列行号。
	   本条要求「不加行号」，所以这里显式压掉（含它给的 `mr-4 w-4` 占位）。 */
	.chat-md :global(.md-code span.line)::before {
		content: none;
		display: none;
	}
	.chat-md :global(code) {
		word-break: break-word;
	}
	/* 站点给正文 a 加了 p-1 -m-1 的点击热区，气泡里会把行距顶开 */
	.chat-md :global(a) {
		padding: 0;
		margin: 0;
	}
	.chat-md :global(blockquote) {
		margin: 0.7em 0;
		padding-left: 0.9em;
	}
	/* 表格的边框和排版统一由 .custom-md 出（见 markdown.css），这里只留滚动：
	   滚动容器必须是 table 外面的 .table-wrap，给 table 自己加 display:block
	   会让表头线断在最后一列、thead 与 tbody 的列也对不上。 */
	.chat-md :global(.table-wrap) {
		max-width: 100%;
		overflow-x: auto;
	}
	.chat-md :global(table) {
		font-size: 0.92em;
	}
	/* 公式：display 块自己横向滚（Layout 给 .katex-display 挂的 OverlayScrollbars 只在首屏跑，
	   流进来的消息赶不上），别把气泡撑破；写崩的公式按普通文本折行，红字留给 KaTeX 自己刷 */
	.chat-md :global(.katex-display) {
		margin: 0.6em 0;
		overflow-x: auto;
		overflow-y: hidden;
		padding: 0.1em 0;
	}
	.chat-md :global(.katex-error) {
		word-break: break-word;
	}
	/* 插件给报错公式写的是内联 color:#cc0000，暗色下压到近黑背景上对比度只有 2.5:1，
	   换成亮一点的同一色相（要 !important 才压得过内联样式）；亮色保持插件原色 */
	:global(:root.dark) .chat-md :global(.katex-error) {
		color: #ff9b9b !important;
	}

	@media (max-height: 720px) {
		.chat-empty {
			padding-top: 0.5rem;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.chat-mic,
		.chat-mic-pulse,
		.chat-msg-in,
		.chat-thinking > span:first-child,
		.chat-thinking-dots i,
		.chat-spin,
		.chat-jump,
		.chat-suggestion,
		.chat-tool,
		.chat-tool-icon.is-done,
		.chat-followups,
		.chat-usage-toggle,
		.chat-column {
			animation: none !important;
			transition: none !important;
			transform: none !important;
		}
		/* 装饰性的两处直接不显示：运行中那圈扩张环和上缘光带静态摆着只会显得脏 */
		.chat-tool.is-running::before,
		.chat-tool.is-running .chat-tool-icon::after {
			animation: none !important;
			opacity: 0;
		}
		/* 录音中那圈脉冲是纯装饰：静态留着只会显示成一个多余的外环 */
		.chat-mic-pulse {
			display: none;
		}
		.chat-msg-in {
			opacity: 1;
		}
		/* 关掉动效后扫光文字会是全透明，退回普通灰字 */
		.chat-tool-status.is-running {
			background: none;
			-webkit-background-clip: border-box;
			background-clip: border-box;
			color: rgba(128, 128, 128, 1);
			animation: none;
		}
	}
</style>
