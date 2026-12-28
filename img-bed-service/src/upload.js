/**
 * 上传编排：校验 → 落盘 → 缩略图 → 画廊索引 → commit + push。
 * 不做 HTTP 解析，方便直接单测。
 *
 * 安全：所有写盘都经 store 的 ensureSafeDir / O_EXCL 新建，逐级拒绝符号链接；
 * 落盘前先预检仓库路径，发现符号链接或非目录直接报错，不在仓库外/链接目标处写任何文件。
 *
 * 实况照片（Live Photo）约定：
 *   - 一次 multipart 里同时传静帧（jpg/png/webp/gif/avif/heic）与伴生视频（.mov）。
 *   - 配对方式：① 原始文件名去扩展名、忽略大小写后相同（IMG_KEEP_NAME=1 时最直观）；
 *     ② 表单带 live=1 / live=true 时，按出现顺序把未按名字配对的 MOV 配给同批未配对的静帧。
 *   - 配对成功后 MOV 跟随静帧的最终 basename 落盘：<name>.<stillExt> + <name>.mov，
 *     响应与 images.json 里该静帧条目带 `live: { video: "<MOV 外链>" }`。
 *   - 单独上传的 .mov 与没配上 MOV 的 .heic 返回失败项（不落盘、不阻断同批其它文件）。
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { commitAndPush, withRepoLock } from "./git.js";
import {
  PathSafetyError,
  THUMB_SOURCE_EXTENSIONS,
  dateParts,
  ensureSafeDir,
  existsNoFollow,
  extractFirstFrame,
  loadSharp,
  pickName,
  publicUrl,
  repoRelToUrlPath,
  sniffImage,
  thumbPathFor,
  updateIndex,
  writeFileExclusive,
  writeThumb,
} from "./store.js";

/** 普通静帧（可直接单张上传） */
const STILL_IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".gif", ".webp", ".avif"]);
/** HEIC 只作为实况照片的静帧接受（浏览器直出兼容性差） */
const HEIC_EXTENSIONS = new Set([".heic"]);
/** 伴生视频：QuickTime MOV */
const LIVE_VIDEO_EXTENSIONS = new Set([".mov"]);
/** 表单字段：live=1 / true / yes 表示这批按实况照片处理 */
const LIVE_FLAG_FIELD = "live";
const UNSUPPORTED_TYPE_ERROR =
  "不支持的图片类型（只接受 png / jpeg / webp / gif / avif；实况照片可带 .mov 伴生视频或 .heic 静帧）";

/** 把请求令牌与配置令牌做 timing-safe 比较；任一匹配即通过 */
export function tokenMatches(provided, allowed) {
  const given = Buffer.from(String(provided || "").trim(), "utf8");
  if (!given.length) return false;
  let hit = false;
  for (const candidate of allowed || []) {
    const b = Buffer.from(String(candidate || "").trim(), "utf8");
    // timingSafeEqual 要求等长：先补齐到同一长度再比，避免按长度短路泄漏信息
    const len = Math.max(given.length, b.length);
    const pa = Buffer.alloc(len);
    const pb = Buffer.alloc(len);
    given.copy(pa);
    b.copy(pb);
    const equal = crypto.timingSafeEqual(pa, pb) && given.length === b.length;
    if (equal) hit = true;
  }
  return hit;
}

/** 兼容导出：rel（仓库内路径）→ 外链 URL（去掉 public/ 前缀，逐段编码） */
export { publicUrl };

export class UploadError extends Error {
  constructor(message, status = 500) {
    super(message);
    this.name = "UploadError";
    this.status = status;
  }
}

/** 配对键：原始文件名最后一段去掉扩展名，忽略大小写 */
function pairKey(name) {
  const leaf = String(name || "").replace(/\\/g, "/").split("/").pop() || "";
  return leaf.replace(/\.[^.]*$/, "").trim().toLowerCase();
}

/** 已通过 magic bytes 校验的 kind → 角色：still（jpg 等）/ heic（仅实况静帧）/ video（伴生 MOV） / null */
function roleOf(kind) {
  if (STILL_IMAGE_EXTENSIONS.has(kind.ext)) return "still";
  if (HEIC_EXTENSIONS.has(kind.ext)) return "heic";
  if (LIVE_VIDEO_EXTENSIONS.has(kind.ext)) return "video";
  return null;
}

/** 预检：仓库内图片目录、当天日期目录、_t 缩略图目录、images.json 都不能是符号链接或非目录 */
function preflightTargets(repoPath, imageDir, dayParts, { needThumb, needIndex }) {
  const repoAbs = path.resolve(repoPath);
  const rootStat = fs.lstatSync(repoAbs);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new PathSafetyError(`仓库路径不是普通目录: ${repoAbs}`);
  }
  // 图片目录逐级检查（不创建；不存在则后续 ensureSafeDir 再建）
  let cur = repoAbs;
  for (const seg of `${imageDir}/${dayParts.year}/${dayParts.month}/${dayParts.day}`.split("/").filter(Boolean)) {
    cur = path.join(cur, seg);
    let st;
    try {
      st = fs.lstatSync(cur);
    } catch (err) {
      if (err && err.code === "ENOENT") break; // 后面的层级不存在，等创建时逐级复核
      throw err;
    }
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new PathSafetyError(`拒绝不安全路径（符号链接或非目录）: ${cur}`);
    }
  }
  if (needThumb) {
    cur = path.resolve(repoAbs, imageDir);
    // 若图片目录尚不存在，下面的 _t 也一定不存在
    let baseExists = existsNoFollow(cur);
    for (const seg of ["_t", dayParts.year, dayParts.month, dayParts.day]) {
      if (!baseExists) break;
      cur = path.join(cur, seg);
      let st;
      try {
        st = fs.lstatSync(cur);
      } catch (err) {
        if (err && err.code === "ENOENT") {
          baseExists = false;
          break;
        }
        throw err;
      }
      if (st.isSymbolicLink() || !st.isDirectory()) {
        throw new PathSafetyError(`拒绝不安全缩略图路径（符号链接或非目录）: ${cur}`);
      }
    }
  }
  if (needIndex) {
    const idx = path.resolve(repoAbs, imageDir, "images.json");
    try {
      const st = fs.lstatSync(idx);
      if (st.isSymbolicLink() || !st.isFile()) {
        throw new PathSafetyError(`拒绝不安全的索引文件: ${idx}`);
      }
    } catch (err) {
      if (!err || (err.code !== "ENOENT" && err.code !== "ENOTDIR")) throw err;
    }
  }
}

/**
 * 上传一批图片 / 实况照片。整批只产生一个 commit。
 * 返回 { results: Array<...> }；致命错误（路径不安全、必要文件被忽略、git 失败等）以 UploadError 抛出（带 status）。
 */
export async function uploadBatch({ config, files, live = false, now = new Date(), auth, log = () => {}, env = process.env, sharpLoader = loadSharp }) {
  const { year, month, day } = dateParts(now);
  const imageDirAbs = path.join(config.repoPath, config.imageDir);
  const targetRelDir = `${config.imageDir}/${year}/${month}/${day}`;
  const targetAbsDir = path.join(config.repoPath, targetRelDir);
  const thumbRelDir = `${config.imageDir}/_t/${year}/${month}/${day}`;
  const thumbAbsDir = path.join(config.repoPath, thumbRelDir);

  return withRepoLock(async () => {
    try {
      return await doUpload();
    } catch (err) {
      if (err instanceof UploadError) throw err;
      // 路径安全错误 / 必要文件被忽略等属于服务端拒绝，统一转成带状态码的错误
      if (err instanceof PathSafetyError) throw new UploadError(err.message, 500);
      throw err;
    }
  });

  async function doUpload() {
    // 0) 落盘前预检：任何一级目录/索引是符号链接都直接失败，不往仓库外写东西
    preflightTargets(config.repoPath, config.imageDir, { year, month, day }, {
      needThumb: config.thumb,
      needIndex: config.buildIndex !== false,
    });

    // 1) 校验并确定角色（先全部校验，再按配对关系落盘）
    //    同时记录每个输入在响应中的顺序位置，保证逐项结果与客户端提交顺序一致。
    ensureSafeDir(config.repoPath, targetRelDir);
    const written = [];
    const resultSlots = new Array(files.length).fill(null);
    // reserved 同时记录已选原图名、对应缩略图名与实况伴生 .mov 名
    const reserved = new Set();
    const reserve = (name) => {
      reserved.add(name);
      reserved.add(name.replace(/\.[^./]+$/, ".webp"));
    };

    const staged = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const bytes = file.bytes instanceof Uint8Array ? file.bytes : new Uint8Array(file.bytes || []);
      if (bytes.length === 0) {
        resultSlots[i] = { ok: false, status: 400, error: "空文件" };
        continue;
      }
      // 先判类型再判大小：非图片报「类型不支持」比报「超大」更准确
      const kind = sniffImage(bytes);
      const role = kind ? roleOf(kind) : null;
      if (!kind || !role) {
        resultSlots[i] = { ok: false, status: 400, error: UNSUPPORTED_TYPE_ERROR };
        continue;
      }
      if (bytes.length > config.maxBytes) {
        resultSlots[i] = {
          ok: false,
          status: 413,
          error: `图片超过单张上限 ${config.maxBytes} 字节（${(bytes.length / 1024 / 1024).toFixed(2)}MB）`,
        };
        continue;
      }
      staged.push({ file, bytes, kind, role, key: pairKey(file.name), video: null, index: i });
    }

    // 2) 实况配对：同一 basename 优先（MOV 自动配给静帧、无需额外字段），其次 live 标记按顺序配
    const stills = staged.filter((s) => s.role !== "video");
    const videos = staged.filter((s) => s.role === "video");
    const unpairedVideos = [];
    for (const video of videos) {
      const target =
        stills.find((s) => !s.video && s.key && s.key === video.key) ??
        (live ? stills.find((s) => !s.video) : undefined);
      if (target) target.video = video;
      else unpairedVideos.push(video);
    }
    if (live && unpairedVideos.length) {
      for (const video of unpairedVideos) {
        const target = stills.find((s) => !s.video);
        if (!target) break;
        target.video = video;
      }
    }
    for (const still of stills) {
      if (still.role === "heic" && !still.video) {
        still.rejected = true;
        resultSlots[still.index] = {
          ok: false,
          status: 400,
          error: "HEIC 仅作为实况照片静帧接受，需要同时上传配对的 .mov 伴生视频",
        };
      }
    }
    for (const video of videos) {
      if (!stills.some((s) => s.video === video)) {
        resultSlots[video.index] = { ok: false, status: 400, error: "MOV 仅作为实况照片伴生视频接受，需要同时上传配对的静帧" };
      }
    }

    const retryExclusive = (destAbs, bytes) => {
      try {
        writeFileExclusive(destAbs, bytes);
      } catch (err) {
        if (err && err.code === "EEXIST") throw new UploadError(`目标文件已存在: ${path.basename(destAbs)}`, 409);
        throw err;
      }
    };

    // 3) 静帧落盘；带 MOV 的静帧先占下同一个 basename，再一起写静帧与 .mov
    for (const still of stills) {
      if (still.rejected) continue;
      const ext = still.kind.ext;
      let name = "";
      let destAbs = "";
      let mvName = "";

      if (still.video) {
        for (let attempt = 0; attempt < 6; attempt++) {
          const candidate = pickName(targetAbsDir, {
            keepName: config.keepName,
            originalName: still.file.name,
            ext,
            reserved,
            thumbDir: config.thumb ? thumbAbsDir : null,
            // 静帧与 MOV 必须同名：同名 .mov 已存在就换名
            isTaken: (n) => existsNoFollow(path.join(targetAbsDir, `${n.replace(/\.[^./]+$/, "")}.mov`)),
          });
          const candidateMov = `${candidate.replace(/\.[^./]+$/, "")}.mov`;
          if (reserved.has(candidateMov) || existsNoFollow(path.join(targetAbsDir, candidateMov))) continue;
          if (config.thumb && existsNoFollow(path.join(thumbAbsDir, `${candidate.replace(/\.[^./]+$/, "")}.webp`))) continue;
          try {
            writeFileExclusive(path.join(targetAbsDir, candidate), still.bytes);
          } catch (err) {
            if (err && err.code === "EEXIST") {
              // 抢占失败：把候选名记进 reserved 后再换名，避免一直挑到同一个
              reserved.add(candidate);
              reserved.add(candidateMov);
              continue;
            }
            throw err;
          }
          name = candidate;
          destAbs = path.join(targetAbsDir, candidate);
          mvName = candidateMov;
          reserve(candidate);
          reserved.add(mvName);
          break;
        }
        if (!name) throw new Error("无法为实况照片分配唯一文件名");
      } else {
        for (let attempt = 0; attempt < 6; attempt++) {
          const candidate = pickName(targetAbsDir, {
            keepName: config.keepName,
            originalName: still.file.name,
            ext,
            reserved,
            thumbDir: config.thumb ? thumbAbsDir : null,
          });
          try {
            writeFileExclusive(path.join(targetAbsDir, candidate), still.bytes);
          } catch (err) {
            if (err && err.code === "EEXIST") {
              reserved.add(candidate);
              continue;
            }
            throw err;
          }
          name = candidate;
          destAbs = path.join(targetAbsDir, candidate);
          reserve(name);
          break;
        }
        if (!name) throw new Error("无法分配唯一文件名");
      }

      const rel = `${targetRelDir}/${name}`;
      const entry = {
        ok: true,
        url: publicUrl(config.baseUrl, rel),
        srcName: name,
        thumbnail: "",
        size: still.bytes.length,
        path: rel,
      };
      if (still.video) {
        const mvAbs = path.join(targetAbsDir, mvName);
        retryExclusive(mvAbs, still.video.bytes);
        const mvRel = `${targetRelDir}/${mvName}`;
        entry.live = { video: publicUrl(config.baseUrl, mvRel) };
        entry.liveVideoPath = mvRel;
        written.push({ entry, destAbs: mvAbs, rel: mvRel, kind: "video", size: still.video.bytes.length });
        log(`+ ${mvRel} (${still.video.bytes.length} bytes)`);
      }
      written.push({ entry, destAbs, rel, kind: "still", size: still.bytes.length });
      resultSlots[still.index] = entry;
      log(`+ ${rel} (${still.bytes.length} bytes)`);
    }

    if (!written.length) return { results: resultSlots.filter(Boolean) }; // 全军覆没，不动仓库

    // 4) 相册缩略图（sharp 不可用/失败只记 warning，不影响上传）
    const warnings = [];
    const thumbRels = [];
    if (config.thumb) {
      const sharp = await sharpLoader();
      if (!sharp) {
        warnings.push("sharp 不可用，未生成缩略图（上传继续；可安装 sharp 或保持 IMG_THUMB=0）");
      } else {
        ensureSafeDir(config.repoPath, thumbRelDir);
        for (const item of written) {
          if (item.kind !== "still") continue;
          const ext = path.extname(item.rel).toLowerCase();
          const canSharp = THUMB_SOURCE_EXTENSIONS.has(ext);
          // HEIC 静帧 sharp 解不了：用配对 MOV 的首帧抽 PNG 再压 webp
          const useVideoFrame = !canSharp && ext === ".heic" && item.entry.liveVideoPath;
          if (!canSharp && !useVideoFrame) continue;
          const thumbRel = thumbPathFor(config.imageDir, item.rel);
          if (!thumbRel) continue;
          try {
            let src = item.destAbs;
            if (useVideoFrame) {
              const frame = await extractFirstFrame(path.join(config.repoPath, item.entry.liveVideoPath), {
                ffmpegBin: config.ffmpegBin || "ffmpeg",
              });
              src = frame;
            }
            await writeThumb(sharp, src, path.join(config.repoPath, thumbRel), undefined, undefined, {
              root: config.repoPath,
            });
            item.entry.thumbnail = publicUrl(config.baseUrl, thumbRel);
            thumbRels.push(thumbRel);
            log(`+ ${thumbRel}`);
          } catch (err) {
            warnings.push(`缩略图生成失败 ${thumbRel}: ${err.message}`);
          }
        }
      }
    }

    // 5) 增量刷新画廊索引（读目录/目标为符号链接等错误向上抛）
    let indexWritten = false;
    if (config.buildIndex !== false) {
      const info = updateIndex(imageDirAbs, { imageDir: config.imageDir, root: config.repoPath });
      if (info.changed) {
        indexWritten = true;
        log(`~ ${config.imageDir}/images.json (共 ${info.total} 张, 新增 ${info.added}, 移除 ${info.removed})`);
      }
    }

    // 6) 一次性提交 + push：只加本批精确写入的路径（原图 + 伴生 MOV + 缩略图 + 索引），不整目录 add
    const indexRel = `${config.imageDir}/images.json`;
    const requiredPaths = written.map((w) => w.rel);
    if (indexWritten) requiredPaths.push(indexRel);
    const paths = [...requiredPaths, ...new Set(thumbRels)];
    const message = `img: ${written
      .filter((w) => w.kind === "still")
      .map((w) => w.entry.srcName)
      .join(", ")}`;
    let outcome;
    try {
      outcome = await commitAndPush({
        repoPath: config.repoPath,
        branch: config.branch,
        imageDir: config.imageDir,
        paths,
        requiredPaths,
        message,
        auth,
        env,
        log,
      });
    } catch (err) {
      throw new UploadError(err.message, 500);
    }
    const { commit, pushed, skipped = [] } = outcome;

    // 7) 被 .gitignore 忽略而没进提交的缩略图：清空对应 thumbnail 并加 warning
    if (skipped.length) {
      const skippedSet = new Set(skipped.map((p) => String(p).replace(/\\/g, "/")));
      for (const item of written) {
        if (item.kind !== "still") continue;
        const thumbRel = thumbPathFor(config.imageDir, item.rel);
        if (thumbRel && skippedSet.has(thumbRel)) {
          item.entry.thumbnail = "";
          warnings.push(`缩略图 ${thumbRel} 被仓库 .gitignore 忽略，未提交（thumbnail 置空）`);
        }
      }
    }

    const results = resultSlots.filter(Boolean);
    for (const entry of results) {
      if (!entry.ok) continue;
      // 响应里不暴露内部路径字段
      delete entry.liveVideoPath;
      entry.commit = commit;
      entry.pushed = pushed;
      if (warnings.length) entry.warnings = warnings.slice();
    }
    return { results, warnings };
  }
}

/** 供测试/调用方：仓库内路径对应的站点路径（兼容旧导出名） */
export { repoRelToUrlPath };
