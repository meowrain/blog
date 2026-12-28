/**
 * img-bed-service HTTP 入口（内置 node:http，无外部框架）
 *
 *   POST /                      multipart：image（可重复）/ image[] / file / files + token
 *   POST /upload, /api/upload   同上（显式别名）
 *   GET  /api/i/<...>           从本地仓库图片目录只读直出（本地自测用，防路径穿越与符号链接逃逸）
 *   GET  /healthz               探活
 *   OPTIONS *                   CORS 预检
 *
 * 令牌来源三选一：表单字段 token、请求头 X-Img-Token、Authorization: Bearer <token>。
 * 请求头里有令牌会先验证（不读请求体）；表单令牌在解析 multipart 后验证。
 */

import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { loadConfig } from "./config.js";
import { createAuth, ensureRepo, syncRepo } from "./git.js";
import { tokenMatches, uploadBatch } from "./upload.js";

export const FILE_FIELDS = ["image", "image[]", "file", "files"];
/** 实况照片伴生视频字段（与 image 同批提交时可直接点名） */
export const LIVE_VIDEO_FIELDS = ["video", "liveVideo", "live_video"];
/** 实况照片标记字段：live=1 / true 时把本批 MOV 按顺序配给静帧 */
export const LIVE_FLAG_FIELD = "live";
export const UPLOAD_PATHS = new Set(["/", "/upload", "/api/upload"]);
/** 单次请求最多文件数默认值（IMG_MAX_FILES 可覆盖） */
export const DEFAULT_MAX_FILES = 20;
/** multipart 普通字段数量上限，防止构造大量字段拖慢解析 */
const MAX_FORM_PARTS = 200;

const MIME_BY_EXT = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".mov": "video/quicktime",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
};

/** 支持 Range 直出的扩展名（本地自测视频拖动进度用） */
const VIDEO_EXTENSIONS = new Set([".mov", ".mp4", ".webm"]);

export const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, HEAD, POST, OPTIONS",
  "access-control-allow-headers": "content-type, authorization, x-img-token",
  "access-control-max-age": "86400",
};

function json(res, body, status = 200) {
  if (res.headersSent || res.writableEnded) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    ...CORS_HEADERS,
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function fail(res, status, message) {
  json(res, { result: "failed", code: status, message }, status);
}

/**
 * 纯函数：解析请求目标，返回 pathname；畸形目标（如 `//[`、绝对 URI 解析失败、非 origin-form）返回 null。
 * 不用 `new URL(req.url, base)` 直接解析，是因为 `//xxx` 会被当成协议相对 URL 的主机名，
 * 且畸形输入会抛异常。
 */
export function parseRequestTarget(rawTarget) {
  const raw = String(rawTarget || "");
  if (!raw.startsWith("/")) return null;
  // `//host/path` 形式不是本站路径（且 `//[` 会让 new URL 抛错），直接拒绝
  if (raw.startsWith("//")) return null;
  const q = raw.indexOf("?");
  const rawPath = q === -1 ? raw : raw.slice(0, q);
  // 仅接受可打印 ASCII 与合法的百分号编码；其余交给 URL 规范化（会处理 `/./`、`/../` 等）
  try {
    const parsed = new URL(rawPath, "http://local");
    if (parsed.origin !== "http://local") return null;
    return parsed.pathname;
  } catch {
    return null;
  }
}

/** 读取请求体并施加总大小上限；超限抛 code=PAYLOAD_TOO_LARGE */
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number.parseInt(req.headers["content-length"] || "", 10);
    if (Number.isFinite(declared) && declared > limit) {
      req.resume();
      reject(Object.assign(new Error("请求体过大"), { code: "PAYLOAD_TOO_LARGE" }));
      return;
    }
    const chunks = [];
    let size = 0;
    let done = false;
    req.on("data", (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        done = true;
        chunks.length = 0;
        reject(Object.assign(new Error("请求体过大"), { code: "PAYLOAD_TOO_LARGE" }));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks));
    });
    req.on("error", (err) => {
      if (done) return;
      done = true;
      reject(err);
    });
  });
}

/** 只从请求头取令牌：X-Img-Token 或 Authorization: Bearer <token> */
export function tokenFromHeaders(headers = {}) {
  const header = headers["x-img-token"];
  if (typeof header === "string" && header.trim()) return header.trim();
  const auth = String(headers.authorization || "");
  const m = auth.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : "";
}

function tokenFromForm(form) {
  if (!form || typeof form.get !== "function") return "";
  const fromForm = form.get("token");
  return typeof fromForm === "string" && fromForm.trim() ? fromForm.trim() : "";
}

/** multipart 解析交给 Node 20+ 内置的 Request.formData */
async function parseMultipart(contentType, raw) {
  if (!/^multipart\/form-data\s*;/i.test(contentType) || !/boundary=/i.test(contentType)) return null;
  const request = new Request("http://local/upload", {
    method: "POST",
    headers: { "content-type": contentType },
    body: raw,
  });
  return request.formData();
}

/** 统计 multipart 的总 part 数（含普通字段与文件） */
function countParts(form) {
  let n = 0;
  for (const key of new Set([...form.keys()])) n += form.getAll(key).length;
  return n;
}

/** 按字段顺序收集文件；同一字段可重复出现多张。超过 maxFiles 由调用方报错。
 *  实况照片的伴生视频可以放 image 字段，也可以单独放 video/liveVideo 字段。 */
export async function collectFiles(form) {
  const files = [];
  for (const field of [...FILE_FIELDS, ...LIVE_VIDEO_FIELDS]) {
    const values = form.getAll(field);
    for (const value of values) {
      if (typeof value === "string") continue;
      if (typeof value.arrayBuffer !== "function") continue;
      const bytes = new Uint8Array(await value.arrayBuffer());
      files.push({ name: value.name || "", bytes });
    }
  }
  return files;
}

/** 从表单读取实况标记（live=1 / true / yes 等非假值视为开启） */
export function readLiveFlag(form) {
  if (!form || typeof form.get !== "function") return false;
  const value = form.get(LIVE_FLAG_FIELD);
  if (value === undefined || value === null || typeof value !== "string") return false;
  const raw = value.trim();
  return raw !== "" && !/^(0|false|no|off)$/i.test(raw);
}

/**
 * 解析 `/api/i/...` 相对图片目录的路径；非法（..、空段、NUL、越界、非法编码）返回 null。
 * 注意：解码后允许 `%` 等字符字面量（文件名可能含 %），但必须以 `..` 段形式判断穿越。
 */
export function resolveImageRequest(repoPath, imageDir, requestPath) {
  const prefix = "/api/i/";
  if (!requestPath.startsWith(prefix)) return null;
  let decoded;
  try {
    decoded = decodeURIComponent(requestPath.slice(prefix.length));
  } catch {
    return null;
  }
  if (!decoded || decoded.includes("\0") || decoded.startsWith("/")) return null;
  // 统一反斜杠再按段检查：拒绝 `..` 与 `.`，同时拒绝 Windows 风格分隔符
  const normalized = decoded.replace(/\\/g, "/");
  const segments = normalized.split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) return null;
  const rootAbs = path.resolve(repoPath, imageDir);
  const abs = path.resolve(rootAbs, ...segments);
  if (abs !== rootAbs && !abs.startsWith(rootAbs + path.sep)) return null;
  return { abs, ext: path.extname(abs).toLowerCase() };
}

/** 读取文件元信息（不跟随符号链接）；不是普通文件或不存在返回 null */
function lstatFile(abs) {
  try {
    const st = fs.lstatSync(abs);
    return st.isFile() && !st.isSymbolicLink() ? st : null;
  } catch {
    return null;
  }
}

/**
 * 只读直出本地仓库图片目录。
 * 安全：图片根目录与文件的真实路径都必须落在 realpath(repoPath) 内，
 * 且路径上每一级都不能是符号链接（防止 public/api/i 或其父目录是指向仓库外的链接）。
 */
async function serveLocalImage(req, res, config, pathname) {
  const resolved = resolveImageRequest(config.repoPath, config.imageDir, pathname);
  if (!resolved) {
    json(res, { error: "Not Found" }, 404);
    return;
  }
  let repoReal;
  let rootReal;
  let fileReal;
  let stat;
  try {
    repoReal = await fsp.realpath(config.repoPath);
    const rootAbs = path.resolve(config.repoPath, config.imageDir);
    // 逐级校验图片目录（相对仓库）没有符号链接
    let cur = path.resolve(config.repoPath);
    const rootStat = await fsp.lstat(cur);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw new Error("bad repo");
    for (const seg of config.imageDir.split("/").filter(Boolean)) {
      cur = path.join(cur, seg);
      const st = await fsp.lstat(cur);
      if (st.isSymbolicLink() || !st.isDirectory()) throw new Error("symlink in image dir");
    }
    rootReal = await fsp.realpath(rootAbs);
    if (rootReal !== repoReal && !rootReal.startsWith(repoReal + path.sep)) throw new Error("image dir outside repo");
    // 目标文件逐级校验：从图片根目录到目标的每一段都不能是符号链接
    let curFile = rootAbs;
    for (const seg of path.relative(rootAbs, resolved.abs).split(path.sep).filter(Boolean)) {
      curFile = path.join(curFile, seg);
      const st = await fsp.lstat(curFile);
      if (st.isSymbolicLink()) throw new Error("symlink target");
    }
    stat = await fsp.lstat(resolved.abs);
    if (!stat.isFile()) throw new Error("not file");
    fileReal = await fsp.realpath(resolved.abs);
    if (fileReal !== rootReal && !fileReal.startsWith(rootReal + path.sep)) throw new Error("file outside root");
  } catch {
    json(res, { error: "Not Found" }, 404);
    return;
  }

  const isIndex = resolved.ext === ".json" && path.basename(resolved.abs) === "images.json";
  const isVideo = VIDEO_EXTENSIONS.has(resolved.ext);
  const headers = {
    "content-type": MIME_BY_EXT[resolved.ext] || "application/octet-stream",
    // images.json 可能被频繁更新，不做长缓存；图片/视频内容不可变，长缓存
    "cache-control": isIndex ? "no-cache" : "public, max-age=604800, immutable",
    "accept-ranges": "bytes",
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, HEAD, OPTIONS",
    "x-content-type-options": "nosniff",
  };

  // 视频（MOV）需要 Range：不支持的客户端拿完整 200，支持的可按区间取，拖动进度条才正常
  const rangeHeader = typeof req.headers.range === "string" ? req.headers.range : "";
  const range = isVideo ? parseRangeHeader(rangeHeader, stat.size) : null;
  if (range === "invalid") {
    res.writeHead(416, { ...headers, "content-range": `bytes */${stat.size}` });
    res.end();
    return;
  }
  const start = range ? range.start : 0;
  const end = range ? range.end : stat.size - 1;
  const length = end - start + 1;

  if (req.method === "HEAD") {
    res.writeHead(range ? 206 : 200, {
      ...headers,
      "content-length": length,
      ...(range ? { "content-range": `bytes ${start}-${end}/${stat.size}` } : {}),
    });
    res.end();
    return;
  }
  res.writeHead(range ? 206 : 200, {
    ...headers,
    "content-length": length,
    ...(range ? { "content-range": `bytes ${start}-${end}/${stat.size}` } : {}),
  });
  if (length <= 0) {
    res.end();
    return;
  }
  await new Promise((resolve) => {
    const stream = fs.createReadStream(fileReal, length === stat.size ? undefined : { start, end });
    stream.on("error", () => {
      res.destroy();
      resolve();
    });
    stream.on("end", resolve);
    res.on("close", () => {
      stream.destroy();
      resolve();
    });
    stream.pipe(res);
  });
}

/**
 * 解析单段 Range 头（`bytes=start-end` / `bytes=start-` / `bytes=-suffix`）。
 * 返回 null（无 Range 或无法按字节处理，退回 200 整文件） / "invalid"（416） / { start, end }。
 */
export function parseRangeHeader(header, size) {
  const raw = String(header || "").trim();
  if (!raw) return null;
  const m = raw.match(/^bytes=(\d*)-(\d*)$/);
  if (!m) return null; // 多段或非 bytes 单位：退回整文件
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

/**
 * 处理单个请求（所有异常由外层包装统一兜底）。
 */
async function handleRequest(req, res, config, deps) {
  const { auth, log, env, sharpLoader } = deps;

  // 畸形请求目标返回 400 JSON，不能让 new URL 抛错
  const pathname = parseRequestTarget(req.url);
  if (pathname === null) {
    // 请求目标不是本站路径：丢弃剩余请求体并返回 400
    req.resume();
    fail(res, 400, "请求目标非法");
    return;
  }

  if (req.method === "OPTIONS") {
    res.writeHead(204, CORS_HEADERS);
    res.end();
    return;
  }

  if (req.method === "GET" && pathname === "/healthz") {
    json(res, { ok: true, repo: config.repoPath, branch: config.branch, baseUrl: config.baseUrl });
    return;
  }

  if ((req.method === "GET" || req.method === "HEAD") && pathname.startsWith("/api/i/")) {
    await serveLocalImage(req, res, config, pathname);
    return;
  }

  if (req.method !== "POST" || !UPLOAD_PATHS.has(pathname)) {
    req.resume();
    fail(res, 404, "Not Found");
    return;
  }

  // 鉴权前置：请求头带令牌就先验证，错误直接 403，不读请求体
  let authed = false;
  const headerToken = tokenFromHeaders(req.headers);
  if (headerToken) {
    if (!tokenMatches(headerToken, config.tokens)) {
      req.resume();
      fail(res, 403, "令牌错误");
      return;
    }
    authed = true;
  }

  // multipart 边界与字段头有开销：总请求体 = 单张上限 * 8 + 1MB 余量
  const bodyLimit = config.maxBytes * 8 + 1024 * 1024;
  let raw;
  try {
    raw = await readBody(req, bodyLimit);
  } catch (err) {
    const tooBig = err.code === "PAYLOAD_TOO_LARGE";
    if (tooBig) res.setHeader("connection", "close");
    fail(res, tooBig ? 413 : 400, tooBig ? "请求体过大" : `读取请求体失败: ${err.message}`);
    return;
  }

  let form;
  try {
    form = await parseMultipart(String(req.headers["content-type"] || ""), raw);
  } catch {
    form = null;
  }
  if (!form) {
    fail(res, 400, "请求体必须是 multipart/form-data");
    return;
  }

  if (!authed && !tokenMatches(tokenFromForm(form), config.tokens)) {
    fail(res, 403, "令牌错误");
    return;
  }

  if (countParts(form) > MAX_FORM_PARTS) {
    fail(res, 400, `multipart 字段数量过多（上限 ${MAX_FORM_PARTS}）`);
    return;
  }

  const files = await collectFiles(form);
  if (!files.length) {
    fail(res, 400, "缺少 image 字段");
    return;
  }
  const maxFiles = config.maxFiles || DEFAULT_MAX_FILES;
  if (files.length > maxFiles) {
    fail(res, 400, `单次最多上传 ${maxFiles} 张图片（本次 ${files.length} 张）`);
    return;
  }

  let batch;
  try {
    batch = await uploadBatch({
      config,
      files,
      live: readLiveFlag(form),
      auth,
      log,
      env,
      ...(sharpLoader ? { sharpLoader } : {}),
    });
  } catch (err) {
    const status = Number.isInteger(err?.status) ? err.status : 500;
    log(`上传失败: ${err.message}`);
    fail(res, status, err.message || "上传失败");
    return;
  }

  const results = batch.results;
  const ok = results.filter((r) => r.ok);
  if (!ok.length) {
    const first = results[0] || {};
    fail(res, first.status === 413 ? 413 : 400, first.error || "上传失败");
    return;
  }

  // 单张（含 1 静帧 + 1 MOV 的实况照片）：EasyImage 平铺结构
  if (results.length === 1) {
    const r = ok[0];
    const body = {
      result: "success",
      code: 200,
      url: r.url,
      srcName: r.srcName,
      thumbnail: r.thumbnail || "",
      size: r.size,
      commit: r.commit ? r.commit.slice(0, 7) : null,
      pushed: Boolean(r.pushed),
    };
    if (r.live) body.live = r.live;
    if (r.warnings?.length) body.warnings = r.warnings;
    json(res, body, 200);
    return;
  }

  // 多张：顶层给第一张的 url/srcName，完整结果在 files 数组里；整批一个 commit
  const body = {
    result: "success",
    code: 200,
    url: ok[0].url,
    srcName: ok[0].srcName,
    files: results.map((r) =>
      r.ok
        ? {
            result: "success",
            url: r.url,
            srcName: r.srcName,
            thumbnail: r.thumbnail || "",
            size: r.size,
            ...(r.live ? { live: r.live } : {}),
          }
        : { result: "failed", code: r.status || 400, message: r.error },
    ),
    commit: ok[0].commit ? ok[0].commit.slice(0, 7) : null,
    pushed: Boolean(ok[0].pushed),
  };
  if (ok[0].live) body.live = ok[0].live;
  if (ok[0].warnings?.length) body.warnings = ok[0].warnings;
  json(res, body, 200);
}

/**
 * 创建 HTTP 服务。deps.auth / deps.log / deps.sharpLoader 可在测试里注入。
 * 顶层兜底：任何未预期异常都记日志并返回 500 JSON（响应头已发出则只结束连接），不会产生 unhandled rejection。
 */
export function createServer(config, deps = {}) {
  const auth = deps.auth;
  const log = deps.log || (() => {});
  const env = deps.env || process.env;
  const sharpLoader = deps.sharpLoader;

  return http.createServer((req, res) => {
    // 底层 socket / 请求流错误只记录，不让 'error' 事件变成未处理异常
    req.on("error", (err) => log(`请求流错误: ${err.message}`));
    res.on("error", (err) => log(`响应流错误: ${err.message}`));

    Promise.resolve()
      .then(() => handleRequest(req, res, config, { auth, log, env, sharpLoader }))
      .catch((err) => {
        log(`未处理异常: ${err?.stack || err}`);
        try {
          if (!res.headersSent && !res.writableEnded) {
            fail(res, 500, "服务端内部错误");
          } else if (!res.writableEnded) {
            res.destroy();
          }
        } catch {
          try {
            res.destroy();
          } catch {
            /* 已不可写 */
          }
        }
      });
  });
}

/** 启动：校验配置 → 建立认证 → 确保仓库并校验分支 → 同步远端（失败不阻塞）→ 监听 */
export async function start(env = process.env, { log = console.log } = {}) {
  const config = loadConfig(env);
  const auth = createAuth({ gitToken: config.gitToken, cnbBin: config.cnbBin, env });
  log(`[img-bed] git 认证方式: ${auth.describe}`);
  await ensureRepo({ repoPath: config.repoPath, repoUrl: config.repoUrl, branch: config.branch, auth, env, log: (m) => log(`[img-bed] ${m}`) });
  await syncRepo({ repoPath: config.repoPath, branch: config.branch, auth, env, log: (m) => log(`[img-bed] ${m}`) });

  const server = createServer(config, { auth, log: (m) => log(`[img-bed] ${m}`), env });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, resolve);
  });
  log(`[img-bed] listening on http://${config.host}:${config.port}`);
  log(`[img-bed] repo=${config.repoPath} branch=${config.branch} baseUrl=${config.baseUrl} dir=${config.imageDir}`);
  log("[img-bed] POST /  (multipart: image + token)");
  return { server, config, auth };
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  start()
    .then(({ server }) => {
      const shutdown = (signal) => {
        console.log(`[img-bed] ${signal}, closing…`);
        server.close(() => process.exit(0));
        // 兜底：连接迟迟不关时强制退出
        setTimeout(() => process.exit(0), 5000).unref();
      };
      process.on("SIGINT", () => shutdown("SIGINT"));
      process.on("SIGTERM", () => shutdown("SIGTERM"));
    })
    .catch((err) => {
      console.error(`[img-bed] 启动失败: ${err.message}`);
      process.exit(1);
    });
}
