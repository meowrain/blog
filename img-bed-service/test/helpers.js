/**
 * 测试辅助：临时 git 仓库（本地 bare 当远端）、multipart 构造、测试图片。
 * 所有仓库都在 os.tmpdir() 下，不联网、不触碰真实图床仓库。
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const IDENTITY = ["-c", "user.name=img-bed-test", "-c", "user.email=img-bed-test@localhost"];

/** 同步执行 git（仅测试准备阶段使用） */
export function gitSync(cwd, args) {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** 建临时目录，测试结束由调用方清理或交给 process 退出 */
export function tmpDir(prefix = "img-bed-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/**
 * 建一套 bare 远端 + 本地 clone。
 * files: { 相对路径: 内容字符串 } 作为初始提交推到 main。
 * 返回 { root, bare, local, url }。
 */
export function createRepoFixture({ files = {}, gitignore = "" } = {}) {
  const root = tmpDir();
  const bare = path.join(root, "remote.git");
  const local = path.join(root, "local");
  fs.mkdirSync(bare);
  gitSync(bare, ["init", "--bare", "-b", "main", "--quiet"]);

  // 用一个临时工作区做初始提交
  const seed = path.join(root, "seed");
  gitSync(root, ["clone", "--quiet", bare, seed]);
  // 裸仓库还没有任何分支引用，先切到 main
  gitSync(seed, ["checkout", "--quiet", "-b", "main"]);
  const all = { ...files };
  if (gitignore) all[".gitignore"] = gitignore;
  for (const [rel, content] of Object.entries(all)) {
    const abs = path.join(seed, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  gitSync(seed, ["add", "-A"]);
  // 空仓库也允许一个初始提交，方便 sheets 为空的用例
  gitSync(seed, [...IDENTITY, "commit", "--quiet", "--allow-empty", "-m", "init"]);
  gitSync(seed, ["push", "--quiet", "origin", "HEAD:main"]);

  gitSync(root, ["clone", "--quiet", "--branch", "main", bare, local]);
  return { root, bare, local, seed, url: `file://${bare}` };
}

/** 最小合法 PNG（1x1 透明），sharp 不可用时的兜底 */
export const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

/**
 * 取 sharp：先按服务自己的解析规则找，找不到再尝试本机博客仓库的 node_modules。
 * 返回模块或 null。
 */
export async function findSharp() {
  const candidates = [
    "sharp",
    // 本机博客仓库的 node_modules（ESM 不能直接 import 目录，走 CJS require）
    "/home/meowrain/projects/blog/node_modules/sharp/lib/index.js",
  ];
  for (const c of candidates) {
    try {
      if (c.startsWith("/") && !fs.existsSync(c)) continue;
      const mod = await import(c);
      const m = mod.default || mod;
      if (typeof m === "function") return m;
    } catch {
      /* 试下一个 */
    }
  }
  return null;
}

/** 用 sharp 生成真实 PNG；sharp 不可用时退回 TINY_PNG */
export async function makePng(sharp, width = 800, height = 600) {
  if (!sharp) return TINY_PNG;
  return sharp({ create: { width, height, channels: 3, background: { r: 200, g: 80, b: 40 } } })
    .png()
    .toBuffer();
}

/**
 * 手工拼 multipart 请求体，保留文件名原样（不经过 Undici 对引号/换行的转义），
 * 用来测试“客户端传给我们的原始文件名”场景。
 */
export function buildRawMultipart(fields = {}, files = []) {
  const boundary = `----imgbedtest${Date.now()}${Math.random().toString(16).slice(2)}`;
  const chunks = [];
  for (const [k, v] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${String(v)}\r\n`));
  }
  for (const f of files) {
    const field = f.field || "image";
    const filename = f.filename || "test.png";
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename}"\r\nContent-Type: ${f.type || "application/octet-stream"}\r\n\r\n`,
      ),
    );
    chunks.push(Buffer.from(f.bytes));
    chunks.push(Buffer.from("\r\n"));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { contentType: `multipart/form-data; boundary=${boundary}`, body: Buffer.concat(chunks) };
}

/** 构造 multipart 请求：fields 为普通字段，files 为 [{ field, filename, bytes, type }] */
export async function buildMultipart(fields = {}, files = []) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, String(v));
  for (const f of files) {
    const blob = new Blob([f.bytes], { type: f.type || "application/octet-stream" });
    form.append(f.field || "image", blob, f.filename || "test.png");
  }
  const req = new Request("http://local/upload", { method: "POST", body: form });
  const raw = Buffer.from(await req.arrayBuffer());
  return { contentType: req.headers.get("content-type"), body: raw };
}

/**
 * 发送原始 HTTP 请求（可指定任意请求目标，包含畸形路径），用裸 socket 读写。
 * 返回 { status, rawStatusLine, body } 或超时时抛错。
 */
export function rawHttp(baseUrl, rawRequest, { timeout = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    import("node:net").then(({ default: net }) => {
      const url = new URL(baseUrl);
      const socket = net.connect(Number(url.port), url.hostname, () => socket.write(rawRequest));
      let data = "";
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error("rawHttp timeout"));
      }, timeout);
      socket.on("data", (d) => {
        data += d.toString("utf8");
      });
      socket.on("close", () => {
        clearTimeout(timer);
        const firstLine = data.split("\r\n")[0] || "";
        const status = Number.parseInt(firstLine.split(" ")[1], 10);
        const body = data.split("\r\n\r\n").slice(1).join("\r\n\r\n");
        resolve({ status, rawStatusLine: firstLine, body, raw: data });
      });
      socket.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  });
}

/** 用一系列独立提交（不经过被测 git 路径）把文件推进 bare 的 main，返回提交 sha */
export function pushCommitsFromOtherClone(fixture, files, message = "other") {
  const other = path.join(fixture.root, `other2-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  gitSync(fixture.root, ["clone", "--quiet", "--branch", "main", fixture.bare, other]);
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(other, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  gitSync(other, ["add", "-A"]);
  gitSync(other, [...IDENTITY, "commit", "--quiet", "-m", message]);
  gitSync(other, ["push", "--quiet", "origin", "HEAD:main"]);
  return other;
}

/** 发 HTTP 请求（不依赖全局 fetch 的对端行为），返回 { status, headers, json?, buffer? } */
export function request(baseUrl, pathname, { method = "GET", headers = {}, body } = {}) {
  const url = new URL(pathname, baseUrl);
  return new Promise((resolve, reject) => {
    import("node:http").then(({ default: http }) => {
      const req = http.request(
        {
          hostname: url.hostname,
          port: url.port,
          path: url.pathname + url.search,
          method,
          headers: { ...headers, ...(body ? { "content-length": Buffer.byteLength(body) } : {}) },
        },
        (res) => {
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => {
            const buffer = Buffer.concat(chunks);
            const type = String(res.headers["content-type"] || "");
            let json;
            if (type.includes("application/json")) {
              try {
                json = JSON.parse(buffer.toString("utf8"));
              } catch {
                json = undefined;
              }
            }
            resolve({ status: res.statusCode, headers: res.headers, json, buffer });
          });
        },
      );
      req.on("error", reject);
      if (body) req.write(body);
      req.end();
    });
  });
}

/** 在 bare 远端上读取 main 分支的文件内容（用 git show，二进制安全） */
export function remoteShow(bare, relPath) {
  return execFileSync("git", ["-C", bare, "show", `main:${relPath}`], {
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** bare 远端 main 的提交数 */
export function remoteCommitCount(bare) {
  return Number.parseInt(gitSync(bare, ["rev-list", "--count", "main"]).trim(), 10);
}

/** bare 远端 main 上的文件列表（递归，-z 保证中文文件名不被转义） */
export function remoteFiles(bare) {
  return gitSync(bare, ["ls-tree", "-r", "--name-only", "-z", "main"]).split("\0").filter(Boolean);
}

/** 用独立 clone 向 bare 推送一个提交，模拟"别人先推了" */
export function pushFromOtherClone(fixture, relPath, content, message = "other") {
  const other = path.join(fixture.root, `other-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  gitSync(fixture.root, ["clone", "--quiet", "--branch", "main", fixture.bare, other]);
  const abs = path.join(other, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  gitSync(other, ["add", "-A"]);
  gitSync(other, [...IDENTITY, "commit", "--quiet", "-m", message]);
  gitSync(other, ["push", "--quiet", "origin", "HEAD:main"]);
  return other;
}
