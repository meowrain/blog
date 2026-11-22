<script lang="ts">
import Icon from "@iconify/svelte";
import {
	type ConversationMeta,
	MAX_CONVERSATIONS,
	deriveTitle,
	parseHistoryMessages,
	removeConversation,
	renameConversation,
	touchConversation,
	upsertConversation,
} from "@utils/chat-core";
import MarkdownIt from "markdown-it";
import { tick } from "svelte";
import { slide } from "svelte/transition";
import ChatHistory from "./ChatHistory.svelte";
import ChatOrb from "./ChatOrb.svelte";
import ChatPostCards from "./ChatPostCards.svelte";
import RadioCard from "./RadioCard.svelte";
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
 * 图片：粘贴 / 拖拽 / 选择 → 客户端压到最长边 1024 的 JPEG → POST /api/chat-image/upload
 * 由服务端代理上传图床（token 不下发浏览器）→ 消息里只留 URL，agent 那边再抓回来内联成 base64。
 */

type ToolPart = {
	kind: "tool";
	id: string;
	name: string;
	args: string;
	status: "running" | "done" | "error";
	summary?: string;
	content?: string;
};
type TextPart = { kind: "text"; content: string };
type Part = TextPart | ToolPart;
type Notice = { id: string; level: "info" | "warn"; message: string };
/** 生成中也能继续发：先进队列，等当前这一轮收尾再按顺序发 */
type QueuedMsg = { id: string; content: string; images: string[] };
type Msg =
	| { role: "user"; content: string; images?: string[]; failed?: boolean }
	| { role: "assistant"; parts: Part[] };

/** 一条待发送 / 已上传的图片 */
type Attachment = {
	id: string;
	/** 本地预览图（objectURL），上传完成后也用它渲染气泡，省一次请求 */
	preview: string;
	/** 图床直链；上传中为空 */
	url: string;
	status: "uploading" | "done" | "error";
	error?: string;
};

const convKey = "eo_chat_conversation_id";
const listKey = "eo_chat_conversations";

/** 单张原图上限、单条消息图片数上限、压缩后最长边与质量 */
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_IMAGES_PER_MSG = 3;
const MAX_IMAGE_EDGE = 1024;
const JPEG_QUALITY = 0.85;
const ACCEPTED_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

/** 工具名 → 界面上说人话的标签 */
const TOOL_LABELS: Record<string, string> = {
	web_search: "联网搜索",
	search: "站内找文章",
	radio_tracks: "找歌",
	radio_play: "生成电台",
};

const TOOL_RUNNING_TEXT: Record<string, string> = {
	web_search: "正在联网搜索…",
	search: "正在翻站内文章…",
	radio_tracks: "正在找歌…",
	radio_play: "正在整理播放卡…",
};

const TOOL_ICONS: Record<string, string> = {
	web_search: "material-symbols:travel-explore-rounded",
	search: "material-symbols:menu-book-outline-rounded",
	radio_tracks: "material-symbols:library-music-outline-rounded",
	radio_play: "material-symbols:radio-rounded",
};

/** 空态的建议：图标 + 一句话，点一下直接发 */
const SUGGESTIONS = [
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
		icon: "material-symbols:code-rounded",
		text: "把我丢过来的正则翻译成人话",
	},
];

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

const md = new MarkdownIt({ breaks: true, linkify: true });
// 正文里的外链一律新窗口打开（站内相对链接照旧）
const defaultLinkOpen =
	md.renderer.rules.link_open ??
	((tokens, idx, options, _env, self) =>
		self.renderToken(tokens, idx, options));
md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
	const href = tokens[idx].attrGet("href") ?? "";
	if (/^https?:\/\//i.test(href)) {
		tokens[idx].attrSet("target", "_blank");
		tokens[idx].attrSet("rel", "noopener noreferrer");
	}
	return defaultLinkOpen(tokens, idx, options, env, self);
};

let msgs = $state<Msg[]>([]);
let input = $state("");
let streaming = $state(false);
let error = $state("");
let restoring = $state(false);
let listEl = $state<HTMLDivElement | null>(null);
let inputEl = $state<HTMLTextAreaElement | null>(null);
let fileEl = $state<HTMLInputElement | null>(null);
let abortCtl: AbortController | null = null;

let conversations = $state<ConversationMeta[]>([]);
/** 当前会话 id 的反应式副本（localStorage 本身不触发更新） */
let currentId = $state("");
/**
 * 会话列表：桌面端是常驻侧栏，窄屏是抽屉。
 * 组件是 client:only 的，初始化时就能问 matchMedia —— 不要先写 true 再在 $effect 里改，
 * 那样手机端会先闪一下抽屉再收回去。
 */
let historyOpen = $state(
	typeof window !== "undefined" &&
		window.matchMedia("(min-width: 1280px)").matches,
);
let attachments = $state<Attachment[]>([]);
/** 等上一轮答完再发的消息（生成中按 Enter 就进这里） */
let queue = $state<QueuedMsg[]>([]);
let notices = $state<Notice[]>([]);
let uploading = $state(false);
let dragging = $state(false);
/** 当前会话是否已经写过标题（写过就不再被后续消息覆盖） */
let titledFor = $state("");
/** 展开查看返回内容的工具片段，key 是「消息下标-片段下标」 */
let expandedTools = $state<Record<string, boolean>>({});
/** 用户是不是停在底部；往上翻历史时不要把他硬拽回来 */
let stickToBottom = $state(true);

/**
 * 回灌 /assistant 的历史必须是「user/assistant 文字」且末尾只有一个 user；工具片段不进行历史。
 * images 只在最后一轮有意义（服务端也只读最新一轮的图）。
 */
const mirror: {
	role: "user" | "assistant";
	content: string;
	images?: string[];
}[] = [];

function turnText(parts: Part[]): string {
	return parts
		.filter((p): p is TextPart => p.kind === "text")
		.map((p) => p.content)
		.join("");
}

function lastAssistant(): Extract<Msg, { role: "assistant" }> | undefined {
	const last = msgs[msgs.length - 1];
	return last && last.role === "assistant" ? last : undefined;
}

function appendText(piece: string) {
	const turn = lastAssistant();
	if (!turn) return;
	const last = turn.parts[turn.parts.length - 1];
	if (last?.kind === "text") last.content += piece;
	else turn.parts.push({ kind: "text", content: piece });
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

// ── 图片：选择 / 粘贴 / 拖拽 → 压缩 → 代理上传 ────────────────────────────

function pushNotice(level: Notice["level"], message: string) {
	const id = crypto.randomUUID();
	notices = [...notices, { id, level, message }];
	// 同时最多挂 3 条，旧的自动退场
	if (notices.length > 3) notices = notices.slice(notices.length - 3);
}

function dropNotice(id: string) {
	notices = notices.filter((n) => n.id !== id);
}

/** 压缩到最长边 1024 的 JPEG；环境不支持 createImageBitmap 时原样退回（由服务端再校验） */
async function compressImage(file: File): Promise<Blob> {
	// GIF 不走 canvas：重编码只剩第一帧，动图就没了；反正它也压不小
	if (file.type === "image/gif") return file;
	if (
		typeof createImageBitmap !== "function" ||
		typeof OffscreenCanvas !== "function"
	)
		return file;
	try {
		const bitmap = await createImageBitmap(file);
		const scale = Math.min(
			1,
			MAX_IMAGE_EDGE / Math.max(bitmap.width, bitmap.height),
		);
		const width = Math.max(1, Math.round(bitmap.width * scale));
		const height = Math.max(1, Math.round(bitmap.height * scale));
		const canvas = new OffscreenCanvas(width, height);
		const ctx = canvas.getContext("2d");
		if (!ctx) return file;
		// JPEG 没有透明通道，先铺白底，否则 png 的透明区域会变黑
		ctx.fillStyle = "#ffffff";
		ctx.fillRect(0, 0, width, height);
		ctx.drawImage(bitmap, 0, 0, width, height);
		bitmap.close?.();
		const blob = await canvas.convertToBlob({
			type: "image/jpeg",
			quality: JPEG_QUALITY,
		});
		return blob.size && blob.size < file.size ? blob : file;
	} catch {
		return file;
	}
}

async function uploadOne(attachment: Attachment, blob: Blob) {
	uploading = true;
	try {
		const form = new FormData();
		const ext = blob.type === "image/gif" ? "gif" : "jpg";
		form.append("image", blob, `chat-${Date.now()}.${ext}`);
		const resp = await fetch("/api/chat-image/upload", {
			method: "POST",
			body: form,
		});
		const data = await resp.json().catch(() => null);
		if (!resp.ok || !data?.url) {
			throw new Error(data?.error || `上传失败（HTTP ${resp.status}）`);
		}
		// $state 里存的是原始对象，直接改字段不会触发更新，必须整体换掉数组
		attachments = attachments.map((a) =>
			a.id === attachment.id
				? { ...a, url: String(data.url), status: "done" as const }
				: a,
		);
	} catch (e) {
		const message = (e as Error).message || "上传失败";
		attachments = attachments.map((a) =>
			a.id === attachment.id
				? { ...a, status: "error" as const, error: message }
				: a,
		);
		pushNotice("warn", `图片上传失败：${message}`);
	} finally {
		uploading = attachments.some((a) => a.status === "uploading");
	}
}

async function addFiles(files: File[] | FileList) {
	const list = Array.from(files ?? []);
	if (!list.length) return;
	const room = MAX_IMAGES_PER_MSG - attachments.length;
	if (room <= 0) {
		pushNotice("warn", `一条消息最多 ${MAX_IMAGES_PER_MSG} 张图片。`);
		return;
	}
	const accepted: File[] = [];
	for (const file of list.slice(0, room)) {
		if (!ACCEPTED_TYPES.includes(file.type)) {
			pushNotice(
				"warn",
				`不支持这个格式：${file.name || file.type || "未知"}（只收 png / jpeg / webp / gif）。`,
			);
			continue;
		}
		if (file.size > MAX_IMAGE_BYTES) {
			pushNotice("warn", `${file.name || "这张图"} 超过 5MB，压缩后再试。`);
			continue;
		}
		accepted.push(file);
	}
	if (list.length > room)
		pushNotice(
			"warn",
			`一条消息最多 ${MAX_IMAGES_PER_MSG} 张图片，多出的没加进来。`,
		);

	for (const file of accepted) {
		const attachment: Attachment = {
			id: crypto.randomUUID(),
			preview: URL.createObjectURL(file),
			url: "",
			status: "uploading",
		};
		attachments = [...attachments, attachment];
		void compressImage(file).then((blob) => uploadOne(attachment, blob));
	}
	uploading = attachments.some((a) => a.status === "uploading");
}

function removeAttachment(id: string) {
	const target = attachments.find((a) => a.id === id);
	if (target?.preview.startsWith("blob:")) URL.revokeObjectURL(target.preview);
	attachments = attachments.filter((a) => a.id !== id);
	uploading = attachments.some((a) => a.status === "uploading");
}

function clearAttachments() {
	for (const a of attachments)
		if (a.preview.startsWith("blob:")) URL.revokeObjectURL(a.preview);
	attachments = [];
	uploading = false;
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
	if (title) titledFor = id;
}

function selectConversation(id: string) {
	// 列表最上面的「新对话」传空串过来
	if (!id) {
		newChat();
		return;
	}
	if (streaming || restoring || id === currentId) {
		return;
	}
	if (abortCtl) void stop();
	queue = [];
	mirror.length = 0;
	msgs = [];
	notices = [];
	error = "";
	expandedTools = {};
	clearAttachments();
	stickToBottom = true;
	localStorage.setItem(convKey, id);
	currentId = id;
	writeIndex(touchConversation(conversations, id));
	void restore();
	// 窄屏上抽屉收起来，把位置让给正文；桌面端侧栏常驻，不动它
	if (!window.matchMedia("(min-width: 1280px)").matches) historyOpen = false;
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
	// 正在流的这一轮还没 append 完，先清服务端再落库就成了「越清越多」，直接拒绝
	if (streaming || restoring) {
		pushNotice("info", "正在回答，先点「停止」再清空。");
		return false;
	}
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
	}

	// 标题是从首条用户消息推出来的，消息清掉了它就名不副实了 —— 一并回到「新对话」。
	// 手工改过的标题同样会丢，但清空本来就是「这段对话从头再来」的意思。
	// 不动 updatedAt：清空一条旧会话不该把它顶到列表最上面（那是「最近聊过」的排序）。
	writeIndex(renameConversation(conversations, id, "新对话"));
	if (id === currentId) {
		queue = [];
		msgs = [];
		mirror.length = 0;
		notices = [];
		error = "";
		expandedTools = {};
		clearAttachments();
	}
	pushNotice("info", "已清空这条会话的消息。");
	return true;
}

async function removeCurrent(id: string) {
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
		writeIndex(removeConversation(conversations, id));
		pushNotice(
			"warn",
			`服务端删除失败（${(e as Error).message}），已从列表隐藏。`,
		);
		if (id === currentId) newChat();
		return;
	}
	writeIndex(removeConversation(conversations, id));
	if (id === currentId) newChat();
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
	if (!listEl) return;
	if (!force && !stickToBottom) return;
	listEl.scrollTo({ top: listEl.scrollHeight, behavior: "smooth" });
	stickToBottom = true;
}

function onListScroll() {
	stickToBottom = nearBottom();
}

async function post(question: string, images: string[] = []) {
	const conversationId = getOrCreateConversationId();
	error = "";
	streaming = true;
	stickToBottom = true;
	// 标题在真正开跑时写：排队里的消息也会走到这里，索引不会漏
	if (!msgs.length) rememberCurrent(deriveTitle(question || "（图片）"));
	else rememberCurrent();
	msgs = [
		...msgs,
		{ role: "user", content: question, ...(images.length ? { images } : {}) },
		{ role: "assistant", parts: [] },
	];
	mirror.push({
		role: "user",
		content: question,
		...(images.length ? { images } : {}),
	});
	abortCtl = new AbortController();
	let sawDone = false;

	try {
		const resp = await fetch("/assistant", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"makers-conversation-id": conversationId,
			},
			body: JSON.stringify({
				messages: [...mirror],
				query: question || "（图片）",
				// 电台串词要用当地时间的兜底：位置查不到时按访客自己的时区算几点
				timezone:
					typeof Intl !== "undefined"
						? Intl.DateTimeFormat().resolvedOptions().timeZone
						: undefined,
			}),
			signal: abortCtl.signal,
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
				const turn = lastAssistant();
				if (!turn) continue;
				if (ev.type === "ai_response") {
					appendText(ev.content ?? "");
					void scrollToBottom();
				} else if (ev.type === "tool_call") {
					turn.parts.push({
						kind: "tool",
						id: String(ev.id ?? turn.parts.length),
						name: String(ev.name ?? "tool"),
						args: String(ev.arguments ?? ""),
						status: "running",
					});
					void scrollToBottom();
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
					void scrollToBottom();
				} else if (ev.type === "notice") {
					pushNotice(
						ev.level === "warn" ? "warn" : "info",
						String(ev.message ?? ""),
					);
				} else if (ev.type === "error_message") {
					throw new Error(ev.content ?? "未知错误");
				}
				// ping / usage 静默忽略
			}
		}

		if (!sawDone && !abortCtl.signal.aborted)
			throw new Error("连接中断，请重试");

		const turn = lastAssistant();
		const text = turn ? turnText(turn.parts).trim() : "";
		if (text) mirror.push({ role: "assistant", content: text });
		else if (turn)
			turn.parts.push({
				kind: "text",
				content: "（这次没有回答，换个说法再问问？）",
			});
	} catch (e) {
		const err = e as Error;
		if (err.name === "AbortError") {
			const turn = lastAssistant();
			const text = turn ? turnText(turn.parts).trim() : "";
			if (text) mirror.push({ role: "assistant", content: text });
			return;
		}
		error = err.message;
		msgs = msgs.map((m) => (m.role === "user" ? { ...m, failed: true } : m));
		mirror.length = 0;
		// 这一轮已经失败，队列里的消息继续发只会连着失败：清掉，让用户看着错误决定。
		// 服务端报的错（500 / 超时）往往只影响那一轮，这里宁可保守地不自动重试。
		if (queue.length) {
			queue = [];
			error = `${err.message}（排队中的消息已取消）`;
		}
		// 失败那轮的图片还挂在本地，放回输入区让用户自己决定重发还是删掉
		const lastUser = [...msgs].reverse().find((m) => m.role === "user");
		if (lastUser?.role === "user" && lastUser.images?.length) {
			attachments = lastUser.images.map((url) => ({
				id: crypto.randomUUID(),
				preview: url,
				url,
				status: "done" as const,
			}));
		}
	} finally {
		streaming = false;
		abortCtl = null;
		autoGrow();
		void scrollToBottom();
		// 生成期间排队的消息，等这一轮收尾后按顺序接着发
		void flushQueue();
	}
}

/** 把队首发出去；post 的 finally 会再调回来，形成「一轮接一轮」的链 */
async function flushQueue() {
	if (streaming || restoring || !queue.length) return;
	const next = queue[0];
	queue = queue.slice(1);
	await post(next.content, next.images);
}

function enqueue(q: string, images: string[]) {
	queue = [...queue, { id: crypto.randomUUID(), content: q, images }];
}

function dequeue(id: string) {
	queue = queue.filter((m) => m.id !== id);
}

function submit() {
	if (restoring) return;
	// 上传没完成的图先别发（排队时同理，不然排进去的是一张空图）
	if (uploading || attachments.some((a) => a.status === "uploading")) return;
	const q = input.trim();
	const uploaded = attachments
		.filter((a) => a.status === "done" && a.url)
		.map((a) => a.url);
	if (!q && !uploaded.length) return;

	input = "";
	clearAttachments();
	autoGrow();

	// 正在生成：不打断当前回答，收进队列等它说完
	if (streaming) {
		enqueue(q, uploaded);
		return;
	}
	// 生成中也可能被其它入口（队列 / 建议）绕过来，统一在这一层兜底
	if (queue.length) enqueue(q, uploaded);
	else void post(q, uploaded);
}

async function stop() {
	const controller = abortCtl;
	if (!controller) return;
	// 「停止」是彻底停：排队里的消息也一并作废，否则刚停就又自己跑起来了
	if (queue.length) {
		queue = [];
		pushNotice("info", "已停止生成，排队中的消息也一并取消了。");
	}
	const conversationId = getOrCreateConversationId();
	// 先断本地读取再通知服务端：上游被 abort 后会直接关流，
	// 等到那时才断的话，「没收到 [DONE] 的结束」会被当成连接中断而报错。
	controller.abort();
	await fetch("/stop", {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			"makers-conversation-id": conversationId,
		},
		body: JSON.stringify({ conversation_id: conversationId }),
	}).catch(() => {});
}

function newChat() {
	if (streaming) void stop();
	// 先把当前会话写回索引，再换 id —— 否则旧消息就成了没人认领的孤儿
	rememberCurrent();
	currentId = rotateConversationId();
	queue = [];
	msgs = [];
	mirror.length = 0;
	notices = [];
	error = "";
	expandedTools = {};
	clearAttachments();
	stickToBottom = true;
	void tick().then(() => inputEl?.focus());
}

async function restore() {
	restoring = true;
	const conversationId = getOrCreateConversationId();
	try {
		const resp = await fetch("/history", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"makers-conversation-id": conversationId,
			},
			body: JSON.stringify({ conversation_id: conversationId, limit: 50 }),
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
		if (msgs.length || streaming) return; // 期间用户已经开口了就不覆盖
		msgs = restored;
		mirror.push(
			...restored.map((m) =>
				m.role === "user"
					? { role: "user" as const, content: m.content }
					: { role: "assistant" as const, content: turnText(m.parts) },
			),
		);
		// 旧数据迁移过来的占位标题，回放成功后用首条用户消息回填
		const entry = conversations.find((c) => c.id === conversationId);
		const firstUser = turns.find((t) => t.role === "user");
		if (entry && entry.title === "之前的对话" && firstUser) {
			writeIndex(
				renameConversation(
					conversations,
					conversationId,
					deriveTitle(firstUser.content, "之前的对话"),
				),
			);
		} else if (entry) {
			writeIndex(touchConversation(conversations, conversationId));
		}
		void scrollToBottom(true);
	} catch {
		// /history 不可用时静默，不影响新对话
	} finally {
		restoring = false;
	}
}

/** 输入框跟着内容长高，最多到 10rem */
function autoGrow() {
	if (!inputEl) return;
	inputEl.style.height = "auto";
	inputEl.style.height = `${Math.min(inputEl.scrollHeight, 160)}px`;
}

/** 当前会话标题（索引里没有就是「新对话」） */
let currentTitle = $derived(
	conversations.find((c) => c.id === currentId)?.title ?? "新对话",
);

let canSend = $derived(
	!uploading &&
		!attachments.some((a) => a.status === "uploading") &&
		!!(input.trim() || attachments.some((a) => a.status === "done")),
);

function toggleTool(key: string) {
	expandedTools = { ...expandedTools, [key]: !expandedTools[key] };
}

$effect(() => {
	currentId = getOrCreateConversationId();
	conversations = migrateLegacy();
	void restore();
	void tick().then(() => inputEl?.focus());
});

// 别的标签页改了列表，这里的列表跟着走（localStorage 的 storage 事件只在其它标签页触发）
$effect(() => {
	function onStorage(e: StorageEvent) {
		if (e.key === listKey) {
			conversations = readIndex();
		} else if (
			e.key === convKey &&
			e.newValue &&
			e.newValue !== currentId &&
			!streaming
		) {
			currentId = e.newValue;
			queue = [];
			msgs = [];
			mirror.length = 0;
			void restore();
		}
	}
	window.addEventListener("storage", onStorage);
	return () => window.removeEventListener("storage", onStorage);
});
</script>

<!-- 输入区复用在两处：空态居中一份，有对话之后沉到底部一份 -->
{#snippet composer()}
	<div class="chat-composer">
		{#if attachments.length}
			<div class="flex flex-wrap gap-2 px-3 pt-3">
				{#each attachments as a (a.id)}
					<div class="relative h-14 w-14 overflow-hidden rounded-xl border border-black/10 dark:border-white/15">
						<img src={a.preview} alt="待发送的图片" class="h-full w-full object-cover" />
						{#if a.status === "uploading"}
							<div class="absolute inset-0 flex items-center justify-center bg-black/45">
								<span class="chat-spin h-3.5 w-3.5 rounded-full border-2 border-white/35 border-t-white"></span>
							</div>
						{:else if a.status === "error"}
							<div class="absolute inset-0 flex items-center justify-center bg-red-600/70 text-[0.55rem] text-white" title={a.error}>
								失败
							</div>
						{/if}
						<button
							class="absolute right-0 top-0 flex h-4 w-4 items-center justify-center rounded-bl-lg bg-black/55 text-white transition hover:bg-black/75"
							aria-label="移除图片"
							onclick={() => removeAttachment(a.id)}
						>
							<Icon icon="material-symbols:close-rounded" class="text-[0.7rem]" />
						</button>
					</div>
				{/each}
			</div>
		{/if}

		<div class="flex items-end gap-1.5 p-2">
			<input
				bind:this={fileEl}
				type="file"
				accept="image/png,image/jpeg,image/webp,image/gif"
				multiple
				class="hidden"
				onchange={onFilePick}
			/>
			<button
				class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-black/45 transition hover:bg-black/[0.06] hover:text-[var(--primary)] disabled:opacity-35 dark:text-white/45 dark:hover:bg-white/10"
				title="添加图片（也可以直接粘贴或拖进来）"
				aria-label="添加图片"
				disabled={attachments.length >= MAX_IMAGES_PER_MSG}
				onclick={() => fileEl?.click()}
			>
				<Icon icon="material-symbols:add-photo-alternate-outline-rounded" class="text-[1.25rem]" />
			</button>

			<textarea
				bind:this={inputEl}
				id="chat-page-input"
				name="chat-message"
				rows="1"
				class="chat-input max-h-40 min-h-9 min-w-0 flex-1 resize-none bg-transparent px-1 py-2 text-[0.92rem] leading-relaxed text-90 outline-none placeholder:text-black/35 dark:placeholder:text-white/35"
				bind:value={input}
				placeholder={streaming
					? "先把下一条写下来，答完自动发（Enter 排队）"
					: "问点什么…"}
				oninput={autoGrow}
				onpaste={onPaste}
				onkeydown={(e) => {
					if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
						e.preventDefault();
						submit();
					}
				}}
			></textarea>

			{#if streaming}
				<button
					class="flex h-9 shrink-0 items-center gap-1 rounded-full bg-[var(--primary)]/12 px-3 text-[0.78rem] font-medium text-[var(--primary)] transition hover:bg-[var(--primary)]/20 disabled:opacity-40"
					disabled={!canSend}
					title="先排队，等这一轮答完自动发送"
					onclick={submit}
				>
					<Icon icon="material-symbols:schedule-send-rounded" class="text-[1rem]" />
					排队
				</button>
				<button
					class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-red-500/10 text-red-500 transition hover:bg-red-500/20"
					title="停止生成"
					aria-label="停止生成"
					onclick={stop}
				>
					<Icon icon="material-symbols:stop-rounded" class="text-[1.15rem]" />
				</button>
			{:else}
				<button
					class="chat-send flex h-9 w-9 shrink-0 items-center justify-center rounded-full disabled:opacity-35"
					disabled={!canSend}
					title="发送（Enter）"
					aria-label="发送"
					onclick={submit}
				>
					<Icon icon="material-symbols:arrow-upward-rounded" class="text-[1.2rem]" />
				</button>
			{/if}
		</div>
	</div>
{/snippet}

<div class="chat-shell relative flex h-[calc(100dvh-13rem)] min-h-[30rem] overflow-hidden rounded-[1.5rem]">
	<ChatHistory
		inline
		open={historyOpen}
		{conversations}
		{currentId}
		busy={streaming || restoring}
		select={selectConversation}
		rename={renameCurrent}
		clear={clearCurrent}
		remove={removeCurrent}
		close={() => (historyOpen = false)}
	/>

	<div class="relative flex min-w-0 flex-1 flex-col">
		<!-- 顶栏：标题 + 能力说明 + 操作 -->
		<header class="flex h-14 shrink-0 items-center gap-2 px-3 sm:px-4">
			<button
				class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-black/45 transition hover:bg-black/[0.06] hover:text-black/75 dark:text-white/45 dark:hover:bg-white/10 dark:hover:text-white/85 xl:hidden"
				aria-label="会话列表"
				title="会话列表"
				onclick={() => (historyOpen = true)}
			>
				<Icon icon="material-symbols:left-panel-open-outline-rounded" class="text-[1.15rem]" />
			</button>
			<!-- 桌面端把侧栏收起来之后，这里得留一个重新打开的入口 -->
			{#if !historyOpen}
				<button
					class="hidden h-8 w-8 shrink-0 items-center justify-center rounded-full text-black/45 transition hover:bg-black/[0.06] hover:text-black/75 dark:text-white/45 dark:hover:bg-white/10 dark:hover:text-white/85 xl:flex"
					aria-label="展开会话列表"
					title="展开会话列表"
					onclick={() => (historyOpen = true)}
				>
					<Icon icon="material-symbols:left-panel-open-outline-rounded" class="text-[1.15rem]" />
				</button>
			{/if}

			<!-- 侧栏展开时它已经写着会话标题，这里让位；收起来之后顶栏补回来 -->
			<div class="min-w-0 flex-1">
				<h2 class="truncate text-[0.9rem] font-medium text-90">{currentTitle}</h2>
				<p class="truncate text-[0.68rem] text-black/40 dark:text-white/40">
					联网搜 · 翻站内文章 · 看图回答
				</p>
			</div>

			<button
				class="flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-black/[0.05] px-3 text-[0.75rem] font-medium text-black/65 transition hover:bg-black/[0.09] disabled:opacity-40 dark:bg-white/[0.08] dark:text-white/65 dark:hover:bg-white/[0.14]"
				title="清空这条会话的消息，保留会话本身"
				aria-label="清空会话消息"
				disabled={streaming || restoring || !msgs.length}
				onclick={() => void clearCurrent(currentId)}
			>
				<Icon icon="material-symbols:delete-sweep-outline-rounded" class="text-[1.05rem]" />
				清空
			</button>

			<button
				class="flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-black/[0.05] px-3 text-[0.75rem] font-medium text-black/65 transition hover:bg-black/[0.09] disabled:opacity-40 dark:bg-white/[0.08] dark:text-white/65 dark:hover:bg-white/[0.14]"
				title="开始一段新对话"
				disabled={streaming}
				onclick={newChat}
			>
				<Icon icon="material-symbols:add-rounded" class="text-[1.05rem]" />
				新对话
			</button>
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
					<Icon icon="material-symbols:add-photo-alternate-outline-rounded" class="text-[1.8rem]" />
					松手，把图片加进这条消息
				</div>
			{/if}

			<div
				bind:this={listEl}
				onscroll={onListScroll}
				class="chat-list min-h-0 flex-1 overflow-y-auto"
			>
				<div
					class="mx-auto flex min-h-full w-full max-w-[47rem] flex-col px-4 pb-6 pt-2 sm:px-6"
				>
					{#each notices as notice (notice.id)}
						<div
							class="chat-msg-in mb-2.5 flex items-start gap-2 rounded-2xl px-3 py-2 text-[0.72rem] {notice.level === 'warn'
								? 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
								: 'bg-black/[0.04] text-black/55 dark:bg-white/[0.06] dark:text-white/60'}"
						>
							<Icon
								icon={notice.level === "warn" ? "material-symbols:warning-outline-rounded" : "material-symbols:info-outline-rounded"}
								class="mt-px shrink-0 text-[0.95rem]"
							/>
							<span class="min-w-0 flex-1 leading-relaxed">{notice.message}</span>
							<button class="shrink-0 opacity-50 transition hover:opacity-100" aria-label="关闭提示" onclick={() => dropNotice(notice.id)}>
								<Icon icon="material-symbols:close-rounded" class="text-[0.9rem]" />
							</button>
						</div>
					{/each}

					{#if !msgs.length}
						<!-- 空态：一进来先看到助手本身，然后是输入框 -->
						<div class="chat-empty mx-auto my-auto flex w-full max-w-[38rem] flex-col items-center pb-2 pt-6 text-center sm:pt-12">
							<ChatOrb size="lg" />
							<h1 class="mt-6 text-[1.65rem] font-medium tracking-tight text-90 sm:text-[1.9rem]">
								{#if restoring}
									正在恢复上次的对话…
								{:else}
									今天想聊点什么？
								{/if}
							</h1>
							<p class="mt-2 max-w-[26rem] text-[0.82rem] leading-relaxed text-black/45 dark:text-white/45">
								技术问题、概念解释、写段代码都行。涉及事实和时效的问题我会先查再答，
								也可以直接贴张图让我看图说话。
							</p>

							<div class="mt-6 w-full">
								{@render composer()}
							</div>

							<div class="mt-5 flex w-full flex-col items-start">
								{#each SUGGESTIONS as s}
									<button
										class="chat-suggestion flex w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-[0.82rem] text-black/60 transition hover:bg-black/[0.04] hover:text-90 dark:text-white/60 dark:hover:bg-white/[0.06]"
										onclick={() => {
											// 输入框里已经有字就别覆盖，直接把建议排进队列
											if (input.trim()) enqueue(s.text, []);
											else {
												input = s.text;
												submit();
											}
										}}
									>
										<Icon icon={s.icon} class="shrink-0 text-[1.15rem] text-[var(--primary)]/80" />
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
									<div class="flex max-w-[85%] flex-wrap justify-end gap-1.5">
										{#each m.images as src}
											<a href={src} target="_blank" rel="noopener noreferrer" class="block">
												<img
													src={src}
													alt="发送的图片"
													class="max-h-44 max-w-[11rem] rounded-2xl border border-black/10 object-cover shadow-sm dark:border-white/15"
													loading="lazy"
												/>
											</a>
										{/each}
									</div>
								{/if}
								{#if m.content}
									<div
										class="max-w-[85%] whitespace-pre-wrap rounded-[1.35rem] bg-black/[0.055] px-4 py-2.5 text-[0.92rem] leading-relaxed text-90 dark:bg-white/[0.09] {m.failed
											? 'line-through opacity-60'
											: ''}"
									>
										{m.content}
									</div>
								{/if}
							</div>
						{:else}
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
											{@const hits = radio ? [] : toolPostHits(part.content)}
											{@const categories = hits.length || radio ? [] : toolCategories(part.content)}
											{@const links = hits.length || categories.length || radio ? [] : toolLinks(part)}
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
															<Icon icon="material-symbols:progress-activity" class="chat-spin text-[1rem]" />
														{:else if part.status === "error"}
															<Icon icon="material-symbols:error-outline-rounded" class="text-[1rem]" />
														{:else}
															<Icon icon={TOOL_ICONS[part.name] ?? "material-symbols:build-outline-rounded"} class="text-[1rem]" />
														{/if}
													</span>
													<span class="shrink-0 text-[0.78rem] font-medium text-black/70 dark:text-white/70">
														{TOOL_LABELS[part.name] ?? part.name}
													</span>
													<span class="chat-tool-status truncate {running ? 'is-running' : ''}">
														{running
															? TOOL_RUNNING_TEXT[part.name] ?? "正在调用…"
															: part.status === "error"
																? "这次没成功"
																: part.summary || shortArgs(part.args) || "已完成"}
													</span>
													<Icon
														icon="material-symbols:keyboard-arrow-down-rounded"
														class="ml-auto shrink-0 text-[1rem] text-black/30 transition dark:text-white/30 {open ? 'rotate-180' : ''}"
													/>
												</button>

												{#if radio}
													<div class="px-2.5 pb-2.5" transition:slide={{ duration: 180 }}>
														<RadioCard card={radio} />
													</div>
												{:else if hits.length}
													<div class="px-2.5 pb-2.5" transition:slide={{ duration: 180 }}>
														<ChatPostCards posts={hits} />
													</div>
												{:else if categories.length}
													<div class="flex flex-wrap gap-1.5 px-3 pb-2.5" transition:slide={{ duration: 180 }}>
														{#each categories as c}
															<span class="rounded-full bg-black/[0.045] px-2 py-0.5 text-[0.68rem] text-black/55 dark:bg-white/[0.08] dark:text-white/55">{c}</span>
														{/each}
													</div>
												{:else if links.length}
													<ul class="space-y-1 px-3 pb-2.5" transition:slide={{ duration: 180 }}>
														{#each links as link}
															<li class="truncate text-[0.72rem]">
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
											{#if stray}
												<!-- 旧会话里漏进正文的曲目 JSON：就地还原成播放卡（见 radio-card.ts） -->
												<RadioCard card={stray} />
											{:else}
												<div class="chat-md custom-md text-[0.92rem] leading-relaxed text-90">
													{@html md.render(part.content)}
												</div>
											{/if}
										{/if}
									{/each}

									<!-- 一个字段都还没来：这一轮在思考 -->
									{#if !m.parts.length && streaming && mi === msgs.length - 1}
										<div class="chat-thinking" role="status" aria-label="正在思考">
											<span>思考中</span>
											<span class="chat-thinking-dots" aria-hidden="true">
												<i></i><i></i><i></i>
											</span>
										</div>
									{/if}
								</div>
							</div>
						{/if}
					{/each}

					{#if error}
						<div class="chat-msg-in flex items-start gap-2 rounded-2xl bg-red-500/10 px-3 py-2 text-[0.78rem] leading-relaxed text-red-500">
							<Icon icon="material-symbols:error-outline-rounded" class="mt-px shrink-0 text-[1rem]" />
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
					<Icon icon="material-symbols:arrow-downward-rounded" class="text-[1.1rem]" />
				</button>
			{/if}

			<!-- 有对话之后，输入框沉到底部；上缘一层渐隐盖住滚动的正文 -->
			{#if msgs.length}
				<div class="chat-dock shrink-0 px-3 pb-3 sm:px-5 sm:pb-4">
					{#if queue.length}
						<div class="mx-auto mb-2 max-w-[47rem] space-y-1">
							<p class="px-1 text-[0.68rem] text-black/45 dark:text-white/45">
								{streaming ? "答完这一轮，会按顺序接着发：" : "准备发送："}
							</p>
							{#each queue as q (q.id)}
								<div class="chat-msg-in flex items-center gap-2 rounded-full bg-[var(--primary)]/[0.08] px-3 py-1.5 text-[0.75rem] text-90">
									<Icon icon="material-symbols:schedule-send-rounded" class="shrink-0 text-[0.95rem] text-[var(--primary)]" />
									{#if q.images.length}
										<Icon icon="material-symbols:image-outline-rounded" class="shrink-0 text-[0.95rem] text-black/45 dark:text-white/45" />
									{/if}
									<span class="min-w-0 flex-1 truncate">{q.content || "（图片）"}</span>
									<button
										class="shrink-0 opacity-45 transition hover:opacity-100"
										aria-label="取消这条"
										onclick={() => dequeue(q.id)}
									>
										<Icon icon="material-symbols:close-rounded" class="text-[0.9rem]" />
									</button>
								</div>
							{/each}
						</div>
					{/if}
					<div class="mx-auto max-w-[47rem]">
						{@render composer()}
					</div>
					<p class="mt-2 text-center text-[0.66rem] text-black/30 dark:text-white/30">
						Enter 发送 · Shift + Enter 换行 · 图片可直接粘贴或拖进来
					</p>
				</div>
			{/if}
		</div>
	</div>

	<!-- 窄屏抽屉：和常驻侧栏同一份组件，只是换成覆盖式布局 -->
	<div class="xl:hidden">
		<ChatHistory
			open={historyOpen}
			{conversations}
			{currentId}
			busy={streaming || restoring}
			select={selectConversation}
			rename={renameCurrent}
			clear={clearCurrent}
			remove={removeCurrent}
			close={() => (historyOpen = false)}
		/>
	</div>
</div>

<style>
	.chat-shell {
		/* 正文画布比页面底色亮一档（侧栏保持页面底色），靠明度分层而不是描边。
		   不用 card-bg：磨砂主题下它是半透明的，两层会互相透视。 */
		background: color-mix(in oklch, var(--page-bg) 55%, white);
		box-shadow:
			inset 0 0 0 1px rgba(0, 0, 0, 0.05),
			0 30px 80px -50px rgba(0, 0, 0, 0.5);
	}

	:global(:root.dark) .chat-shell {
		background: color-mix(in oklch, var(--page-bg) 88%, white);
		box-shadow:
			inset 0 0 0 1px rgba(255, 255, 255, 0.07),
			0 40px 90px -60px rgba(0, 0, 0, 0.9);
	}

	/* ── 输入区 ─────────────────────────────────────────────────── */
	.chat-composer {
		border-radius: 1.4rem;
		background: color-mix(in oklch, var(--page-bg) 40%, white);
		box-shadow:
			inset 0 0 0 1px rgba(0, 0, 0, 0.07),
			0 18px 40px -30px rgba(0, 0, 0, 0.5);
		transition:
			box-shadow 0.2s ease,
			background 0.2s ease;
	}

	:global(:root.dark) .chat-composer {
		background: color-mix(in oklch, var(--page-bg) 76%, white);
		box-shadow:
			inset 0 0 0 1px rgba(255, 255, 255, 0.1),
			0 18px 40px -30px rgba(0, 0, 0, 0.8);
	}

	.chat-composer:focus-within {
		box-shadow:
			inset 0 0 0 1.5px color-mix(in oklch, var(--primary) 55%, transparent),
			0 22px 50px -34px rgba(0, 0, 0, 0.55);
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

	.chat-suggestion:hover {
		transform: translateX(2px);
	}

	.chat-list::-webkit-scrollbar {
		width: 6px;
	}
	.chat-list::-webkit-scrollbar-thumb {
		background: rgba(128, 128, 128, 0.28);
		border-radius: 3px;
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
		font-size: 0.85rem;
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
		background: color-mix(in oklch, var(--page-bg) 62%, white);
		box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.05);
		overflow: hidden;
		/* 工具卡是一轮回答里最先冒头的东西，给它自己的入场，
		   比整块消息一起淡入更能说明「这里开始干活了」 */
		animation: chat-tool-in 0.34s cubic-bezier(0.22, 1, 0.36, 1) both;
		transition:
			box-shadow 0.3s ease,
			background 0.3s ease;
	}

	:global(:root.dark) .chat-tool {
		background: color-mix(in oklch, var(--page-bg) 82%, white);
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.08);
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
		font-size: 0.7rem;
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
		font-size: 0.65rem;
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
	/* 这里不走 expressive-code（是运行时渲染的 markdown），代码块自己给个底 */
	.chat-md :global(pre) {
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

	:global(:root:not(.dark)) .chat-md :global(pre) {
		background: color-mix(in oklch, var(--page-bg) 92%, black);
		box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.06);
	}

	.chat-md :global(pre code) {
		background: none;
		padding: 0;
		color: inherit;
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
	.chat-md :global(table) {
		display: block;
		max-width: 100%;
		overflow-x: auto;
	}

	@media (max-height: 720px) {
		.chat-empty {
			padding-top: 0.5rem;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.chat-msg-in,
		.chat-thinking > span:first-child,
		.chat-thinking-dots i,
		.chat-spin,
		.chat-jump,
		.chat-suggestion,
		.chat-tool,
		.chat-tool-icon.is-done {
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
