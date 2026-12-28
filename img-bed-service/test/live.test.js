import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { loadConfig } from "../src/config.js";
import { parseRangeHeader, readLiveFlag } from "../src/server.js";
import { updateIndex } from "../src/store.js";
import {
  TINY_PNG,
  buildMultipart,
  createRepoFixture,
  findSharp,
  gitSync,
  makePng,
  remoteFiles,
  request,
  tmpDir,
} from "./helpers.js";
import { buildGitAuth } from "../src/git.js";
import { createServer } from "../src/server.js";
import { dateParts } from "../src/store.js";

const TOKEN = "live-test-token";
const NO_AUTH = buildGitAuth({ gitToken: "", hasCnb: false });

/** 构造最小合法 QuickTime MOV 头（ftyp qt  ）；足够通过 magic bytes 嗅探 */
function tinyMov() {
  return Buffer.concat([
    Buffer.from([0, 0, 0, 0x14]),
    Buffer.from("ftypqt  "),
    Buffer.from([0, 0, 0, 0]),
    Buffer.from("moov"),
  ]);
}

/** 最小 HEIC ftyp 头 */
function tinyHeic() {
  return Buffer.concat([
    Buffer.from([0, 0, 0, 0x18]),
    Buffer.from("ftypheic"),
    Buffer.from([0, 0, 0, 0]),
    Buffer.from("mif1heic"),
  ]);
}

/** 最小 JPEG（仅 magic + 收尾；足以过嗅探，sharp 可能解不了但不影响 thumb=0 用例） */
const MINI_JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);

function today() {
  const { year, month, day } = dateParts(new Date());
  return `${year}/${month}/${day}`;
}

async function startServer(configOverrides = {}, deps = {}) {
  const env = {
    IMG_UPLOAD_TOKEN: TOKEN,
    IMG_THUMB: "0",
    IMG_INDEX: "1",
    IMG_KEEP_NAME: "1",
    ...configOverrides,
  };
  const config = loadConfig(env);
  const logs = [];
  const server = createServer(config, {
    auth: NO_AUTH,
    env: process.env,
    log: (m) => logs.push(m),
    ...deps,
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  const close = () =>
    new Promise((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    });
  return { baseUrl: `http://127.0.0.1:${port}`, server, config, close, logs };
}

function repoEnv(fixture, extra = {}) {
  return {
    IMG_REPO_PATH: fixture.local,
    IMG_REPO_URL: fixture.url,
    IMG_BRANCH: "main",
    IMG_BASE_URL: "https://blog.example.test",
    ...extra,
  };
}

async function postFiles(baseUrl, fields, files) {
  const mp = await buildMultipart(fields, files);
  return request(baseUrl, "/", {
    method: "POST",
    headers: { "content-type": mp.contentType },
    body: mp.body,
  });
}

/* -------------------------------------------------------------- 单元 */

test("readLiveFlag：真值才开；空/假值都视为普通上传", () => {
  const form = (v) => ({ get: () => v });
  assert.equal(readLiveFlag(form("1")), true);
  assert.equal(readLiveFlag(form("true")), true);
  assert.equal(readLiveFlag(form("yes")), true);
  assert.equal(readLiveFlag(form("0")), false);
  assert.equal(readLiveFlag(form("false")), false);
  assert.equal(readLiveFlag(form("")), false);
  assert.equal(readLiveFlag(undefined), false);
});

test("parseRangeHeader：单段 Range 解析与越界", () => {
  assert.equal(parseRangeHeader("", 100), null);
  assert.deepEqual(parseRangeHeader("bytes=0-9", 100), { start: 0, end: 9 });
  assert.deepEqual(parseRangeHeader("bytes=10-", 100), { start: 10, end: 99 });
  assert.deepEqual(parseRangeHeader("bytes=-20", 100), { start: 80, end: 99 });
  assert.deepEqual(parseRangeHeader("bytes=50-200", 100), { start: 50, end: 99 });
  assert.equal(parseRangeHeader("bytes=100-", 100), "invalid");
  assert.equal(parseRangeHeader("bytes=5-2", 100), "invalid");
  assert.equal(parseRangeHeader("items=0-1", 100), null);
});

test("updateIndex：实况照片 MOV 不进独立条目，按同名配对写进静帧 live.video", () => {
  const root = tmpDir();
  try {
    const w = (rel, content) => {
      const abs = path.join(root, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content);
    };
    w("2026/01/05/clip.jpg", "jpg");
    w("2026/01/05/clip.mov", "mov");
    w("2026/01/05/other.jpg", "jpg");
    w("2026/01/05/orphan.mov", "mov");

    const info = updateIndex(root);
    assert.equal(info.total, 2);
    const out = JSON.parse(fs.readFileSync(path.join(root, "images.json"), "utf8"));
    const byUrl = Object.fromEntries(out.map((e) => [e.url, e]));
    assert.deepEqual(byUrl["/api/i/2026/01/05/clip.jpg"].live, {
      video: "/api/i/2026/01/05/clip.mov",
    });
    assert.equal(byUrl["/api/i/2026/01/05/other.jpg"].live, undefined);
    // 孤立 MOV 不单独成条目
    assert.equal(byUrl["/api/i/2026/01/05/orphan.mov"], undefined);
    assert.equal(out.length, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------- 上传配对 */

test("实况照片：同名 JPEG + MOV 配对上传，响应与 images.json 带 live.video，只产生一个 commit", async () => {
  const fixture = createRepoFixture();
  const srv = await startServer(repoEnv(fixture));
  try {
    const mov = tinyMov();
    const res = await postFiles(srv.baseUrl, { token: TOKEN }, [
      { field: "image", filename: "holiday.jpg", bytes: MINI_JPG, type: "image/jpeg" },
      { field: "video", filename: "holiday.mov", bytes: mov, type: "video/quicktime" },
    ]);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.result, "success");
    const day = today();
    assert.equal(res.json.url, `https://blog.example.test/api/i/${day}/holiday.jpg`);
    assert.equal(res.json.srcName, "holiday.jpg");
    assert.deepEqual(res.json.live, {
      video: `https://blog.example.test/api/i/${day}/holiday.mov`,
    });

    // 两个文件都已落盘并推送到远端
    assert.deepEqual(fs.readFileSync(path.join(fixture.local, "public/api/i", day, "holiday.mov")), mov);
    const files = remoteFiles(fixture.bare);
    assert.ok(files.includes(`public/api/i/${day}/holiday.jpg`));
    assert.ok(files.includes(`public/api/i/${day}/holiday.mov`));

    // images.json：只有静帧一条，带 live.video
    const idx = JSON.parse(fs.readFileSync(path.join(fixture.local, "public/api/i/images.json"), "utf8"));
    assert.equal(idx.length, 1);
    assert.equal(idx[0].filename, "holiday.jpg");
    assert.deepEqual(idx[0].live, { video: `/api/i/${day}/holiday.mov` });

    // 提交信息只列静帧名
    const subject = gitSync(fixture.local, ["log", "-1", "--format=%s"]).trim();
    assert.equal(subject, "img: holiday.jpg");
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("实况照片：live=1 且文件名不同时按顺序配对；多图里单张实况与普通图并存", async () => {
  const fixture = createRepoFixture();
  const srv = await startServer(repoEnv(fixture));
  try {
    const mov = tinyMov();
    const png = await makePng(await findSharp(), 64, 64);
    const res = await postFiles(srv.baseUrl, { token: TOKEN, live: "1" }, [
      { field: "image", filename: "still-a.jpg", bytes: MINI_JPG, type: "image/jpeg" },
      { field: "image", filename: "another.mp4", bytes: mov, type: "video/quicktime" },
      { field: "image", filename: "plain.png", bytes: png, type: "image/png" },
    ]);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const day = today();
    const itemA = res.json.files.find((f) => f.srcName === "still-a.jpg");
    const itemP = res.json.files.find((f) => f.srcName === "plain.png");
    assert.ok(itemA, JSON.stringify(res.json));
    assert.ok(itemP, JSON.stringify(res.json));
    // MOV 跟着静帧的最终 basename 落盘
    assert.deepEqual(itemA.live, {
      video: `https://blog.example.test/api/i/${day}/still-a.mov`,
    });
    assert.equal(itemP.live, undefined);
    assert.equal(fs.existsSync(path.join(fixture.local, "public/api/i", day, "another.mp4")), false);
    assert.ok(fs.existsSync(path.join(fixture.local, "public/api/i", day, "still-a.mov")));
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("实况照片：单独 MOV 或缺 MOV 的 HEIC 返回失败且不落盘；HEIC + MOV 成功", async () => {
  const fixture = createRepoFixture();
  const srv = await startServer(repoEnv(fixture));
  try {
    const soloMov = await postFiles(srv.baseUrl, { token: TOKEN }, [
      { field: "image", filename: "clip.mov", bytes: tinyMov(), type: "video/quicktime" },
    ]);
    assert.equal(soloMov.status, 400);
    assert.match(soloMov.json.message, /MOV/);

    const soloHeic = await postFiles(srv.baseUrl, { token: TOKEN }, [
      { field: "image", filename: "pic.heic", bytes: tinyHeic(), type: "image/heic" },
    ]);
    assert.equal(soloHeic.status, 400);
    assert.match(soloHeic.json.message, /HEIC/);

    const day = today();
    const dir = path.join(fixture.local, "public/api/i", day);
    assert.equal(fs.existsSync(path.join(dir, "clip.mov")), false);
    assert.equal(fs.existsSync(path.join(dir, "pic.heic")), false);

    // HEIC + MOV 配对成功（保留原名）
    const pair = await postFiles(srv.baseUrl, { token: TOKEN }, [
      { field: "image", filename: "clip.heic", bytes: tinyHeic(), type: "image/heic" },
      { field: "video", filename: "clip.mov", bytes: tinyMov(), type: "video/quicktime" },
    ]);
    assert.equal(pair.status, 200, JSON.stringify(pair.json));
    assert.ok(fs.existsSync(path.join(dir, "clip.heic")));
    assert.ok(fs.existsSync(path.join(dir, "clip.mov")));
    assert.ok(pair.json.live?.video.endsWith("/clip.mov"));
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("实况照片：命中同名 .mov 时自动改名，不覆盖已有文件", async () => {
  const fixture = createRepoFixture();
  const day = today();
  const dir = path.join(fixture.local, "public/api/i", day);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "pic.jpg"), "old-jpg");
  fs.writeFileSync(path.join(dir, "pic.mov"), "old-mov");
  const srv = await startServer(repoEnv(fixture));
  try {
    const res = await postFiles(srv.baseUrl, { token: TOKEN }, [
      { field: "image", filename: "pic.jpg", bytes: MINI_JPG, type: "image/jpeg" },
      { field: "video", filename: "pic.mov", bytes: tinyMov(), type: "video/quicktime" },
    ]);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.match(res.json.srcName, /^pic-[0-9a-z]{6}\.jpg$/);
    const base = res.json.srcName.replace(/\.[^.]+$/, "");
    assert.equal(res.json.live.video, `https://blog.example.test/api/i/${day}/${base}.mov`);
    assert.equal(fs.readFileSync(path.join(dir, "pic.jpg"), "utf8"), "old-jpg");
    assert.equal(fs.readFileSync(path.join(dir, "pic.mov"), "utf8"), "old-mov");
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------- 本地直出 */

test("GET /api/i/*.mov 返回 video/quicktime 并支持 Range；.heic 返回 image/heic", async () => {
  const fixture = createRepoFixture({
    files: {
      "public/api/i/2026/01/05/clip.mov": tinyMov(),
      "public/api/i/2026/01/05/pic.heic": tinyHeic(),
    },
  });
  const srv = await startServer(repoEnv(fixture));
  try {
    const full = await request(srv.baseUrl, "/api/i/2026/01/05/clip.mov");
    assert.equal(full.status, 200);
    assert.equal(full.headers["content-type"], "video/quicktime");
    assert.equal(full.headers["accept-ranges"], "bytes");
    assert.equal(full.buffer.length, tinyMov().length);

    const part = await request(srv.baseUrl, "/api/i/2026/01/05/clip.mov", {
      headers: { range: "bytes=0-7" },
    });
    assert.equal(part.status, 206);
    assert.equal(part.headers["content-range"], `bytes 0-7/${tinyMov().length}`);
    assert.equal(Number(part.headers["content-length"]), 8);
    assert.deepEqual(part.buffer, tinyMov().subarray(0, 8));

    const tail = await request(srv.baseUrl, "/api/i/2026/01/05/clip.mov", {
      headers: { range: "bytes=-4" },
    });
    assert.equal(tail.status, 206);
    assert.deepEqual(tail.buffer, tinyMov().subarray(-4));

    const bad = await request(srv.baseUrl, "/api/i/2026/01/05/clip.mov", {
      headers: { range: "bytes=999999-" },
    });
    assert.equal(bad.status, 416);

    const heic = await request(srv.baseUrl, "/api/i/2026/01/05/pic.heic");
    assert.equal(heic.status, 200);
    assert.equal(heic.headers["content-type"], "image/heic");
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

/* ------------------------------------------------- HEIC 缩略图（可选） */

function hasFfmpeg() {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

test("HEIC 实况照片的缩略图来自配对 MOV 首帧（需要 ffmpeg + sharp）", async (t) => {
  const sharp = await findSharp();
  if (!sharp || !hasFfmpeg()) {
    t.skip("需要 ffmpeg 与 sharp");
    return;
  }
  const fixture = createRepoFixture();
  const work = tmpDir("live-mov-");
  // 生成一个 1 秒的 H.264 MOV，用真实视频抽首帧
  const movPath = path.join(work, "real.mov");
  execFileSync("ffmpeg", [
    "-v", "error", "-y",
    "-f", "lavfi", "-i", "color=c=red:s=64x48:d=1",
    "-c:v", "libx264", "-pix_fmt", "yuv420p",
    movPath,
  ]);
  const mov = fs.readFileSync(movPath);
  const srv = await startServer(repoEnv(fixture, { IMG_THUMB: "1" }), { sharpLoader: async () => sharp });
  try {
    const res = await postFiles(srv.baseUrl, { token: TOKEN }, [
      { field: "image", filename: "clip.heic", bytes: tinyHeic(), type: "image/heic" },
      { field: "video", filename: "clip.mov", bytes: mov, type: "video/quicktime" },
    ]);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const day = today();
    assert.equal(
      res.json.thumbnail,
      `https://blog.example.test/api/i/_t/${day}/clip.webp`,
    );
    const thumbPath = path.join(fixture.local, "public/api/i/_t", day, "clip.webp");
    assert.ok(fs.existsSync(thumbPath));
    const meta = await sharp(thumbPath).metadata();
    assert.equal(meta.format, "webp");
    assert.equal(meta.width, 64);
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
    fs.rmSync(work, { recursive: true, force: true });
  }
});
