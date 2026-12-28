/**
 * 图床同源代理 —— EdgeOne Pages Function
 *
 * 路由由文件路径决定：本文件对应 `/api/i/*`。
 *
 *   GET /api/i/2025/07/19/xxx.webp
 *     ->  GET https://cnb.cool/meowyyds/img-bed/-/git/raw/main/public/api/i/2025/07/19/xxx.webp
 *
 * 与 blog.meowrain.cn 上 EdgeOne 控制台的「未命名规则」等价：
 *   - 回源 https://cnb.cool:443（Host 天然就是 cnb.cool）
 *   - URL 重写 ^/api/i/(.*)$ -> /meowyyds/img-bed/-/git/raw/main/public/api/i/$1
 *   - 响应头增加 Cross-Origin-Resource-Policy: cross-origin
 *   - 响应头设置 Access-Control-Allow-Origin: *
 *
 * cnb.cool 原始响应带 `Cross-Origin-Resource-Policy: same-origin` 和
 * `Access-Control-Allow-Origin: https://docs.cnb.cool`，直接透传会导致
 * 跨站 <img> 被浏览器拦掉，所以这两个头必须覆写而不是透传。
 */

const API_PREFIX = "/api/i/";
const UPSTREAM_ORIGIN = "https://cnb.cool";
const UPSTREAM_PATH_PREFIX = "/meowyyds/img-bed/-/git/raw/main/public/api/i/";
const TIMEOUT_MS = 15000;

// 覆写的响应头（对应 EO 规则里的两条「修改 HTTP 节点响应头」）。
const OVERRIDDEN_HEADERS = {
	"Cross-Origin-Resource-Policy": "cross-origin",
	"Access-Control-Allow-Origin": "*",
};

// 从上游响应中透传的头。默认带上 Etag / Last-Modified，
// 浏览器与边缘节点能据此做缓存协商。
// cache-control 不在其中：上游 git raw 对索引回 no-cache，会把图片的缓存打掉，
// 统一由下面按类型自己决定。
const PASSTHROUGH_HEADERS = [
	"content-type",
	"content-disposition",
	"etag",
	"last-modified",
];

// 缓存时间统一由这里决定（不再透传上游的 Cache-Control）。
// 图片文件名是上传时随机生成的（pernyy-1.webp 这种），同名覆盖几乎不可能发生，
// 所以图片可以放心挂久一点，相册回访就不用重新拉一遍；索引要跟着上传变，保持短。
const IMAGE_CACHE_CONTROL = "public, max-age=604800, immutable";
const INDEX_CACHE_CONTROL = "public, max-age=300, stale-while-revalidate=86400";
const CACHEABLE_EXTENSIONS = new Set([
	"webp",
	"png",
	"jpg",
	"jpeg",
	"gif",
	"avif",
	"bmp",
	"svg",
	"ico",
	"heic",
	"heif",
	"mov",
	"mp4",
	"webm",
	"mp3",
]);

function cacheControlFor(path) {
	const ext = path.split(".").pop()?.toLowerCase();
	return ext && CACHEABLE_EXTENSIONS.has(ext)
		? IMAGE_CACHE_CONTROL
		: INDEX_CACHE_CONTROL;
}

// 线上运行时拿不到上游响应的 content-type（本地 Node fetch 有、EO 没有），
// 按文件扩展名兜底推断，避免图片被当 text/plain 返回。
const EXT_CONTENT_TYPES = {
	webp: "image/webp",
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	avif: "image/avif",
	bmp: "image/bmp",
	svg: "image/svg+xml",
	ico: "image/x-icon",
	heic: "image/heic",
	heif: "image/heif",
	mov: "video/quicktime",
	mp4: "video/mp4",
	webm: "video/webm",
	mp3: "audio/mpeg",
};

/** 需要透传 Range / 206 的响应头（视频拖动进度用） */
const RANGE_RESPONSE_HEADERS = [
	"content-range",
	"accept-ranges",
];
const FALLBACK_CONTENT_TYPE = "application/octet-stream";

function contentTypeFor(path) {
	const ext = path.split(".").pop()?.toLowerCase();
	return (ext && EXT_CONTENT_TYPES[ext]) || FALLBACK_CONTENT_TYPE;
}

export async function onRequest(context) {
	const { request } = context;

	if (request.method !== "GET" && request.method !== "HEAD") {
		return new Response("Method Not Allowed", {
			status: 405,
			headers: { Allow: "GET, HEAD", ...OVERRIDDEN_HEADERS },
		});
	}

	const url = new URL(request.url);

	// 等价于规则里的正则替换 ^/api/i/(.*)$ -> .../public/api/i/$1。
	// 直接从 pathname 截取而不是用 context.params，保留原始百分号编码。
	const rest = url.pathname.slice(API_PREFIX.length - 1).replace(/^\//, "");
	if (!rest || rest.split("/").some((seg) => seg === ".." || seg === ".")) {
		return new Response("Not Found", { status: 404, ...OVERRIDDEN_HEADERS });
	}

	const upstreamUrl =
		UPSTREAM_ORIGIN + UPSTREAM_PATH_PREFIX + rest + (url.search || "");

	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

	// 浏览器对 <video> 的拖动进度 / 分段加载会带 Range；原样转给上游，
	// 上游支持就回 206，不支持时退回完整 200（不影响整段播放）。
	const upstreamHeaders = { Accept: "*/*" };
	const range = request.headers.get("range");
	if (range) upstreamHeaders.Range = range;

	try {
		const upstream = await fetch(upstreamUrl, {
			method: request.method,
			// 不带 Origin / Referer / Cookie，只声明预期内容类型。
			headers: upstreamHeaders,
			signal: controller.signal,
		});

		const headers = new Headers();
		for (const name of PASSTHROUGH_HEADERS) {
			const value = upstream.headers.get(name);
			if (value) {
				headers.set(name, value);
			}
		}
		for (const name of RANGE_RESPONSE_HEADERS) {
			const value = upstream.headers.get(name);
			if (value) {
				headers.set(name, value);
			}
		}
		if (!headers.has("accept-ranges")) {
			headers.set("Accept-Ranges", "bytes");
		}
		if (!headers.has("content-type")) {
			headers.set("Content-Type", contentTypeFor(rest));
		}
		headers.set("Cache-Control", cacheControlFor(rest));
		for (const [name, value] of Object.entries(OVERRIDDEN_HEADERS)) {
			headers.set(name, value);
		}

		// 流式透传响应体，图片/视频不整个读进内存；上游 404 / 416 等状态原样带回。
		return new Response(request.method === "HEAD" ? null : upstream.body, {
			status: upstream.status,
			headers,
		});
	} catch (error) {
		const aborted = error?.name === "AbortError";
		return new Response(aborted ? "Upstream Timeout" : "Bad Gateway", {
			status: aborted ? 504 : 502,
			...OVERRIDDEN_HEADERS,
		});
	} finally {
		clearTimeout(timer);
	}
}
