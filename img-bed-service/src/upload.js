/**
 * 上传编排：校验 → 落盘 → 缩略图 → 画廊索引 → commit + push。
 * 不做 HTTP 解析，方便直接单测。
 *
 * 安全：所有写盘都经 store 的 ensureSafeDir / O_EXCL 新建，逐级拒绝符号链接；
 * 落盘前先预检仓库路径，发现符号链接或非目录直接报错，不在仓库外/链接目标处写任何文件。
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
 * 上传一批图片。整批只产生一个 commit。
 * 返回 { results: Array<...> }；致命错误（路径不安全、必要文件被忽略、git 失败等）以 UploadError 抛出（带 status）。
 */
export async function uploadBatch({ config, files, now = new Date(), auth, log = () => {}, env = process.env, sharpLoader = loadSharp }) {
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

    // 1) 校验并落盘（同批内重复文件名、a.png/a.jpg 缩略图同名冲突都能各自拿到唯一名字）
    ensureSafeDir(config.repoPath, targetRelDir);
    const written = [];
    const results = [];
    // reserved 同时记录已选原图名与对应缩略图名（同批 a.png 与 a.jpg 不能共用 a.webp）
    const reserved = new Set();
    const reserve = (name) => {
      reserved.add(name);
      reserved.add(name.replace(/\.[^./]+$/, ".webp"));
    };

    for (const file of files) {
      const bytes = file.bytes instanceof Uint8Array ? file.bytes : new Uint8Array(file.bytes || []);
      if (bytes.length === 0) {
        results.push({ ok: false, status: 400, error: "空文件" });
        continue;
      }
      if (bytes.length > config.maxBytes) {
        results.push({
          ok: false,
          status: 413,
          error: `图片超过单张上限 ${config.maxBytes} 字节（${(bytes.length / 1024 / 1024).toFixed(2)}MB）`,
        });
        continue;
      }
      const kind = sniffImage(bytes);
      if (!kind) {
        results.push({ ok: false, status: 400, error: "不支持的图片类型（只接受 png / jpeg / webp / gif / avif）" });
        continue;
      }

      // 选名（含占用检查）与原子新建放在小循环里，极端竞争下 O_EXCL 失败就换名重试
      let name;
      let destAbs;
      let attempt = 0;
      for (;;) {
        name = pickName(targetAbsDir, {
          keepName: config.keepName,
          originalName: file.name,
          ext: kind.ext,
          reserved,
          thumbDir: config.thumb ? thumbAbsDir : null,
        });
        destAbs = path.join(targetAbsDir, name);
        try {
          writeFileExclusive(destAbs, bytes);
          break;
        } catch (err) {
          if (err && err.code === "EEXIST" && attempt < 5) {
            reserved.add(name);
            attempt++;
            continue;
          }
          throw err;
        }
      }
      reserve(name);

      const rel = `${targetRelDir}/${name}`;
      const entry = {
        ok: true,
        url: publicUrl(config.baseUrl, rel),
        srcName: name,
        thumbnail: "",
        size: bytes.length,
        path: rel,
      };
      written.push({ entry, destAbs, rel });
      results.push(entry);
      log(`+ ${rel} (${bytes.length} bytes)`);
    }

    if (!written.length) return { results }; // 全军覆没，不动仓库

    // 2) 相册缩略图（sharp 不可用/失败只记 warning，不影响上传）
    const warnings = [];
    const thumbRels = [];
    if (config.thumb) {
      const sharp = await sharpLoader();
      if (!sharp) {
        warnings.push("sharp 不可用，未生成缩略图（上传继续；可安装 sharp 或保持 IMG_THUMB=0）");
      } else {
        ensureSafeDir(config.repoPath, thumbRelDir);
        for (const item of written) {
          const ext = path.extname(item.rel).toLowerCase();
          if (!THUMB_SOURCE_EXTENSIONS.has(ext)) continue;
          const thumbRel = thumbPathFor(config.imageDir, item.rel);
          if (!thumbRel) continue;
          try {
            await writeThumb(sharp, item.destAbs, path.join(config.repoPath, thumbRel), undefined, undefined, {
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

    // 3) 增量刷新画廊索引（读目录/目标为符号链接等错误向上抛）
    let indexWritten = false;
    if (config.buildIndex !== false) {
      const info = updateIndex(imageDirAbs, { imageDir: config.imageDir, root: config.repoPath });
      if (info.changed) {
        indexWritten = true;
        log(`~ ${config.imageDir}/images.json (共 ${info.total} 张, 新增 ${info.added}, 移除 ${info.removed})`);
      }
    }

    // 4) 一次性提交 + push：只加本批精确写入的路径（原图 + 缩略图 + 索引），不整目录 add
    const indexRel = `${config.imageDir}/images.json`;
    const requiredPaths = written.map((w) => w.rel);
    if (indexWritten) requiredPaths.push(indexRel);
    const paths = [...requiredPaths, ...new Set(thumbRels)];
    const message = `img: ${written.map((w) => w.entry.srcName).join(", ")}`;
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

    // 5) 被 .gitignore 忽略而没进提交的缩略图：清空对应 thumbnail 并加 warning
    if (skipped.length) {
      const skippedSet = new Set(skipped.map((p) => String(p).replace(/\\/g, "/")));
      for (const item of written) {
        const thumbRel = thumbPathFor(config.imageDir, item.rel);
        if (thumbRel && skippedSet.has(thumbRel)) {
          item.entry.thumbnail = "";
          warnings.push(`缩略图 ${thumbRel} 被仓库 .gitignore 忽略，未提交（thumbnail 置空）`);
        }
      }
    }

    for (const entry of results) {
      if (!entry.ok) continue;
      entry.commit = commit;
      entry.pushed = pushed;
      if (warnings.length) entry.warnings = warnings.slice();
    }
    return { results, warnings };
  }
}

/** 供测试/调用方：仓库内路径对应的站点路径（兼容旧导出名） */
export { repoRelToUrlPath };
