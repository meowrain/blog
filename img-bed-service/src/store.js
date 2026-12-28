/**
 * 落盘逻辑：与 piclist-cnb-img-bed-plugin / 图床仓库 generate-*.js 保持一致的规则。
 *
 *   原图   <imageDir>/YYYY/MM/DD/<name>.<ext>
 *   缩略图 <imageDir>/_t/YYYY/MM/DD/<name>.webp   （宽 400、质量 72、不放大、按 EXIF 旋转）
 *   索引   <imageDir>/images.json                 （增量维护，保留既有顺序）
 *
 * 这里不碰 git，只管文件，方便单测。
 * 安全：所有写入都逐级 lstat 拒绝符号链接目录/文件，文件用 O_EXCL 新建，索引走临时文件+rename。
 */

import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const NAME_CHARSET = "0123456789abcdefghijklmnopqrstuvwxyz";
/** images.json 不收录的目录：缩略图、回收站、缓存等 */
export const INDEX_IGNORE_DIRS = new Set(["_t", "recycle", "cache", "gallery-meow"]);
export const INDEX_IGNORE_FILES = new Set(["images.json", "index.html", "favicon.ico"]);
/** 画廊索引认的扩展名（仓库里可能已有 svg/bmp/ico 旧图） */
export const IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".gif", ".webp", ".svg", ".bmp", ".ico", ".avif", ".heic"]);
/** 实况照片的伴生视频（QuickTime MOV）：不单独进画廊索引，只按同 basename 配到静帧上 */
export const LIVE_VIDEO_EXTENSIONS = new Set([".mov"]);
/** 能压 webp 缩略图的源格式 */
export const THUMB_SOURCE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif", ".bmp"]);
export const THUMB_DIR = "_t";
export const THUMB_WIDTH = 400;
export const THUMB_QUALITY = 72;

/** 路径不安全（符号链接/非目录/被忽略等）时抛出的错误，带 code 方便上层区分 */
export class PathSafetyError extends Error {
  constructor(message) {
    super(message);
    this.name = "PathSafetyError";
    this.code = "UNSAFE_PATH";
  }
}

/* ------------------------------------------------------------ 图片类型嗅探 */

function ascii(bytes, start, end) {
  return String.fromCharCode(...bytes.subarray(start, end));
}

/** HEIC / HEIF 的 ISO BMFF brand（iPhone 实况照片的静帧常见） */
const HEIC_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs"]);

/**
 * 只认 magic bytes，输出 { ext, mime } 或 null。
 * 扩展名与 Content-Type 都是客户端说了算的，不可信；
 * svg 一律拒绝（可带脚本）；heic 与 mov 只做类型识别（是否接受由 upload 校验，
 * heic 仅作为实况照片静帧接受），返回值与普通图片结构一致。
 */
export function sniffImage(bytes) {
  if (!bytes || bytes.length < 12) return null;
  // 兼容 Uint8Array（multipart 解析拿到的就是 Uint8Array，没有 readUInt32BE）
  const b = Buffer.isBuffer(bytes)
    ? bytes
    : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 &&
    b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a
  ) {
    return { ext: ".png", mime: "image/png" };
  }
  // JPEG: FF D8 FF
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    return { ext: ".jpg", mime: "image/jpeg" };
  }
  // GIF: GIF87a / GIF89a
  if (ascii(b, 0, 6) === "GIF87a" || ascii(b, 0, 6) === "GIF89a") {
    return { ext: ".gif", mime: "image/gif" };
  }
  // WebP: RIFF....WEBP
  if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WEBP") {
    return { ext: ".webp", mime: "image/webp" };
  }
  // ISO BMFF ftyp box：AVIF / QuickTime MOV / HEIC 共用同一种容器头。
  if (ascii(b, 4, 8) === "ftyp") {
    const size = b.readUInt32BE(0);
    if (size >= 16 && size <= b.length && size <= 512) {
      const major = ascii(b, 8, 12);
      const brands = [major];
      // major brand 之后：4 字节 minor version，然后 4 字节一组兼容 brand
      for (let off = 16; off + 4 <= size; off += 4) brands.push(ascii(b, off, off + 4));
      // avif 优先判定（兼容 brand 常同时带 mif1，不能被 HEIC 分支抢走）
      if (brands.some((x) => x === "avif" || x === "avis")) {
        return { ext: ".avif", mime: "image/avif" };
      }
      // QuickTime MOV：主 brand `qt  `（4 字节含两个尾空格）
      if (major === "qt  " || brands.includes("qt  ")) {
        return { ext: ".mov", mime: "video/quicktime" };
      }
      // HEIC / HEIF：heic/heix/hevc/hevx 等，或通用 mif1/msf1 容器
      if (HEIC_BRANDS.has(major) || brands.some((x) => HEIC_BRANDS.has(x)) || major === "mif1" || major === "msf1") {
        return { ext: ".heic", mime: "image/heic" };
      }
    }
  }
  return null;
}

/* -------------------------------------------------------------- 文件名处理 */

export function randomName(len = 6) {
  const bytes = crypto.randomBytes(len);
  let out = "";
  for (let i = 0; i < len; i++) out += NAME_CHARSET[bytes[i] % NAME_CHARSET.length];
  return out;
}

export function dateParts(d = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return { year: String(d.getFullYear()), month: pad(d.getMonth() + 1), day: pad(d.getDate()) };
}

/**
 * 原始文件名 -> 可安全落盘的基名（不含扩展名）。
 * 去掉路径分隔符、控制字符、Windows 非法字符、URL 保留字符（# % ? & = [ ] 等）与首尾点/横线/空白，
 * 空白转 `-`；中文等 Unicode 字符保留。结果为空时退回 "image"。
 */
export function sanitizeBaseName(name) {
  const raw = String(name ?? "");
  // 无论客户端传的是 / 还是 \ 路径，都只取最后一段
  const leaf = raw.split(/[\\/]/).pop() || "";
  const base = leaf.replace(/\.[^.]*$/, "");
  const cleaned = base
    .replace(/[\\/:*?"<>|#%&?=\[\]\u0000-\u001f\u007f]/g, "-")
    .replace(/\s+/g, "-")
    .replace(/^[.\-\s]+/, "")
    .slice(0, 80)
    .replace(/[.\-\s]+$/, "");
  return cleaned || "image";
}

/** 原图文件名 -> 对应缩略图文件名（基名相同，扩展名换成 .webp） */
export function thumbNameFor(name) {
  return String(name).replace(/\.[^./]+$/, ".webp");
}

/** 不跟随符号链接判断路径是否存在（悬空符号链接也算存在）；非 ENOENT 的错误按"已占用"处理 */
export function existsNoFollow(absPath) {
  try {
    fs.lstatSync(absPath);
    return true;
  } catch (err) {
    if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) return false;
    return true;
  }
}

/**
 * 在目标目录里挑一个未被占用的文件名。
 *   keepName=true：清洗后的原名，重名追加 -<6位随机>
 *   keepName=false：<6位随机>-1.<ext>
 * 占用判断：lstat（不跟随符号链接，悬空链接也算占用）、reserved（同批已选名字与其缩略图名）、
 * 以及 thumbDir 下同名 .webp（a.png 与 a.jpg 的缩略图都叫 a.webp，必须错开）。
 */
export function pickName(dir, { keepName, originalName, ext, reserved, thumbDir, isTaken } = {}) {
  const taken = (name) => {
    const t = thumbNameFor(name);
    if (reserved && (reserved.has(name) || reserved.has(t))) return true;
    if (existsNoFollow(path.join(dir, name))) return true;
    if (thumbDir && existsNoFollow(path.join(thumbDir, t))) return true;
    // 额外占用判断：实况照片要让静帧与同 basename 的 .mov 一起可用
    if (typeof isTaken === "function" && isTaken(name)) return true;
    return false;
  };
  if (!keepName) {
    let name;
    do {
      name = `${randomName(6)}-1${ext}`;
    } while (taken(name));
    return name;
  }
  const base = sanitizeBaseName(originalName);
  const first = `${base}${ext}`;
  if (!taken(first)) return first;
  let name;
  do {
    name = `${base}-${randomName(6)}${ext}`;
  } while (taken(name));
  return name;
}

/** `<imageDir>/YYYY/MM/DD/x.jpg` -> `<imageDir>/_t/YYYY/MM/DD/x.webp`；不在图片目录下返回 null */
export function thumbPathFor(imageDir, relPath) {
  const prefix = `${String(imageDir).replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")}/`;
  const posix = String(relPath).replace(/\\/g, "/");
  if (!posix.startsWith(prefix)) return null;
  return `${prefix}${THUMB_DIR}/${posix.slice(prefix.length).replace(/\.[^./]+$/, ".webp")}`;
}

/* -------------------------------------------------------------- URL 与外链 */

/**
 * 仓库内路径 -> 站点路径：去掉开头的 `public/`，每个路径段 encodeURIComponent（保留 `/`）。
 * 例如 public/api/i/2026/01/05/a.png -> /api/i/2026/01/05/a.png；
 * 自定义目录 images/gallery/... -> /images/gallery/...。
 */
export function repoRelToUrlPath(repoRelPath) {
  const segs = String(repoRelPath)
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "")
    .split("/")
    .filter(Boolean);
  const out = segs[0] === "public" && segs.length > 1 ? segs.slice(1) : segs;
  return `/${out.map((s) => encodeURIComponent(s)).join("/")}`;
}

/** 仓库内路径 -> 完整外链 */
export function publicUrl(baseUrl, repoRelPath) {
  return `${String(baseUrl).replace(/\/+$/, "")}${repoRelToUrlPath(repoRelPath)}`;
}

/* -------------------------------------------------------------- 安全落盘 */

/**
 * 逐级确保 rootAbs 下的相对目录存在，且路径上没有任何符号链接（或非目录）。
 * 缺失的目录逐级 mkdir（不带 recursive，每建一级后 lstat 复核）。返回最终绝对路径。
 */
export function ensureSafeDir(rootAbs, relDir) {
  const root = path.resolve(rootAbs);
  let cur = root;
  const segments = String(relDir ?? "").replace(/\\/g, "/").split("/").filter(Boolean);
  for (const seg of segments) {
    if (seg === "." || seg === "..") throw new PathSafetyError(`非法目录段: ${seg}`);
    cur = path.join(cur, seg);
    let st;
    try {
      st = fs.lstatSync(cur);
    } catch (err) {
      if (!err || err.code !== "ENOENT") throw err;
      fs.mkdirSync(cur);
      st = fs.lstatSync(cur);
    }
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new PathSafetyError(`拒绝不安全路径（符号链接或非目录）: ${cur}`);
    }
  }
  return cur;
}

/** 以 O_EXCL 新建文件写入，绝不跟随已存在的符号链接或覆盖已有文件 */
export function writeFileExclusive(absPath, data) {
  fs.writeFileSync(absPath, data, { flag: "wx" });
}

/* ---------------------------------------------------------------- 缩略图 */

let sharpLoaderTried = false;
let sharpModule = null;

/**
 * 尝试加载 sharp（可选依赖）。找不到时返回 null。
 * 顺序：正常的包解析（沿目录向上，博客仓库的 node_modules 即可找到）→
 * 环境变量 IMG_SHARP_PATH（sharp 包目录或入口文件，便于非常规部署/测试时显式指定）。
 */
export async function loadSharp() {
  if (sharpLoaderTried) return sharpModule;
  sharpLoaderTried = true;
  try {
    const mod = await import("sharp");
    sharpModule = mod.default || mod;
    return sharpModule;
  } catch {
    /* 继续尝试显式路径 */
  }
  const explicit = String(process.env.IMG_SHARP_PATH || "").trim();
  if (explicit) {
    try {
      const abs = path.resolve(explicit);
      let loaded;
      if (fs.statSync(abs).isDirectory()) {
        loaded = createRequire(path.join(abs, "package.json"))(abs);
      } else {
        loaded = await import(pathToFileURL(abs).href);
        loaded = loaded.default || loaded;
      }
      sharpModule = loaded;
      return sharpModule;
    } catch {
      /* 忽略，按不可用处理 */
    }
  }
  sharpModule = null;
  return sharpModule;
}

/** 仅供测试：清空 sharp 加载缓存 */
export function resetSharpCache() {
  sharpLoaderTried = false;
  sharpModule = null;
}

/**
 * 用 ffmpeg 抽视频首帧为 PNG Buffer（HEIC 静帧 sharp 解不了时，用配对 MOV 的首帧做缩略图）。
 * 失败抛错，由调用方记为 warning 不阻断上传。
 */
export async function extractFirstFrame(videoAbs, { ffmpegBin = "ffmpeg", timeoutMs = 15000 } = {}) {
  const { execFile } = await import("node:child_process");
  return new Promise((resolve, reject) => {
    execFile(
      ffmpegBin,
      ["-v", "error", "-ss", "0", "-i", videoAbs, "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "-"],
      { encoding: "buffer", timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 },
      (err, stdout) => {
        if (err) {
          reject(err);
          return;
        }
        if (!stdout || stdout.length === 0) {
          reject(new Error("ffmpeg 未输出首帧"));
          return;
        }
        resolve(stdout);
      },
    );
  });
}

/**
 * 用 sharp 生成 400px 宽 webp 缩略图（不放大、按 EXIF 方向旋转）。
 * 安全：传入 root 时逐级校验目标目录无符号链接；目标本身若是符号链接/目录则拒绝；
 * 临时文件用 O_EXCL 新建后再 rename 原子替换。
 * src 可以是文件路径或 Buffer（实况照片从 MOV 抽帧后直接传 PNG Buffer）。
 */
export async function writeThumb(sharp, srcAbs, dstAbs, width = THUMB_WIDTH, quality = THUMB_QUALITY, { root } = {}) {
  const dir = path.dirname(path.resolve(dstAbs));
  if (root) {
    const rel = path.relative(path.resolve(root), dir);
    if (rel.startsWith("..") || path.isAbsolute(rel)) throw new PathSafetyError(`缩略图目录越界: ${dir}`);
    ensureSafeDir(root, rel);
  } else {
    fs.mkdirSync(dir, { recursive: true });
    const dirStat = fs.lstatSync(dir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) throw new PathSafetyError(`拒绝不安全缩略图目录: ${dir}`);
  }
  // 目标已存在且是符号链接/目录时拒绝（不沿链接写，也不静默覆盖）
  let dstStat = null;
  try {
    dstStat = fs.lstatSync(dstAbs);
  } catch (err) {
    if (!err || err.code !== "ENOENT") throw err;
  }
  if (dstStat && (dstStat.isSymbolicLink() || !dstStat.isFile())) {
    throw new PathSafetyError(`拒绝覆盖不安全目标: ${dstAbs}`);
  }

  const buffer = await sharp(srcAbs, { failOn: "none" })
    .rotate()
    .resize({ width, withoutEnlargement: true })
    .webp({ quality })
    .toBuffer();
  const tmp = `${dstAbs}.${process.pid}.${randomName(4)}.tmp`;
  writeFileExclusive(tmp, buffer);
  try {
    // rename 前再确认一次目标没被换成符号链接
    try {
      const again = fs.lstatSync(dstAbs);
      if (again.isSymbolicLink() || !again.isFile()) throw new PathSafetyError(`拒绝覆盖不安全目标: ${dstAbs}`);
    } catch (err) {
      if (!err || err.code !== "ENOENT") throw err;
    }
    fs.renameSync(tmp, dstAbs);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* 清理失败不掩盖原始错误 */
    }
    throw err;
  }
  return buffer.length;
}

/* -------------------------------------------------------------- 画廊索引 */

function walkImages(dir, root, out, isRoot = false) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    // 只有不存在的目录（根目录不存在 = 空画廊；子目录被并发删除 = 跳过）才当作空，
    // 权限不足等其它读目录错误必须向上抛，避免静默写出残缺的 images.json。
    if (err && err.code === "ENOENT") return out;
    throw err;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (INDEX_IGNORE_DIRS.has(entry.name)) continue;
      walkImages(path.join(dir, entry.name), root, out);
      continue;
    }
    if (INDEX_IGNORE_FILES.has(entry.name)) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (!IMAGE_EXTENSIONS.has(ext) && !LIVE_VIDEO_EXTENSIONS.has(ext)) continue;
    out.push(path.relative(root, path.join(dir, entry.name)).replace(/\\/g, "/"));
  }
  return out;
}

/**
 * 只认 `<年>/<月>/<日>/<文件名>.<ext>`，锚住开头，避免 _t/ 等子目录混进索引。
 * url 与上传响应走同一套规则：去掉 public/ 前缀、逐段 encodeURIComponent；
 * 默认 imageDir=public/api/i 时就是历史兼容的 /api/i/YYYY/MM/DD/<name>。
 */
export function parseImagePath(relativePath, imageDir = "public/api/i") {
  const match = String(relativePath).match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})\/([^/]+)\.([^/.]+)$/);
  if (!match) return null;
  const [, year, month, day, filename, ext] = match;
  const mm = month.padStart(2, "0");
  const dd = day.padStart(2, "0");
  const dir = String(imageDir).replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  return {
    url: repoRelToUrlPath(`${dir}/${year}/${mm}/${dd}/${filename}.${ext}`),
    filename: `${filename}.${ext}`,
    year,
    month: mm,
    day: dd,
    date: `${year}-${mm}-${dd}`,
  };
}

/**
 * 扫描图片目录，返回 Map<url, meta>；目录不存在视为空，其它读目录错误向上抛。
 * 实况照片的伴生 .mov 不单独成条目，按「同目录同 basename」配到静帧条目的
 * `live: { video }` 字段（重建索引时配对关系不丢）。
 */
export function scanImages(imageDirAbs, imageDir = "public/api/i") {
  const present = new Map();
  const videos = new Map();
  const images = [];
  for (const rel of walkImages(imageDirAbs, imageDirAbs, [], true)) {
    const parsed = parseImagePath(rel, imageDir);
    if (!parsed) continue;
    const ext = path.extname(rel).toLowerCase();
    if (LIVE_VIDEO_EXTENSIONS.has(ext)) {
      const key = rel.slice(0, -ext.length).toLowerCase();
      if (!videos.has(key)) videos.set(key, parsed.url);
      continue;
    }
    images.push({ rel, parsed });
  }
  for (const { rel, parsed } of images) {
    const key = rel.replace(/\.[^./]+$/, "").toLowerCase();
    const video = videos.get(key);
    if (video) parsed.live = { video };
    present.set(parsed.url, parsed);
  }
  return present;
}

function readIndex(indexAbs) {
  let raw;
  try {
    raw = fs.readFileSync(indexAbs, "utf-8");
  } catch (err) {
    if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) return [];
    throw err;
  }
  try {
    const data = JSON.parse(raw);
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function assertNotSymlink(absPath) {
  let st;
  try {
    st = fs.lstatSync(absPath);
  } catch (err) {
    if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) return;
    throw err;
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new PathSafetyError(`拒绝读写不安全的索引文件: ${absPath}`);
  }
}

/**
 * 增量维护 images.json：保留既有条目顺序（避免每次上传造成整文件 diff），
 * 删掉磁盘上已不存在的条目，新图按日期倒序插入（同一天的新图插在同日期既有条目之后，
 * 因为插入条件是 `out[i].date >= parsed.date` 时继续后移）。
 * 安全：images.json 若是符号链接直接抛错；写入用临时文件（O_EXCL）+ rename 原子替换。
 * 返回 { total, added, removed, changed }。
 */
export function updateIndex(imageDirAbs, { imageDir = "public/api/i", root } = {}) {
  const imageAbs = path.resolve(imageDirAbs);
  if (root) {
    const rel = path.relative(path.resolve(root), imageAbs);
    if (rel.startsWith("..") || path.isAbsolute(rel)) throw new PathSafetyError(`图片目录越界: ${imageAbs}`);
    ensureSafeDir(root, rel);
  }
  const indexAbs = path.join(imageAbs, "images.json");
  assertNotSymlink(indexAbs);

  const present = scanImages(imageAbs, imageDir);
  const prev = readIndex(indexAbs);

  const seen = new Set();
  const kept = [];
  for (const entry of prev) {
    if (!entry || typeof entry.url !== "string" || seen.has(entry.url) || !present.has(entry.url)) continue;
    seen.add(entry.url);
    kept.push(present.get(entry.url));
  }

  const out = kept.slice();
  const added = [];
  for (const [url, parsed] of present) {
    if (seen.has(url)) continue;
    added.push(parsed);
    seen.add(url);
  }
  for (const parsed of added) {
    let i = 0;
    while (i < out.length && out[i].date >= parsed.date) i++;
    out.splice(i, 0, parsed);
  }

  const serialized = JSON.stringify(out, null, 2);
  const before = JSON.stringify(prev, null, 2);
  const changed = serialized !== before;
  if (changed) {
    // 写盘前再确认一次不是符号链接（防止检查后被替换）
    assertNotSymlink(indexAbs);
    const tmp = `${indexAbs}.${process.pid}.${randomName(4)}.tmp`;
    writeFileExclusive(tmp, serialized);
    try {
      assertNotSymlink(indexAbs);
      fs.renameSync(tmp, indexAbs);
    } catch (err) {
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* 清理失败不掩盖原始错误 */
      }
      throw err;
    }
  }
  return { total: out.length, added: added.length, removed: prev.length - kept.length, changed };
}
