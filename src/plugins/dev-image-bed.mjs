import fs from "node:fs";
import path from "node:path";

/**
 * 本地开发用的图床中间件（只在 astro dev 生效，build 时被 apply:"serve" 丢掉）。
 *
 * 线上相册的图片走 EdgeOne Pages Function `functions/api/i/[[path]].js`
 * 代理到 CNB 图床仓库；`astro dev` 不跑 Pages Function，所以本地打开 /gallery/
 * 拿不到 images.json，也拿不到缩略图。这里把同一段路径直接映射到本地图床仓库的
 * public/api/i 目录，本地就能看到和线上一致的表现（包括 _t/ 缩略图、实况 .mov 视频）。
 *
 * 图床仓库位置：默认取兄弟目录 ../img-bed/public/api/i，
 * 想换位置用环境变量 GALLERY_BED_DIR 覆盖。目录不存在时中间件直接放行，
 * 行为跟加这个插件之前一样。
 */

const PREFIX = "/api/i/";

const CONTENT_TYPES = {
	webp: "image/webp",
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	avif: "image/avif",
	bmp: "image/bmp",
	svg: "image/svg+xml",
	ico: "image/x-icon",
	json: "application/json; charset=utf-8",
	heic: "image/heic",
	heif: "image/heif",
	mov: "video/quicktime",
	mp4: "video/mp4",
	webm: "video/webm",
};

/** 支持 Range 的扩展名（实况视频拖动进度用） */
const RANGE_EXTENSIONS = new Set(["mov", "mp4", "webm"]);

function contentTypeFor(filePath) {
	const ext = path.extname(filePath).slice(1).toLowerCase();
	return CONTENT_TYPES[ext] ?? "application/octet-stream";
}

/** 解析单段 Range 头；返回 null（无 Range 或不可按字节处理） / "invalid"（416） / { start, end } */
function parseRange(header, size) {
	const raw = String(header || "").trim();
	if (!raw) return null;
	const m = raw.match(/^bytes=(\d*)-(\d*)$/);
	if (!m) return null;
	if (size <= 0) return "invalid";
	const [, startStr, endStr] = m;
	if (!startStr && !endStr) return "invalid";
	let start;
	let end;
	if (!startStr) {
		const suffix = Number.parseInt(endStr, 10);
		if (!Number.isFinite(suffix) || suffix <= 0) return "invalid";
		start = Math.max(0, size - suffix);
		end = size - 1;
	} else {
		start = Number.parseInt(startStr, 10);
		end = endStr ? Number.parseInt(endStr, 10) : size - 1;
		if (!Number.isFinite(start) || start >= size) return "invalid";
		if (!Number.isFinite(end) || end >= size) end = size - 1;
		if (end < start) return "invalid";
	}
	return { start, end };
}

export function devImageBed(options = {}) {
	const bedDir = path.resolve(
		options.dir ?? process.env.GALLERY_BED_DIR ?? "../img-bed/public/api/i",
	);

	return {
		name: "dev-image-bed",
		apply: "serve",
		configureServer(server) {
			server.middlewares.use((req, res, next) => {
				const rawUrl = req.url ?? "";
				if (!rawUrl.startsWith(PREFIX)) return next();
				if (!fs.existsSync(bedDir)) return next();

				const pathname = rawUrl.split("?")[0];
				let rel;
				try {
					rel = decodeURIComponent(pathname.slice(PREFIX.length));
				} catch {
					return next();
				}
				if (!rel || rel.split("/").some((seg) => seg === ".." || seg === ".")) {
					return next();
				}

				const file = path.resolve(bedDir, rel);
				if (!file.startsWith(bedDir + path.sep) && file !== bedDir) {
					return next();
				}
				if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
					res.statusCode = 404;
					res.setHeader("Content-Type", "application/json; charset=utf-8");
					res.end('{"errcode": 404, "errmsg": "Not Found"}');
					return;
				}

				const stat = fs.statSync(file);
				const ext = path.extname(file).slice(1).toLowerCase();
				res.setHeader("Content-Type", contentTypeFor(file));
				res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
				res.setHeader("Access-Control-Allow-Origin", "*");
				// 本地图纸会随 npm run thumbs 变化，别让它进浏览器缓存
				res.setHeader("Cache-Control", "no-store");
				res.setHeader("Last-Modified", stat.mtime.toUTCString());
				res.setHeader(
					"Etag",
					`W/"${stat.size.toString(16)}-${Math.round(stat.mtimeMs).toString(16)}"`,
				);
				res.setHeader("Accept-Ranges", "bytes");

				// 视频（.mov 等）支持单段 Range；图片不解析 Range，走 200 整文件
				const range = RANGE_EXTENSIONS.has(ext)
					? parseRange(req.headers.range, stat.size)
					: null;
				if (range === "invalid") {
					res.statusCode = 416;
					res.setHeader("Content-Range", `bytes */${stat.size}`);
					res.end();
					return;
				}
				const start = range ? range.start : 0;
				const end = range ? range.end : stat.size - 1;
				const length = end - start + 1;
				const headers = {
					"Content-Length": length,
					"Content-Range": range
						? `bytes ${start}-${end}/${stat.size}`
						: undefined,
				};
				if (range) res.statusCode = 206;

				if (req.method === "HEAD") {
					res.setHeader("Content-Length", length);
					if (headers["Content-Range"]) {
						res.setHeader("Content-Range", headers["Content-Range"]);
					}
					res.end();
					return;
				}
				if (length <= 0) {
					res.end();
					return;
				}
				if (length === stat.size) {
					fs.createReadStream(file).pipe(res);
				} else {
					fs.createReadStream(file, { start, end }).pipe(res);
				}
			});
		},
	};
}

export default devImageBed;
