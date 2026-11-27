/**
 * read_page 的正文抓取与清洗。零 import（见 _model.ts 顶部说明）：agent bundle
 * 对三方依赖极敏感，HTML → 文本只能自己写，DNS 也走运行时全局，不能引 node:dns。
 *
 * 这里只放纯函数 + 注入式抓取决定的逻辑；真正的 fetch / AbortController / 计时器
 * 由调用方通过 fetchImpl 注入，测试因此可以完全不联网，也不用碰 node 内置。
 */

/** 单路抓取的超时。卡住比报错更糟，超时至少能让模型降级回搜索摘要。 */
export const READ_PAGE_TIMEOUT_MS = 15_000;
/** 单路最多跟随 3 跳重定向，防止循环或借跳转绕过校验。 */
export const MAX_REDIRECTS = 3;
/** 响应体硬上限，超了直接拒掉，别把实例内存撑爆。 */
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
/** 回灌给模型的正文上限（与 find/_tools.ts 的 ARTICLE_RESULT_CHARS 同口径）。 */
export const READ_PAGE_RESULT_CHARS = 16_000;

export interface PageContent {
	url: string;
	title: string;
	text: string;
	/** 正文是否因长度被截断 */
	truncated: boolean;
	/** 走哪条路拿到的：jina / direct / fallback */
	source: "jina" | "direct" | "fallback";
}

export interface PageFailure {
	url: string;
	error: string;
	/** 结构化失败说明：让模型知道没读到全文，改用搜索摘要并如实告诉访客 */
	hint: string;
	source: "fallback";
}

export type PageResult = PageContent | PageFailure;

export interface FetchResponseLike {
	ok: boolean;
	status: number;
	headers: { get(name: string): string | null } | Record<string, string>;
	text(): Promise<string>;
}

export type FetchLike = (
	input: string,
	init?: Record<string, unknown>,
) => Promise<FetchResponseLike>;

export interface ReadPageDeps {
	/** 注入 fetch：线上传全局 fetch，测试传假实现，绝不靠 monkeypatch 全局 */
	fetchImpl: FetchLike;
	/** 超时计时器，同样注入；测试可直接传一个不真的启动定时的假实现 */
	setTimeoutImpl?: (fn: () => void, ms: number) => unknown;
	clearTimeoutImpl?: (handle: unknown) => void;
	/** 把域名解析成 IP。缺省不解析 —— 纯数字 URL 的校验不需要它。 */
	resolve?: (hostname: string) => Promise<string[]>;
	/** 外层取消信号（用户点停止 / 请求断开），与内部超时信号合并。 */
	signal?: AbortSignal;
}

interface UrlCheck {
	url: URL;
	error?: string;
}

/** 内网 / 本机 IP 段。复用 _ambience-core.ts 的 isPrivateIp 思路，另补 ::ffff: 映射地址。 */
function isBlockedIp(ip: string): boolean {
	const value = (ip || "").trim().toLowerCase();
	if (!value) return true;
	// ::ffff:127.0.0.1 这类 IPv4-mapped 地址也要挡，否则绕过 IPv4 段的判断
	const v4 = value.startsWith("::ffff:") ? value.slice(7) : value;
	if (/^(10\.|127\.|192\.168\.|169\.254\.|0\.)/.test(v4)) return true;
	if (/^172\.(1[6-9]|2\d|3[01])\./.test(v4)) return true;
	if (/^(::1|fe80:|fd[0-9a-f]{2}:|fc[0-9a-f]{2}:)/i.test(value)) return true;
	return false;
}

/**
 * URL 校验：只认 http(s)，挡掉本机 / 内网 / 非 IP 字面量的数字地址。
 * 域名解析后的检查在 readPage() 里做 —— 解析需要异步 IO，不能塞在纯函数里。
 */
export function checkPageUrl(input: unknown): { url: URL; error?: string } {
	const raw = typeof input === "string" ? input.trim() : "";
	if (!raw) return { url: new URL("about:blank"), error: "url 不能为空" };
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return { url: new URL("about:blank"), error: "url 格式不合法" };
	}
	if (url.protocol !== "http:" && url.protocol !== "https:")
		return { url, error: "只支持 http / https 链接" };
	const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
	if (host === "localhost" || host.endsWith(".localhost"))
		return { url, error: "不能读取本机地址" };
	if (host === "::1" || isBlockedIp(host))
		return { url, error: "不能读取内网地址" };
	// 整数 / 十六进制写法（http://2130706433）会被 URL 规范化成 IP，上面的段判断已覆盖。
	// 域名里夹 IP 字面量（127.0.0.1.example.com）交给解析后的检查。
	return { url, error: undefined };
}

/** 校验失败的统一出口：不抛异常，模型能读到 error / hint 后降级。 */
function failure(url: string, error: string): PageFailure {
	return {
		url,
		error,
		hint:
			"这次没有读到网页全文。请用已有的搜索摘要回答，并在回答里如实说明你只看到了摘要、没有读到原文；" +
			"不要假装读过这个页面，也不要编造原文里的细节。",
		source: "fallback",
	};
}

/** 剥掉正文里不该回灌给模型的标签；嵌套的 script/style 用循环处理，避免一次正则漏掉内层。 */
function stripNoise(html: string): string {
	let out = html;
	for (const tag of [
		"script",
		"style",
		"noscript",
		"template",
		"svg",
		"nav",
		"footer",
		"header",
		"form",
	]) {
		out = out.replace(
			new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, "gi"),
			" ",
		);
	}
	out = out.replace(/<!--[\s\S]*?-->/g, " ");
	out = out.replace(
		/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/article)\b[^>]*>/gi,
		"\n",
	);
	out = out.replace(/<[^>]*>/g, " ");
	return out;
}

function decodeEntities(text: string): string {
	const named: Record<string, string> = {
		amp: "&",
		lt: "<",
		gt: ">",
		quot: '"',
		apos: "'",
		nbsp: " ",
		mdash: "—",
		ndash: "–",
		hellip: "…",
	};
	return text.replace(
		/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi,
		(whole, entity: string) => {
			if (entity[0] === "#") {
				const code =
					entity[1] === "x" || entity[1] === "X"
						? Number.parseInt(entity.slice(2), 16)
						: Number.parseInt(entity.slice(1), 10);
				return Number.isFinite(code) && code > 0 && code <= 0x10ffff
					? String.fromCodePoint(code)
					: whole;
			}
			return named[entity.toLowerCase()] ?? whole;
		},
	);
}

/** 把 HTML 正文压成可读纯文本：先去噪，再解开实体，最后合并空行。 */
export function htmlToText(
	html: string,
	maxChars = READ_PAGE_RESULT_CHARS,
): PageContent {
	const title = decodeEntities(
		(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html)?.[1] ?? "")
			.replace(/<[^>]*>/g, "")
			.trim(),
	);
	// 无 body 的片段（如假 fetch 直接给一段正文）也要能读，别整段丢掉
	const cleaned = stripNoise(
		/<body\b[^>]*>([\s\S]*?)<\/body\s*>/i.exec(html)?.[1] ?? html,
	);
	const lines = decodeEntities(cleaned)
		.split(/\r?\n/)
		.map((line) =>
			line
				.replace(/[\t\u00a0\u200b]+/g, " ")
				.replace(/[ \f\v]+/g, " ")
				.trim(),
		)
		.filter(Boolean);
	const joined = lines.join("\n");
	return {
		url: "",
		title: title.slice(0, 200),
		text: joined.slice(0, maxChars),
		truncated: joined.length > maxChars,
		source: "direct",
	};
}

/** Jina Reader 返回 Markdown，没有 HTML 标签可剥；顺手把它的标题行去掉，正文里已有标题。 */
export function markdownToText(
	markdown: string,
	maxChars = READ_PAGE_RESULT_CHARS,
): PageContent {
	const rawLines = markdown.split(/\r?\n/);
	// Jina Reader 的真实输出是 Title / URL Source / Markdown Content 三段头；
	// 只按老的「首行 Title:」剥，URL Source 和 Markdown Content 会漏进 prompt。
	const marker = rawLines.findIndex((line) =>
		/^markdown content:\s*$/i.test(line.trim()),
	);
	const body = marker >= 0 ? rawLines.slice(marker + 1) : rawLines;
	// 不合并空行：Markdown 里的空行是段落边界，压掉后整篇会糊成一段
	const lines = body
		.map((line) => line.replace(/[\t\u00a0\u200b]+/g, " ").trimEnd())
		.filter((line, i) => !(i === 0 && /^title:/i.test(line.trim())));
	const joined = lines.join("\n").trim();
	return {
		url: "",
		title: "",
		text: joined.slice(0, maxChars),
		truncated: joined.length > maxChars,
		source: "jina",
	};
}

function headerValue(
	headers: FetchResponseLike["headers"],
	name: string,
): string | null {
	if (headers && typeof (headers as { get?: unknown }).get === "function")
		return (headers as { get(name: string): string | null }).get(name);
	const key = Object.keys(headers ?? {}).find((k) => k.toLowerCase() === name);
	return key ? (headers as Record<string, string>)[key] : null;
}

/**
 * 单次请求：超时 + 体积上限都在这一层卡住。fetchImpl 抛错 / 超时 / 非 2xx / 空 body
 * 一律返回 null，由调用方决定降级，不往外抛。
 *
 * 跳转不交给 fetch 自动跟（redirect: manual）：每跳都重新做 URL + DNS 校验，
 * 不然公网页面 302 到 169.254.169.254 就能绕过 readPage() 开头那次校验。
 */
async function tryFetch(
	target: string,
	init: Record<string, unknown>,
	deps: ReadPageDeps,
): Promise<{ text: string; contentType: string } | null> {
	const timeout = deps.setTimeoutImpl ?? setTimeout;
	const clear = deps.clearTimeoutImpl ?? clearTimeout;
	let currentUrl = target;

	for (let hops = 0; hops <= MAX_REDIRECTS; hops += 1) {
		const checked = checkPageUrl(currentUrl);
		if (checked.error) return null;
		const url = checked.url;
		if (deps.resolve) {
			let addresses: string[] = [];
			try {
				addresses = (await deps.resolve(url.hostname)) ?? [];
			} catch {
				// 解析失败不阻断：Jina / 直连自己会失败并落到降级说明，这里没必要多报一次错
			}
			if (addresses.some(isBlockedIp)) return null;
		}

		const controller = new AbortController();
		const timer = timeout(() => controller.abort(), READ_PAGE_TIMEOUT_MS);
		const onAbort = () => controller.abort();
		if (deps.signal) {
			if (deps.signal.aborted) onAbort();
			else deps.signal.addEventListener("abort", onAbort, { once: true });
		}
		let nextUrl: string | null = null;
		try {
			// init 原样透传：signal 只能是上面这个 controller 的，外层信号已在 tryFetch 里合并
			const resp = await deps.fetchImpl(currentUrl, {
				...init,
				redirect: "manual",
				signal: controller.signal,
			});

			// 3xx 必须先处理：manual 模式下真实 fetch 的 ok 是 false，
			// 先跑 ok 检查会把 Location 分支变成永远到不了的死代码。
			if (resp.status >= 300 && resp.status < 400) {
				const location = headerValue(resp.headers, "location");
				// 3xx 的 Location 可能是相对路径，必须相对当前地址解析后再校验。
				// 超过跳转上限当失败，别无限跟下去。
				if (!location || hops === MAX_REDIRECTS) return null;
				try {
					nextUrl = new URL(location, currentUrl).href;
				} catch {
					return null;
				}
			} else {
				if (!resp.ok || resp.status >= 400) return null;
				const length = Number(headerValue(resp.headers, "content-length") ?? 0);
				if (Number.isFinite(length) && length > MAX_RESPONSE_BYTES) return null;
				// body 也留在 try 里：headers 到了不能清定时器，慢流 body 仍要受 15s / 外层取消约束。
				const body = await resp.text();
				// super.size 按 UTF-8 字节算，中文不受影响 —— 长度必须卡真实字节数
				if (!body || new Blob([body]).size > MAX_RESPONSE_BYTES) return null;
				return {
					text: body,
					contentType: headerValue(resp.headers, "content-type") ?? "",
				};
			}
		} catch {
			// 超时（AbortError）、断网、假 fetch 抛错、body 流中断都算这一路失败
			return null;
		} finally {
			// 重定向也要清：下一跳会建自己的 controller 和定时器
			clear(timer as never);
			deps.signal?.removeEventListener("abort", onAbort);
		}
		if (nextUrl) {
			currentUrl = nextUrl;
			continue;
		}
	}
	return null;
}

/**
 * 抓取网页正文。失败不抛异常，返回结构化失败说明。
 *
 * 降级链：Jina Reader（已经把正文转成 Markdown）→ 直连原页面自己剥 HTML →
 * 结构化失败（提示模型回搜索摘要）。域名解析出来的 IP 命中内网段时直接拒绝，
 * 防止 http://127.0.0.1.example.com 这类「域名看着正常、解析到本机」的绕过。
 */
export async function readPage(
	rawUrl: unknown,
	deps: ReadPageDeps,
): Promise<PageResult> {
	const checked = checkPageUrl(rawUrl);
	if (checked.error)
		return failure(
			typeof rawUrl === "string" ? rawUrl.trim() : "",
			checked.error,
		);
	const url = checked.url;

	if (deps.resolve) {
		let addresses: string[] = [];
		try {
			addresses = (await deps.resolve(url.hostname)) ?? [];
		} catch {
			// 解析失败不阻断：Jina / 直连自己会失败并落到降级说明，这里没必要多报一次错
		}
		if (addresses.some(isBlockedIp))
			return failure(url.href, "不能读取内网地址");
	}

	const headers = { "User-Agent": "MeowRainBlogAssistant/1.0 (+read_page)" };
	const jina = await tryFetch(
		`https://r.jina.ai/${url.href}`,
		{ headers, redirect: "follow" },
		deps,
	);
	if (jina) {
		const parsed = markdownToText(jina.text);
		if (parsed.text.trim()) return { ...parsed, url: url.href };
	}

	const direct = await tryFetch(
		url.href,
		{ headers, redirect: "follow" },
		deps,
	);
	if (direct) {
		const parsed = htmlToText(direct.text);
		if (parsed.text.trim()) return { ...parsed, url: url.href };
	}
	return failure(
		url.href,
		jina || direct ? "网页没有可读取的正文" : "网页抓取失败或已超时",
	);
}
