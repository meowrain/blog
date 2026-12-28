/**
 * 配置：全部从环境变量读取，启动时校验，缺必填项直接抛错（不要等第一次上传才炸）。
 *
 * 必填：IMG_UPLOAD_TOKEN（多个用逗号分隔）
 * 其余都有默认值，见 .env.example。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MB = 1024 * 1024;
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SERVICE_DIR = path.resolve(HERE, "..");
export const DEFAULT_REPO_URL = "https://cnb.cool/meowyyds/img-bed";
export const DEFAULT_BASE_URL = "https://blog.meowrain.cn";
export const DEFAULT_MAX_FILES = 20;

/**
 * 解析默认图床仓库路径：优先博客目录兄弟仓库 `../img-bed`，
 * 其次再往上一层 `../../img-bed`（后者兼容 git worktree：服务在
 * projects/blog-worktrees/<name>/img-bed-service，真实图床在 projects/img-bed）。
 * 两者都不存在时回退到第一候选。exists 可注入，便于单测。
 */
export function resolveDefaultRepoPath(serviceDir = SERVICE_DIR, exists = (p) => fs.existsSync(p)) {
  const blogDir = path.resolve(serviceDir, "..");
  const candidates = [
    path.resolve(blogDir, "..", "img-bed"),
    path.resolve(blogDir, "..", "..", "img-bed"),
  ];
  for (const candidate of candidates) {
    try {
      if (exists(candidate)) return candidate;
    } catch {
      /* 忽略不可访问的候选，继续下一个 */
    }
  }
  return candidates[0];
}

// 默认图床仓库路径（保留导出，值由上面的解析函数计算）
export const DEFAULT_REPO_PATH = resolveDefaultRepoPath();

function bool(value, fallback) {
  if (value === undefined || value === null || String(value).trim() === "") return fallback;
  return !/^(0|false|no|off)$/i.test(String(value).trim());
}

function int(value, fallback) {
  const n = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function str(value, fallback) {
  const s = String(value ?? "").trim();
  return s || fallback;
}

/**
 * 解析上传令牌列表（逗号分隔、去空白、去空项）。
 * 未配置任何令牌时抛错。
 */
export function parseTokens(raw) {
  const tokens = String(raw ?? "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  if (!tokens.length) throw new Error("缺少 IMG_UPLOAD_TOKEN（上传令牌，多个用逗号分隔）");
  return [...new Set(tokens)];
}

/**
 * 把 IMG_IMAGE_DIR 归一化成仓库内相对 POSIX 路径，
 * 拒绝绝对路径与 `..`，避免把文件写到仓库外面。
 */
export function normalizeImageDir(raw) {
  const original = String(raw ?? "").trim().replace(/\\/g, "/");
  // 明确拒绝绝对路径（含 Windows 盘符），避免写到仓库外
  if (original.startsWith("/") || /^[a-zA-Z]:/.test(original)) {
    throw new Error(`IMG_IMAGE_DIR 必须是仓库内相对路径: ${raw}`);
  }
  const parts = original.split("/").filter((p) => p && p !== ".");
  if (!parts.length || parts.some((p) => p === "..")) {
    throw new Error(`IMG_IMAGE_DIR 非法: ${raw}`);
  }
  return parts.join("/");
}

export function loadConfig(env = process.env) {
  const port = int(env.IMG_PORT, 8787);
  if (port > 65535) throw new Error(`IMG_PORT 超出范围: ${port}`);

  return {
    tokens: parseTokens(env.IMG_UPLOAD_TOKEN),
    repoPath: path.resolve(str(env.IMG_REPO_PATH, resolveDefaultRepoPath())),
    repoUrl: str(env.IMG_REPO_URL, DEFAULT_REPO_URL),
    branch: str(env.IMG_BRANCH, "main"),
    baseUrl: str(env.IMG_BASE_URL, DEFAULT_BASE_URL).replace(/\/+$/, ""),
    imageDir: normalizeImageDir(str(env.IMG_IMAGE_DIR, "public/api/i")),
    // 注意：8787 等端口用 str 会丢成 0，这里单独处理字符串端口
    host: str(env.IMG_HOST, "127.0.0.1"),
    port,
    // 单文件上限：默认 20MB，放得下实况照片的 JPEG/HEIC 静帧与 3 秒左右 MOV 伴生视频
    maxBytes: int(env.IMG_MAX_BYTES, 20 * MB),
    maxFiles: int(env.IMG_MAX_FILES, DEFAULT_MAX_FILES),
    // 默认与 EasyImage / PicList 插件一致：用 <6位随机>-1.<ext>，避免原名泄露信息或撞名
    keepName: bool(env.IMG_KEEP_NAME, false),
    thumb: bool(env.IMG_THUMB, true),
    buildIndex: bool(env.IMG_INDEX, true),
    // 可选：CNB 访问令牌。只在 git 子进程环境变量里出现，不落盘、不进命令行
    gitToken: str(env.IMG_GIT_TOKEN, ""),
    // 可选：cnb 可执行文件绝对路径（systemd 等 PATH 精简环境下用）
    cnbBin: str(env.IMG_CNB_BIN, ""),
    // 可选：ffmpeg 可执行文件（HEIC 静帧 sharp 解码失败时从配对 MOV 抽首帧做缩略图）
    ffmpegBin: str(env.IMG_FFMPEG_BIN, "ffmpeg"),
  };
}
