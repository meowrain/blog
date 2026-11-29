/**
 * /chat/ 会话导出：Markdown 文本、文件名、分享图地址。
 *
 * 纯函数，不碰 DOM / localStorage —— 下载与 `window.open` 由 ChatPanel 做，
 * 这里只负责「把会话变成一段文本 / 一个 URL」，方便在 Node 里直接跑单测
 * （见 tests/chat-export.test.ts）。
 *
 * 两条硬约束：
 * 1. 工具**返回内容**（`content`，几千字 JSON）不进 Markdown，只留一行人话摘要；
 * 2. 图片不进 Markdown。会话里的图是浏览器直传的 data URL（见 utils/chat-images.ts），
 *    几 MB 的 base64 粘进 .md 既读不了也带不动，只记一句「含 N 张图片，未导出」。
 *
 * 会话本身没有可访问的地址：索引只活在浏览器 localStorage（见 utils/chat-core.ts
 * 顶部注释），所以「分享出去点开就是这段对话」做不到，只能导文件 + 一张卡片图。
 */

/** 导出时的一条用户消息；`images` 是张数，不是 URL —— 图不导出 */
export interface ExportUserTurn {
	role: "user";
	content: string;
	images?: number;
}

export interface ExportTextPart {
	kind: "text";
	content: string;
}

/** 工具片段只取「能人话读出来的那几项」，`content` 故意不在这里 */
export interface ExportToolPart {
	kind: "tool";
	name: string;
	/** 服务端给的一行摘要，如「联网搜「Redis」命中 5 条」 */
	summary?: string;
	/** 原始参数 JSON（只用来挖 query / artist 这类关键词，不整段输出） */
	args?: string;
	status?: "running" | "done" | "error";
}

export type ExportPart = ExportTextPart | ExportToolPart;

export interface ExportAssistantTurn {
	role: "assistant";
	parts: ExportPart[];
}

export type ExportTurn = ExportUserTurn | ExportAssistantTurn;

export interface ExportMeta {
	/** 会话标题；空串会落成「未命名对话」 */
	title: string;
	exportedAt: Date;
	/** 站点根，用来把 `/posts/xx/` 补成绝对 URL；如 `https://blog.meowrain.cn` */
	origin: string;
	/** 会话所在页面路径，写进 frontmatter 的 `source` */
	sourcePath?: string;
}

/** 空标题的兜底名 */
export const UNTITLED_CONVERSATION = "未命名对话";

/** 正文里没有文字、只有图时的占位（不给空标题留一片空白） */
const EMPTY_TEXT = "（这一轮没有文字）";

/**
 * 工具名 → 说人话的标签。
 *
 * 这份表和界面共用（ChatPanel 也从这里取），避免导出文本里冒出 `web_search`
 * 这种名字、界面却写着「联网搜索」。
 */
export const CHAT_TOOL_LABELS: Record<string, string> = {
	web_search: "联网搜索",
	search: "站内找文章",
	radio_tracks: "找歌",
	radio_play: "生成电台",
	radio_ambience: "看天气",
	anime_search: "找番",
};

/** Windows 文件名不允许的字符（含控制字符：换行、制表符也该被拍平） */
function stripIllegalFileNameChars(text: string): string {
	let out = "";
	for (const ch of text) {
		const code = ch.codePointAt(0) ?? 0;
		out += code < 0x20 || code === 0x7f ? " " : ch;
	}
	return out.replace(/[/\\:*?"<>|]/g, " ");
}

function labelOf(name: string): string {
	const key = String(name ?? "").trim();
	if (!key) return "工具调用";
	return CHAT_TOOL_LABELS[key] ?? key;
}

function clean(text: string | undefined): string {
	return String(text ?? "")
		.replace(/\s+/g, " ")
		.trim();
}

/** YAML 双引号标量：JSON 字符串就是合法的 YAML 双引号串（标题里的引号、冒号都不用另想办法） */
function yamlString(value: string): string {
	return JSON.stringify(value);
}

/**
 * 文件名里能用的标题：去非法字符、收空格、去掉结尾的点与空格（Windows 也不允许）。
 * 全被过滤掉就回落到「未命名对话」。
 */
export function sanitizeExportTitle(title: string): string {
	const flat = String(title ?? "")
		.replace(/\s+/g, " ")
		.trim();
	const safe = stripIllegalFileNameChars(flat)
		.replace(/\s+/g, " ")
		// 以点开头会被当成隐藏文件，结尾的点 / 空格在 Windows 上会被静默吃掉
		.replace(/^\.+/, "")
		.replace(/[. ]+$/g, "")
		.trim();
	if (!safe) return UNTITLED_CONVERSATION;
	const chars = Array.from(safe);
	return chars.length > 60 ? chars.slice(0, 60).join("").trim() : safe;
}

/** 本地时区的 YYYY-MM-DD：文件上的日期要跟用户那天对得上，不能用 UTC */
export function dateStamp(when: Date): string {
	const y = when.getFullYear();
	const m = String(when.getMonth() + 1).padStart(2, "0");
	const d = String(when.getDate()).padStart(2, "0");
	return `${y}-${m}-${d}`;
}

/** 下载用的文件名：`{标题}-{YYYY-MM-DD}.md` */
export function buildExportFileName(title: string, when: Date): string {
	return `${sanitizeExportTitle(title)}-${dateStamp(when)}.md`;
}

/**
 * 站内路径补成绝对 URL。已经有协议的、`//host` 的、纯锚点的都原样返回；
 * `origin` 为空时退化成原路径（单测里可以只测「哪些被补了」）。
 */
export function absoluteUrl(path: string, origin: string): string {
	const raw = String(path ?? "").trim();
	const base = String(origin ?? "").replace(/\/+$/, "");
	if (!raw) return base;
	if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return raw;
	if (raw.startsWith("#")) return raw;
	if (raw.startsWith("//")) return `${base}${raw}`;
	if (!raw.startsWith("/")) return raw;
	return `${base}${raw}`;
}

/**
 * 把站内相对链接补成绝对 URL：`](/posts/xx/)` → `(https://站点/posts/xx/)`。
 *
 * 导出的是给别人看的文件，`/posts/xx/` 在别人那儿指向他自己的域名。
 * 已有协议（http / mailto / data）与纯锚点（`#xx`）原样保留；
 * 协议相对（`//host/x`）跟着 origin 的协议补齐。
 */
export function absolutizeLinks(text: string, origin: string): string {
	if (!text) return "";
	return String(text).replace(
		/\]\(\s*<?([^)\s>]+)>?/g,
		(full, rawUrl: string) => {
			const url = String(rawUrl).trim();
			// 相对当前目录的文件链接（`./x.png`）没有可靠基准，不动它
			if (!url.startsWith("/") && !url.startsWith("//")) return full;
			return full.replace(url, absoluteUrl(url, origin));
		},
	);
}

/**
 * 把 Markdown 图片语法里的 `data:` URL 拿出来计数 —— 它们不导出。
 *
 * 外链图（`https://...`）保留原样：那本来就只是一行 URL，读得了也带得动。
 */
function splitDataImages(text: string): { text: string; count: number } {
	let count = 0;
	const out = String(text ?? "").replace(
		/!\[[^\]]*\]\(\s*<?(data:[^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g,
		() => {
			count += 1;
			return "";
		},
	);
	return { text: out, count };
}

function imageNote(count: number): string {
	return `（含 ${count} 张图片，未导出）`;
}

/** 把一轮正文变成导出用的段落：补绝对链接、摘掉 data: 图、压掉多余空行 */
function renderText(raw: string, origin: string, images: number): string {
	const split = splitDataImages(raw);
	const absolutized = absolutizeLinks(split.text, origin);
	const body = absolutized
		.replace(/\r\n/g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
	const total = images + split.count;
	if (!body) return total > 0 ? imageNote(total) : EMPTY_TEXT;
	return total > 0 ? `${body}\n\n${imageNote(total)}` : body;
}

/** 从工具参数里挖出「这轮查了什么」，用来拼一行引用块 */
function toolSubject(part: ExportToolPart): string {
	const raw = String(part.args ?? "").trim();
	if (!raw) return "";
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return "";
	}
	if (!parsed || typeof parsed !== "object") return "";
	const obj = parsed as Record<string, unknown>;
	for (const key of ["query", "keyword", "name"]) {
		const value = obj[key];
		if (typeof value === "string" && value.trim())
			return clean(value).slice(0, 40);
	}
	return "";
}

/** 摘要开头的「联网搜「XX」」这类前缀，落到引用块里就是重复 */
const SUMMARY_QUOTED_PREFIX = /^[^「]{0,16}「[^」]*」\s*[·:：,，-]?\s*/;

/**
 * 工具片段 → 一行引用块：`> 🔧 联网搜索「Redis」· 命中 5 条`。
 *
 * 只用 `summary`（人话）和参数里的关键词，**绝不**输出 `part.content`
 * 那段原始 JSON —— 读者要的是「查了什么、查到几条」，不是接口报文。
 */
export function buildToolLine(part: ExportToolPart): string {
	const label = labelOf(part.name);
	const summary = clean(part.summary);
	const subject = toolSubject(part);
	// 摘要里已经带了关键词就从摘要里剥掉，避免「联网搜索「XX」· 联网搜「XX」命中 5 条」
	const rest = summary
		? summary.replace(SUMMARY_QUOTED_PREFIX, "").trim() || summary
		: "";
	if (part.status === "error") {
		return `> 🔧 ${label}${subject ? `「${subject}」` : ""}· 这次没成功`;
	}
	if (subject && rest) return `> 🔧 ${label}「${subject}」· ${rest}`;
	if (rest) return `> 🔧 ${label} · ${rest}`;
	if (subject) return `> 🔧 ${label}「${subject}」`;
	if (part.status === "running") return `> 🔧 ${label} · 生成中`;
	return `> 🔧 ${label} · 已调用`;
}

function renderAssistant(turn: ExportAssistantTurn, origin: string): string {
	const blocks: string[] = [];
	for (const part of turn.parts) {
		if (part.kind === "tool") {
			blocks.push(buildToolLine(part));
			continue;
		}
		const text = renderText(part.content, origin, 0);
		if (text && text !== EMPTY_TEXT) blocks.push(text);
	}
	return blocks.length ? blocks.join("\n\n") : EMPTY_TEXT;
}

/**
 * 一条会话 → 一份 Markdown。
 *
 * 结构固定：frontmatter（title / exported / source）+ 一级标题 + 隐私提示，
 * 之后每轮一个 `## 我` / `## AI 助手` 小节。空会话也给一份合法的空壳，
 * 不抛错 —— 「导出一条还没聊过的会话」不该把界面搞崩。
 */
export function buildMarkdown(turns: ExportTurn[], meta: ExportMeta): string {
	const title = clean(meta.title) || UNTITLED_CONVERSATION;
	const origin = String(meta.origin ?? "").replace(/\/+$/, "");
	const source = absoluteUrl(meta.sourcePath?.trim() || "/chat/", origin);

	const out: string[] = [
		"---",
		`title: ${yamlString(title)}`,
		`exported: ${meta.exportedAt.toISOString()}`,
		`source: ${source}`,
		"---",
		"",
		`# ${title}`,
		"",
		"> 由站内助手导出，可能包含个人信息，请自行保管。",
		"",
	];

	for (const turn of turns) {
		if (turn.role === "user") {
			out.push(
				"## 我",
				"",
				renderText(turn.content, origin, turn.images ?? 0),
				"",
			);
		} else {
			out.push("## AI 助手", "", renderAssistant(turn, origin), "");
		}
	}

	return `${out
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trimEnd()}\n`;
}

/**
 * 第一问的第一句：会话标题还没生成（「新对话」）时，分享卡上用它当标题，
 * 总比一张写着「新对话」的卡片有用。长句按码点截，不会切坏 emoji。
 */
export function firstQuestionSentence(turns: ExportTurn[], max = 60): string {
	const first = turns.find(
		(t): t is ExportUserTurn => t.role === "user" && !!clean(t.content),
	);
	if (!first) return "";
	const flat = clean(first.content);
	const matched = /^[^。！？!?\n]+/.exec(flat);
	const sentence = clean(matched ? matched[0] : flat);
	const chars = Array.from(sentence);
	return chars.length > max ? `${chars.slice(0, max).join("")}…` : sentence;
}

/** 这一轮会话用到过哪些工具（去重、保持出现顺序），分享卡的标签就用它 */
export function collectToolTags(turns: ExportTurn[], max = 4): string[] {
	const tags: string[] = [];
	for (const turn of turns) {
		if (turn.role !== "assistant") continue;
		for (const part of turn.parts) {
			if (part.kind !== "tool" || part.status === "error") continue;
			const label = labelOf(part.name);
			if (label && !tags.includes(label)) tags.push(label);
			if (tags.length >= max) return tags;
		}
	}
	return tags;
}

/** 会话消息里导出用得上的字段（结构对得上 `chat-session.svelte.ts` 的 Msg） */
export interface SessionMessageLike {
	role: "user" | "assistant";
	content?: string;
	/** 用户消息里的图片：只数张数，URL 不导出 */
	images?: string[];
	parts?: Array<
		| { kind: "text"; content: string }
		| {
				kind: "tool";
				name: string;
				args?: string;
				status?: string;
				summary?: string;
				/** 原始返回内容：**故意读都不读**，免得哪天顺手塞进 Markdown */
				content?: string;
		  }
	>;
}

/**
 * 界面上的会话消息 → 导出用的轮次。
 *
 * 单独一层是为了把「哪些字段能出去」钉死在类型上：工具片段的 `content`
 * （几千字原始 JSON）在这条路上根本不会被读到。
 */
export function toExportTurns(msgs: SessionMessageLike[]): ExportTurn[] {
	const turns: ExportTurn[] = [];
	for (const msg of msgs) {
		if (msg.role === "user") {
			turns.push({
				role: "user",
				content: String(msg.content ?? ""),
				images: Array.isArray(msg.images) ? msg.images.length : 0,
			});
			continue;
		}
		const parts: ExportPart[] = [];
		for (const part of msg.parts ?? []) {
			if (part.kind === "text") {
				parts.push({ kind: "text", content: String(part.content ?? "") });
				continue;
			}
			parts.push({
				kind: "tool",
				name: String(part.name ?? ""),
				...(part.args ? { args: part.args } : {}),
				...(part.summary ? { summary: part.summary } : {}),
				status:
					part.status === "error"
						? "error"
						: part.status === "running"
							? "running"
							: "done",
			});
		}
		// 老会话没有片段：退回整段正文当一条 text
		if (!parts.length)
			parts.push({ kind: "text", content: String(msg.content ?? "") });
		turns.push({ role: "assistant", parts });
	}
	return turns;
}

/** 还有没有值得导出的内容（只有空壳时别让用户下载一个空文件） */
export function hasExportableContent(turns: ExportTurn[]): boolean {
	return turns.some((turn) => {
		if (turn.role === "user")
			return !!clean(turn.content) || (turn.images ?? 0) > 0;
		return turn.parts.some(
			(part) => part.kind === "tool" || !!clean(part.content),
		);
	});
}

export interface ShareCardParams {
	title: string;
	/** 底部标签，一般是这一轮用到的工具名（见 collectToolTags） */
	tags?: string[];
	date?: string;
	/** 路径段，进 ETag 与缓存键；同一会话每次都一样 */
	slug?: string;
}

/** 卡片路径段用的短哈希（djb2 → base36），会话标题相同也能各自拿到一张卡 */
function shortHash(text: string): string {
	let hash = 5381;
	for (let i = 0; i < text.length; i++) {
		hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
	}
	return (hash >>> 0).toString(36).slice(0, 6) || "0";
}

/**
 * 分享图地址 —— 走云函数现有的**文章卡**（方案 A）。
 *
 * `/api/og` 的 `type` 只认 playlist / bangumi / monitor / year，传 `chat`
 * 直接 400（`cloud-functions/api/og/[[default]].js` 的 CARD_TYPES 与那段校验）。
 * 所以这里**一个 type 都不带**，落到默认的文章卡：title（大字）、tags（底部标签）、
 * date（顶栏右侧）。`subtitle` 只有数据卡才渲染（buildArticleTree 根本不吃这个参数），
 * 文章卡里带了也是白带，所以这里不拼 —— 想显示第一问就把标题换成它，
 * 见 ChatPanel 的 shareTitle 兜底。
 *
 * 卡片内容只有标题、标签、日期，不带会话 id 与精确时间：一张要发到群里的图，
 * 不该顺带把「谁在什么时候问了什么」的元信息一起带出去。
 */
export function buildShareCardUrl(
	base: string,
	params: ShareCardParams,
): string {
	const root = String(base ?? "").replace(/\/+$/, "");
	const title = clean(params.title).slice(0, 110) || UNTITLED_CONVERSATION;
	const tags = (params.tags ?? [])
		.map(clean)
		// 卡片按逗号切标签，标签里再有逗号会被切碎
		.map((tag) => tag.replace(/,/g, " ").trim())
		.filter(Boolean)
		.slice(0, 4);
	const date = clean(params.date);
	const slug =
		clean(params.slug) || `chat-${shortHash(`${title}|${tags.join(",")}`)}`;

	const query = new URLSearchParams({ title });
	if (tags.length > 0) query.set("tags", tags.join(","));
	if (date) query.set("date", date);
	return `${root}/api/og/${encodeURIComponent(slug)}?${query.toString()}`;
}
