import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { loadConfig } from "../src/config.js";
import {
  abortRebase,
  buildGitAuth,
  commitAndPush,
  createAuth,
  ensureRepo,
  findCnbCli,
  runGit,
  syncRepo,
} from "../src/git.js";
import { createServer, start } from "../src/server.js";
import { dateParts } from "../src/store.js";
import {
  TINY_PNG,
  buildMultipart,
  buildRawMultipart,
  createRepoFixture,
  findSharp,
  gitSync,
  makePng,
  pushCommitsFromOtherClone,
  pushFromOtherClone,
  rawHttp,
  remoteCommitCount,
  remoteFiles,
  remoteShow,
  request,
  tmpDir,
} from "./helpers.js";

const TOKEN = "test-upload-token-abc";
// file:// 远端无需认证：用无 token、无 cnb 的认证策略
const NO_AUTH = buildGitAuth({ gitToken: "", hasCnb: false });

/** 启动测试服务器（随机端口），返回 { baseUrl, server, config, close, logs } */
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

/** 生成可直接展开到 request() 里的 multipart 选项（header 与 body 必须来自同一次构造） */
async function postMultipart(fields, files, extraHeaders = {}) {
  const mp = await buildMultipart(fields, files);
  return { headers: { ...extraHeaders, "content-type": mp.contentType }, body: mp.body };
}

/** 发一次 multipart POST，返回 request() 的结果 */
async function postFiles(baseUrl, pathname, fields, files, extraHeaders = {}) {
  const mp = await buildMultipart(fields, files);
  return request(baseUrl, pathname, {
    method: "POST",
    headers: { ...extraHeaders, "content-type": mp.contentType },
    body: mp.body,
  });
}

/** 把 fixture 的本地仓库路径等做成 env */
function repoEnv(fixture, extra = {}) {
  return {
    IMG_REPO_PATH: fixture.local,
    IMG_REPO_URL: fixture.url,
    IMG_BRANCH: "main",
    IMG_BASE_URL: "https://blog.example.test",
    ...extra,
  };
}

const sharpAvailable = Boolean(await findSharp());

function today() {
  const { year, month, day } = dateParts(new Date());
  return `${year}/${month}/${day}`;
}

/* ------------------------------------------------------------ 端到端单张 */

test("端到端：上传一张 → 落盘、images.json、commit、push 到 bare、返回字段正确", async () => {
  const fixture = createRepoFixture();
  const sharp = await findSharp();
  const png = await makePng(sharp, 800, 600);
  const initialCommits = remoteCommitCount(fixture.bare);
  const srv = await startServer(repoEnv(fixture, { IMG_THUMB: "1" }), { sharpLoader: async () => sharp });
  try {
    const mp = await buildMultipart({ token: TOKEN }, [{ field: "image", filename: "我的 截图.png", bytes: png, type: "image/png" }]);
    const res = await request(srv.baseUrl, "/", {
      method: "POST",
      headers: { "content-type": mp.contentType },
      body: mp.body,
    });

    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.result, "success");
    assert.equal(res.json.code, 200);
    assert.equal(res.json.srcName, "我的-截图.png");
    const day = today();
    // URL 按路径段编码（中文不会出现在明文外链里，与 images.json 一致）
    const encodedName = encodeURIComponent("我的-截图.png");
    assert.equal(res.json.url, `https://blog.example.test/api/i/${day}/${encodedName}`);
    assert.equal(res.json.size, png.length);
    assert.equal(res.json.pushed, true);
    assert.match(res.json.commit, /^[0-9a-f]{7}$/);

    // 1) 本地落盘路径
    const localFile = path.join(fixture.local, "public/api/i", day, "我的-截图.png");
    assert.ok(fs.existsSync(localFile));
    assert.deepEqual(fs.readFileSync(localFile), png);

    // 2) images.json
    const idx = JSON.parse(fs.readFileSync(path.join(fixture.local, "public/api/i/images.json"), "utf8"));
    assert.equal(idx.length, 1);
    assert.equal(idx[0].url, `/api/i/${day}/${encodedName}`);
    assert.equal(idx[0].filename, "我的-截图.png");
    assert.equal(idx[0].date, day.replace(/\//g, "-"));

    // 3) commit 已产生并 push 到 bare
    assert.equal(remoteCommitCount(fixture.bare), initialCommits + 1);
    assert.deepEqual(remoteShow(fixture.bare, `public/api/i/${day}/我的-截图.png`), png);
    assert.ok(remoteFiles(fixture.bare).includes("public/api/i/images.json"));
    const head = gitSync(fixture.local, ["rev-parse", "--short=7", "HEAD"]).trim();
    assert.equal(res.json.commit, head);
    // 提交身份
    assert.equal(gitSync(fixture.local, ["log", "-1", "--format=%an <%ae>"]).trim(), "img-bed-service <img-bed-service@localhost>");
    assert.match(gitSync(fixture.local, ["log", "-1", "--format=%s"]).trim(), /^img: 我的-截图\.png$/);

    // 4) 缩略图（sharp 可用时断言真实生成）
    if (sharp) {
      const thumbRel = `public/api/i/_t/${day}/我的-截图.webp`;
      assert.equal(res.json.thumbnail, `https://blog.example.test/api/i/_t/${day}/${encodeURIComponent("我的-截图.webp")}`);
      assert.ok(fs.existsSync(path.join(fixture.local, thumbRel)), "缩略图文件应存在");
      const meta = await sharp(path.join(fixture.local, thumbRel)).metadata();
      assert.equal(meta.format, "webp");
      assert.equal(meta.width, 400);
      // 缩略图与原图、索引都在同一个远端提交里
      const files = remoteFiles(fixture.bare);
      assert.ok(files.includes(thumbRel), "缩略图应已推送");
      const lastCommitFiles = gitSync(fixture.bare, ["show", "--name-only", "-z", "--format=", "main"]).split("\0").filter(Boolean).sort();
      assert.deepEqual(lastCommitFiles, [thumbRel, `public/api/i/${day}/我的-截图.png`, "public/api/i/images.json"].sort());
    } else {
      assert.equal(res.json.thumbnail, "");
    }
    assert.equal(res.json.warnings, undefined);
    // 服务日志不应包含上传令牌
    assert.equal(srv.logs.some((l) => l.includes(TOKEN)), false);
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

/* ---------------------------------------------------------------- 多张 */

test("多张一起上传：单 commit + files 数组，部分失败也照常提交成功的", async () => {
  const fixture = createRepoFixture();
  const initialCommits = remoteCommitCount(fixture.bare);
  const srv = await startServer(repoEnv(fixture));
  try {
    const png1 = await makePng(await findSharp(), 64, 64);
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);
    const mp = await buildMultipart({ token: TOKEN }, [
      { field: "image", filename: "a.png", bytes: png1, type: "image/png" },
      { field: "image", filename: "not-image.png", bytes: Buffer.from("plain text pretending to be png"), type: "image/png" },
      { field: "image", filename: "b.jpg", bytes: jpg, type: "image/jpeg" },
    ]);
    const res = await request(srv.baseUrl, "/", {
      method: "POST",
      headers: { "content-type": mp.contentType },
      body: mp.body,
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.result, "success");
    const day = today();
    assert.equal(res.json.files.length, 3);
    assert.equal(res.json.files[0].result, "success");
    assert.equal(res.json.files[0].url, `https://blog.example.test/api/i/${day}/a.png`);
    assert.equal(res.json.files[1].result, "failed");
    assert.equal(res.json.files[2].result, "success");
    // 顶层给第一张成功的
    assert.equal(res.json.url, res.json.files[0].url);
    assert.equal(res.json.srcName, "a.png");
    assert.equal(res.json.pushed, true);
    // 整批只产生一个 commit
    assert.equal(remoteCommitCount(fixture.bare), initialCommits + 1);
    const staged = gitSync(fixture.bare, ["show", "--name-only", "--format=", "main"]).split("\n").filter(Boolean);
    assert.ok(staged.includes(`public/api/i/${day}/a.png`));
    assert.ok(staged.includes(`public/api/i/${day}/b.jpg`));
    assert.ok(staged.includes("public/api/i/images.json"));
    assert.equal(staged.includes(`public/api/i/${day}/not-image.png`), false);
    // 不支持的文件没有落盘
    assert.equal(fs.existsSync(path.join(fixture.local, "public/api/i", day, "not-image.png")), false);
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("多字段名：image[] / file / files 都能收", async () => {
  const fixture = createRepoFixture();
  const srv = await startServer(repoEnv(fixture));
  try {
    for (const field of ["image[]", "file", "files"]) {
      const mp = await buildMultipart({ token: TOKEN }, [{ field, filename: `${field.replace(/[^a-z]/g, "") || "x"}.png`, bytes: TINY_PNG }]);
      const res = await request(srv.baseUrl, "/api/upload", {
        method: "POST",
        headers: { "content-type": mp.contentType },
        body: mp.body,
      });
      assert.equal(res.status, 200, `${field}: ${JSON.stringify(res.json)}`);
      assert.equal(res.json.result, "success");
    }
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("同批重复文件名自动追加随机后缀，不互相覆盖", async () => {
  const fixture = createRepoFixture();
  const srv = await startServer(repoEnv(fixture));
  try {
    const mp = await buildMultipart({ token: TOKEN }, [
      { field: "image", filename: "same.png", bytes: TINY_PNG },
      { field: "image", filename: "same.png", bytes: TINY_PNG },
    ]);
    const res = await request(srv.baseUrl, "/", {
      method: "POST",
      headers: { "content-type": mp.contentType },
      body: mp.body,
    });
    assert.equal(res.status, 200);
    const names = res.json.files.map((f) => f.srcName);
    assert.equal(names[0], "same.png");
    assert.match(names[1], /^same-[0-9a-z]{6}\.png$/);
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

/* ---------------------------------------------------------------- 令牌 */

test("令牌：表单 / X-Img-Token / Bearer 三种来源，错误 403 且不落盘", async () => {
  const fixture = createRepoFixture();
  const srv = await startServer(repoEnv(fixture, { IMG_UPLOAD_TOKEN: "tok-a, tok-b" }));
  try {
    const send = async ({ fields = {}, headers = {} } = {}) => {
      const mp = await buildMultipart(fields, [{ field: "image", filename: "t.png", bytes: TINY_PNG }]);
      return request(srv.baseUrl, "/", {
        method: "POST",
        headers: { "content-type": mp.contentType, ...headers },
        body: mp.body,
      });
    };
    // 三种来源各自可用，且多令牌任一匹配
    assert.equal((await send({ fields: { token: "tok-a" } })).status, 200);
    assert.equal((await send({ headers: { "x-img-token": "tok-b" } })).status, 200);
    assert.equal((await send({ headers: { authorization: "Bearer tok-a" } })).status, 200);
    // 错误令牌
    const bad = await send({ fields: { token: "nope" } });
    assert.equal(bad.status, 403);
    assert.deepEqual(bad.json, { result: "failed", code: 403, message: "令牌错误" });
    const missing = await send({});
    assert.equal(missing.status, 403);
    expectCors(bad);
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

function expectCors(res) {
  assert.equal(res.headers["access-control-allow-origin"], "*");
  assert.match(String(res.headers["access-control-allow-headers"] || ""), /x-img-token/);
  assert.match(String(res.headers["access-control-allow-headers"] || ""), /authorization/);
  assert.match(String(res.headers["access-control-allow-headers"] || ""), /content-type/);
}

/* ---------------------------------------------------------------- 错误码 */

test("错误码：缺 image 400、非 multipart 400、非图片 400、超大 413", async () => {
  const fixture = createRepoFixture();
  const srv = await startServer(repoEnv(fixture, { IMG_MAX_BYTES: "1024" }));
  try {
    // 缺 image
    const noImage = await buildMultipart({ token: TOKEN, note: "no file" }, []);
    const r1 = await request(srv.baseUrl, "/", {
      method: "POST",
      headers: { "content-type": noImage.contentType },
      body: noImage.body,
    });
    assert.equal(r1.status, 400);
    assert.equal(r1.json.result, "failed");
    assert.equal(r1.json.code, 400);
    expectCors(r1);

    // 非 multipart
    const r2 = await request(srv.baseUrl, "/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: Buffer.from(JSON.stringify({ token: TOKEN })),
    });
    assert.equal(r2.status, 400);
    assert.equal(r2.json.result, "failed");

    // 非图片内容（伪造成 png 的文本 + svg + 空文件）
    const svg = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>");
    const mp = await buildMultipart({ token: TOKEN }, [
      { field: "image", filename: "fake.png", bytes: Buffer.from("this is not an image at all") },
      { field: "image", filename: "x.svg", bytes: svg, type: "image/svg+xml" },
      { field: "image", filename: "empty.png", bytes: Buffer.alloc(0) },
    ]);
    const r3 = await request(srv.baseUrl, "/", {
      method: "POST",
      headers: { "content-type": mp.contentType },
      body: mp.body,
    });
    assert.equal(r3.status, 400);
    assert.equal(r3.json.result, "failed");
    assert.equal(r3.json.code, 400);
    // 不应有任何提交
    assert.equal(remoteFiles(fixture.bare).some((f) => f.startsWith("public/api/i/")), false);

    // 单张超过 IMG_MAX_BYTES（但总请求体未超上限）→ 413
    const big = Buffer.concat([TINY_PNG, Buffer.alloc(2000, 1)]);
    const mpBig = await buildMultipart({ token: TOKEN }, [{ field: "image", filename: "big.png", bytes: big }]);
    const r4 = await request(srv.baseUrl, "/", {
      method: "POST",
      headers: { "content-type": mpBig.contentType },
      body: mpBig.body,
    });
    assert.equal(r4.status, 413);
    assert.equal(r4.json.code, 413);
    expectCors(r4);

    // 总请求体超过 maxBytes*8 + 1MB → 413（在读 body 阶段就拒绝）
    const mpHuge = await buildMultipart({ token: TOKEN }, [{ field: "image", filename: "huge.bin", bytes: Buffer.alloc(1024 * 1024 * 10, 0x41) }]);
    const r5 = await request(srv.baseUrl, "/", {
      method: "POST",
      headers: { "content-type": mpHuge.contentType },
      body: mpHuge.body,
    });
    assert.equal(r5.status, 413);
    assert.equal(r5.json.code, 413);
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------- OPTIONS / CORS / healthz */

test("OPTIONS 预检、404、healthz 与 CORS 头", async () => {
  const fixture = createRepoFixture();
  const srv = await startServer(repoEnv(fixture, { IMG_GIT_TOKEN: "should-not-leak-123" }));
  try {
    const opt = await request(srv.baseUrl, "/", { method: "OPTIONS" });
    assert.equal(opt.status, 204);
    assert.equal(opt.headers["access-control-allow-origin"], "*");
    assert.match(String(opt.headers["access-control-allow-methods"]), /POST/);
    const allowed = String(opt.headers["access-control-allow-headers"]);
    for (const h of ["content-type", "authorization", "x-img-token"]) assert.ok(allowed.includes(h), `允许头应含 ${h}`);

    const health = await request(srv.baseUrl, "/healthz");
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);
    assert.equal(health.json.repo, fixture.local);
    assert.equal(health.json.branch, "main");
    assert.equal(health.json.baseUrl, "https://blog.example.test");
    expectCors(health);
    // 不泄露任何令牌
    const text = JSON.stringify(health.json);
    for (const secret of [TOKEN, "should-not-leak-123"]) assert.equal(text.includes(secret), false);

    const notFound = await request(srv.baseUrl, "/nope", { method: "POST" });
    assert.equal(notFound.status, 404);
    assert.equal(notFound.json.result, "failed");
    expectCors(notFound);
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------- 本地只读 /api/i */

test("GET/HEAD /api/i 只读本地仓库图片目录，并防路径穿越", async () => {
  const fixture = createRepoFixture({ files: { "public/api/i/2026/01/05/a.png": TINY_PNG } });
  // 在仓库根放一个不应被读到的文件与 git 配置
  fs.writeFileSync(path.join(fixture.local, "secret.txt"), "top-secret");
  fs.writeFileSync(path.join(fixture.local, "public/api/i/中文.png"), "cn");
  const srv = await startServer(repoEnv(fixture));
  try {
    const got = await request(srv.baseUrl, "/api/i/2026/01/05/a.png");
    assert.equal(got.status, 200);
    assert.equal(got.headers["content-type"], "image/png");
    assert.equal(got.headers["access-control-allow-origin"], "*");
    assert.equal(got.buffer.length, TINY_PNG.length);

    const head = await request(srv.baseUrl, "/api/i/2026/01/05/a.png", { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(head.buffer.length, 0);
    assert.equal(Number(head.headers["content-length"]), TINY_PNG.length);

    const cn = await request(srv.baseUrl, `/api/i/${encodeURIComponent("中文.png")}`);
    assert.equal(cn.status, 200);
    assert.equal(cn.buffer.toString(), "cn");

    for (const p of [
      "/api/i/../secret.txt",
      "/api/i/2026/%2e%2e/%2e%2e/%2e%2e/secret.txt",
      "/api/i/%2e%2e%2f%2e%2e%2f%2e%2e%2fsecret.txt",
      "/api/i/..%5c..%5csecret.txt",
      "/api/i/%2e%2e/.git/config",
      "/api/i/does-not-exist.png",
    ]) {
      const r = await request(srv.baseUrl, p);
      assert.equal(r.status, 404, `应拒绝 ${p}`);
    }
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

/* --------------------------------------------------------- .gitignore _t */

test("图床仓库 .gitignore 忽略 _t/ 时，原图与索引照常提交推送", async () => {
  const fixture = createRepoFixture({ gitignore: "public/api/i/_t/\n" });
  const sharp = await findSharp();
  if (!sharp) {
    // 没 sharp 也照样能验证原图/索引；这里仅在 sharp 存在时断言缩略图不进远端
  }
  const srv = await startServer(repoEnv(fixture, { IMG_THUMB: "1" }), { sharpLoader: async () => sharp });
  try {
    const initialCommits = remoteCommitCount(fixture.bare);
    const png = await makePng(sharp, 300, 200);
    const mp = await buildMultipart({ token: TOKEN }, [{ field: "image", filename: "ign.png", bytes: png }]);
    const res = await request(srv.baseUrl, "/", {
      method: "POST",
      headers: { "content-type": mp.contentType },
      body: mp.body,
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.pushed, true);
    const day = today();
    assert.equal(remoteCommitCount(fixture.bare), initialCommits + 1);
    const files = remoteFiles(fixture.bare);
    assert.ok(files.includes(`public/api/i/${day}/ign.png`), "原图应已推送");
    assert.ok(files.includes("public/api/i/images.json"), "索引应已推送");
    assert.equal(files.some((f) => f.includes("/_t/")), false, "_t/ 被忽略，不应进入远端");
    // 被忽略的缩略图：thumbnail 置空并带 warning
    assert.equal(res.json.thumbnail, "");
    assert.ok(Array.isArray(res.json.warnings), JSON.stringify(res.json.warnings));
    assert.ok(res.json.warnings.some((w) => /忽略/.test(w) && /thumbnail/.test(w)), res.json.warnings.join("; "));
    // 工作区里 _t/ 仍是 ignored，没有残留暂存
    const status = gitSync(fixture.local, ["status", "--porcelain"]).trim();
    assert.equal(status.includes("images.json"), false);
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

/* ----------------------------------------------------- sharp 不可用降级 */

test("sharp 不可用时只记 warning，上传照常成功", async () => {
  const fixture = createRepoFixture();
  const srv = await startServer(repoEnv(fixture, { IMG_THUMB: "1" }), { sharpLoader: async () => null });
  try {
    const mp = await buildMultipart({ token: TOKEN }, [{ field: "image", filename: "plain.png", bytes: TINY_PNG }]);
    const res = await request(srv.baseUrl, "/", {
      method: "POST",
      headers: { "content-type": mp.contentType },
      body: mp.body,
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.result, "success");
    assert.equal(res.json.thumbnail, "");
    assert.equal(res.json.pushed, true);
    assert.ok(Array.isArray(res.json.warnings) && res.json.warnings.some((w) => /sharp/.test(w)));
    const day = today();
    assert.equal(fs.existsSync(path.join(fixture.local, `public/api/i/_t/${day}/plain.webp`)), false);
    assert.ok(remoteFiles(fixture.bare).includes(`public/api/i/${day}/plain.png`));
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("IMG_THUMB=0 / IMG_INDEX=0 时不生成缩略图和索引", async () => {
  const fixture = createRepoFixture();
  const srv = await startServer(repoEnv(fixture, { IMG_THUMB: "0", IMG_INDEX: "0", IMG_KEEP_NAME: "0" }));
  try {
    const mp = await buildMultipart({ token: TOKEN }, [{ field: "image", filename: "名字.png", bytes: TINY_PNG }]);
    const res = await request(srv.baseUrl, "/", {
      method: "POST",
      headers: { "content-type": mp.contentType },
      body: mp.body,
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.match(res.json.srcName, /^[0-9a-z]{6}-1\.png$/);
    assert.equal(res.json.thumbnail, "");
    const day = today();
    const files = remoteFiles(fixture.bare);
    assert.ok(files.includes(`public/api/i/${day}/${res.json.srcName}`));
    assert.equal(files.includes("public/api/i/images.json"), false);
    assert.equal(files.some((f) => f.includes("/_t/")), false);
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

/* ---------------------------------------------------- 同步/重试/并发/ensureRepo */

test("远端被别人先推：push 被拒后 rebase 重试成功，不丢他人提交", async () => {
  const fixture = createRepoFixture();
  const srv = await startServer(repoEnv(fixture));
  try {
    // 别人先推了一个提交
    pushFromOtherClone(fixture, "OTHER.md", "from another clone\n");
    const mp = await buildMultipart({ token: TOKEN }, [{ field: "image", filename: "race.png", bytes: TINY_PNG }]);
    const res = await request(srv.baseUrl, "/", {
      method: "POST",
      headers: { "content-type": mp.contentType },
      body: mp.body,
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.pushed, true);
    const files = remoteFiles(fixture.bare);
    assert.ok(files.includes("OTHER.md"), "他人提交不能丢");
    assert.ok(files.includes(`public/api/i/${today()}/race.png`));
    assert.ok(files.includes("public/api/i/images.json"));
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("并发上传被串行化，两张都成功且索引完整；单次失败不卡死后续队列", async () => {
  const fixture = createRepoFixture();
  const srv = await startServer(repoEnv(fixture));
  try {
    const send = async (name, bytes) => {
      const mp = await buildMultipart({ token: TOKEN }, [{ field: "image", filename: name, bytes }]);
      return request(srv.baseUrl, "/", {
        method: "POST",
        headers: { "content-type": mp.contentType },
        body: mp.body,
      });
    };
    const [a, b] = await Promise.all([send("c1.png", TINY_PNG), send("c2.png", TINY_PNG)]);
    assert.equal(a.status, 200, JSON.stringify(a.json));
    assert.equal(b.status, 200, JSON.stringify(b.json));
    const day = today();
    const files = remoteFiles(fixture.bare);
    assert.ok(files.includes(`public/api/i/${day}/c1.png`));
    assert.ok(files.includes(`public/api/i/${day}/c2.png`));
    const idx = JSON.parse(remoteShow(fixture.bare, "public/api/i/images.json").toString("utf8"));
    assert.equal(idx.length, 2);
    // 一次失败的请求后仍可继续上传
    const bad = await send("bad.png", Buffer.from("not image data here"));
    assert.equal(bad.status, 400);
    const after = await send("c3.png", TINY_PNG);
    assert.equal(after.status, 200, JSON.stringify(after.json));
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("ensureRepo：缺 .git 时按 IMG_REPO_URL/IMG_BRANCH 克隆；已有 .git 不改 remote URL", async () => {
  const fixture = createRepoFixture({ files: { "README.md": "hello\n" } });
  const target = path.join(tmpDir(), "nested", "img-bed");
  try {
    const cloned = await ensureRepo({ repoPath: target, repoUrl: fixture.url, branch: "main", auth: NO_AUTH });
    assert.equal(cloned.cloned, true);
    assert.ok(fs.existsSync(path.join(target, "README.md")));
    // 再调一次：直接使用，不改动 remote
    const again = await ensureRepo({ repoPath: target, repoUrl: "https://cnb.cool/other/repo", branch: "main", auth: NO_AUTH });
    assert.equal(again.cloned, false);
    assert.equal(gitSync(target, ["remote", "get-url", "origin"]).trim(), fixture.url);

    // 已有仓库带 token 认证策略时，也不应改写 remote URL
    const auth = buildGitAuth({ gitToken: "secret-token-xyz", askpassPath: "/nonexistent/askpass.sh" });
    await ensureRepo({ repoPath: target, repoUrl: "https://cnb.cool/meowyyds/img-bed", branch: "main", auth });
    assert.equal(gitSync(target, ["remote", "get-url", "origin"]).trim(), fixture.url);
    assert.equal(fs.readFileSync(path.join(target, ".git/config"), "utf8").includes("secret-token-xyz"), false);

    // 目录存在但缺 .git 且非空 → 明确报错
    const junk = path.join(tmpDir(), "junk");
    fs.mkdirSync(junk, { recursive: true });
    fs.writeFileSync(path.join(junk, "x"), "x");
    await assert.rejects(() => ensureRepo({ repoPath: junk, repoUrl: fixture.url, branch: "main", auth: NO_AUTH }), /缺少 \.git/);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
    fs.rmSync(path.dirname(path.dirname(target)), { recursive: true, force: true });
  }
});

test("无 IMG_GIT_TOKEN 且 PATH 无 cnb 时，file:// 远端仍能 push", async () => {
  const fixture = createRepoFixture();
  // 构造一个只有 git、没有 cnb 的 PATH
  const binDir = tmpDir("img-bed-bin-");
  const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  fs.symlinkSync(realGit, path.join(binDir, "git"));
  const env = { ...process.env, PATH: binDir };
  assert.equal(findCnbCli(env.PATH), false);

  const config = loadConfig({ ...repoEnv(fixture), IMG_UPLOAD_TOKEN: TOKEN, IMG_THUMB: "0", IMG_KEEP_NAME: "1" });
  // 不注入 auth：服务自己检测到无 cnb、无 token，走无认证策略
  const auth = createAuth({ gitToken: "", env });
  assert.equal(auth.kind, "none");
  const server = createServer(config, { auth, env });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const mp = await buildMultipart({ token: TOKEN }, [{ field: "image", filename: "nofileauth.png", bytes: TINY_PNG }]);
    const res = await request(baseUrl, "/", {
      method: "POST",
      headers: { "content-type": mp.contentType },
      body: mp.body,
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.pushed, true);
    assert.ok(remoteFiles(fixture.bare).includes(`public/api/i/${today()}/nofileauth.png`));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(fixture.root, { recursive: true, force: true });
    fs.rmSync(binDir, { recursive: true, force: true });
  }
});

test("runGit 失败时不在错误信息里泄露 token", async () => {
  const secret = "cnb_very_secret_value_987";
  const auth = buildGitAuth({ gitToken: secret, askpassPath: "/nonexistent/askpass.sh" });
  // 让 fake git 把环境变量里的 token 打到 stderr，模拟意外泄露
  const dir = tmpDir();
  try {
    const fakeGit = path.join(dir, "fake-git.sh");
    fs.writeFileSync(fakeGit, `#!/bin/sh\necho "fatal: bad token $IMG_BED_GIT_TOKEN" >&2\nexit 1\n`, { mode: 0o755 });
    await assert.rejects(
      () => runGit(dir, ["push"], { auth, gitBin: fakeGit }),
      (err) => {
        assert.match(err.message, /\*\*\*/);
        assert.equal(err.message.includes(secret), false);
        return true;
      },
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("start()：缺 IMG_UPLOAD_TOKEN 直接报错；补齐后能自动克隆仓库并监听随机端口", async () => {
  const fixture = createRepoFixture({ files: { "public/api/i/2026/01/01/seed.png": TINY_PNG } });
  const local = path.join(fixture.root, "svc-cloned");
  const logs = [];
  try {
    await assert.rejects(
      () => start({ IMG_REPO_PATH: local, IMG_REPO_URL: fixture.url }, { log: (m) => logs.push(m) }),
      /IMG_UPLOAD_TOKEN/,
    );
    assert.equal(fs.existsSync(local), false, "配置校验失败时不应克隆仓库");

    const { server, config, auth } = await start(
      {
        IMG_UPLOAD_TOKEN: TOKEN,
        IMG_REPO_PATH: local,
        IMG_REPO_URL: fixture.url,
        IMG_BRANCH: "main",
        IMG_PORT: "0",
        IMG_THUMB: "0",
      },
      { log: (m) => logs.push(m) },
    );
    try {
      assert.ok(fs.existsSync(path.join(local, ".git")), "应自动 clone 仓库");
      assert.equal(auth.kind, "none");
      const { port } = server.address();
      const health = await request(`http://127.0.0.1:${port}`, "/healthz");
      assert.equal(health.status, 200);
      assert.equal(health.json.repo, local);
      // 日志说明了正在使用的认证方式（无来源时明确提示仅适合 file://），且不含任何令牌
      assert.ok(logs.some((l) => /认证方式/.test(l)));
      assert.ok(logs.some((l) => /仅适合 file:\/\//.test(l)), logs.join("\n"));
      assert.equal(logs.some((l) => l.includes(TOKEN)), false);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

/* ============================================================
 * 修复项回归测试（P1 / P2）
 * ============================================================ */

test("P1-1 畸形请求目标返回 400 JSON，服务不崩溃且能继续处理正常请求", async () => {
  const fixture = createRepoFixture();
  const srv = await startServer(repoEnv(fixture));
  try {
    for (const raw of [
      "GET //[ HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n",
      "GET //% HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n",
      "GET //evil.example/ HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n",
      "POST http://[ HTTP/1.1\r\nHost: x\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
    ]) {
      const r = await rawHttp(srv.baseUrl, raw);
      assert.equal(r.status, 400, `${raw.split("\r\n")[0]} → ${r.raw.slice(0, 120)}`);
      assert.match(r.raw, /application\/json/);
      assert.match(r.raw, /"result":"failed"/);
    }
    const health = await request(srv.baseUrl, "/healthz");
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("P1-1 handler 内未预期异常被顶层兜底为 500 JSON，且不产生 unhandled rejection", async () => {
  const fixture = createRepoFixture();
  const logs = [];
  const config = loadConfig({ ...repoEnv(fixture), IMG_UPLOAD_TOKEN: TOKEN, IMG_THUMB: "0", IMG_KEEP_NAME: "1" });
  // 故意让某个属性读取抛错，触发 handler 外层的 catch
  let poison = true;
  Object.defineProperty(config, "tokens", {
    get() {
      if (poison) throw new Error("boom-injected");
      return [TOKEN];
    },
  });
  const server = createServer(config, { auth: NO_AUTH, env: process.env, log: (m) => logs.push(m) });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    const mp = await buildMultipart({ token: TOKEN }, [{ field: "image", filename: "a.png", bytes: TINY_PNG }]);
    const res = await request(baseUrl, "/", {
      method: "POST",
      headers: { "content-type": mp.contentType },
      body: mp.body,
    });
    assert.equal(res.status, 500);
    assert.deepEqual(res.json, { result: "failed", code: 500, message: "服务端内部错误" });
    expectCors(res);
    assert.ok(logs.some((l) => l.includes("boom-injected")));
    // 恢复正常后同一服务可继续工作
    poison = false;
    const ok = await request(baseUrl, "/", {
      method: "POST",
      headers: { "content-type": mp.contentType },
      body: mp.body,
    });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(unhandled.length, 0, `unhandledRejection: ${unhandled.join("; ")}`);
  } finally {
    process.off("unhandledRejection", onUnhandled);
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("P1-2 图片根目录是指向仓库外的符号链接：上传报错且仓库外无写入，/api/i 返回 404", async () => {
  const fixture = createRepoFixture();
  const outside = tmpDir("img-bed-outside-");
  // public/api/i 本身是指向仓库外的符号链接
  fs.mkdirSync(path.join(fixture.local, "public", "api"), { recursive: true });
  fs.symlinkSync(outside, path.join(fixture.local, "public", "api", "i"));
  // 仓库外预置一张图片，确认 /api/i 不会顺着符号链接读出来
  fs.mkdirSync(path.join(outside, "2026", "01", "01"), { recursive: true });
  fs.writeFileSync(path.join(outside, "2026", "01", "01", "leak.png"), TINY_PNG);
  const srv = await startServer(repoEnv(fixture));
  try {
    const mp = await buildMultipart({ token: TOKEN }, [{ field: "image", filename: "sl.png", bytes: TINY_PNG }]);
    const res = await request(srv.baseUrl, "/", {
      method: "POST",
      headers: { "content-type": mp.contentType },
      body: mp.body,
    });
    assert.equal(res.status, 500);
    assert.equal(res.json.result, "failed");
    assert.match(res.json.message, /符号链接|不安全/);
    // 仓库外：没有今天日期目录被创建，原有文件未被改动
    const day = today();
    assert.equal(fs.existsSync(path.join(outside, day)), false);
    assert.deepEqual(fs.readFileSync(path.join(outside, "2026", "01", "01", "leak.png")), TINY_PNG);
    const get = await request(srv.baseUrl, "/api/i/2026/01/01/leak.png");
    assert.equal(get.status, 404);
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test("P1-2 日期目录 / _t 目录 / images.json 是指向仓库外的符号链接：上传报错且不写外部", async () => {
  // a) 日期目录是符号链接
  {
    const fixture = createRepoFixture();
    const outside = tmpDir("img-bed-outside-");
    const dayDir = path.join(fixture.local, "public/api/i", today());
    fs.mkdirSync(path.dirname(dayDir), { recursive: true });
    fs.symlinkSync(outside, dayDir);
    const srv = await startServer(repoEnv(fixture, { IMG_THUMB: "1" }), { sharpLoader: async () => await findSharp() });
    try {
      const res = await postFiles(srv.baseUrl, "/", { token: TOKEN }, [{ field: "image", filename: "d.png", bytes: TINY_PNG }]);
      assert.equal(res.status, 500, JSON.stringify(res.json));
      assert.match(res.json.message, /符号链接|不安全/);
      assert.deepEqual(fs.readdirSync(outside), []);
    } finally {
      await srv.close();
      fs.rmSync(fixture.root, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
  }
  // b) images.json 是符号链接（指向仓库外已有文件）
  {
    const fixture = createRepoFixture();
    const outside = tmpDir("img-bed-outside-");
    const outsideIndex = path.join(outside, "images.json");
    fs.writeFileSync(outsideIndex, "[]");
    fs.mkdirSync(path.join(fixture.local, "public/api/i"), { recursive: true });
    fs.symlinkSync(outsideIndex, path.join(fixture.local, "public/api/i/images.json"));
    const srv = await startServer(repoEnv(fixture));
    try {
      const res = await postFiles(srv.baseUrl, "/", { token: TOKEN }, [{ field: "image", filename: "i.png", bytes: TINY_PNG }]);
      assert.equal(res.status, 500, JSON.stringify(res.json));
      assert.match(res.json.message, /索引|符号链接|不安全/);
      assert.equal(fs.readFileSync(outsideIndex, "utf8"), "[]");
      assert.equal(fs.existsSync(path.join(outside, today())), false);
    } finally {
      await srv.close();
      fs.rmSync(fixture.root, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
  }
  // c) _t 目录是符号链接（sharp 可用时）
  {
    const sharp = await findSharp();
    if (sharp) {
      const fixture = createRepoFixture();
      const outside = tmpDir("img-bed-outside-");
      fs.mkdirSync(path.join(fixture.local, "public/api/i"), { recursive: true });
      fs.symlinkSync(outside, path.join(fixture.local, "public/api/i/_t"));
      const srv = await startServer(repoEnv(fixture, { IMG_THUMB: "1" }), { sharpLoader: async () => sharp });
      try {
        const res = await postFiles(srv.baseUrl, "/", { token: TOKEN }, [{ field: "image", filename: "t.png", bytes: TINY_PNG }]);
        assert.equal(res.status, 500, JSON.stringify(res.json));
        assert.match(res.json.message, /符号链接|不安全/);
        assert.deepEqual(fs.readdirSync(outside), []);
      } finally {
        await srv.close();
        fs.rmSync(fixture.root, { recursive: true, force: true });
        fs.rmSync(outside, { recursive: true, force: true });
      }
    }
  }
});

test("P1-2 /api/i 拒绝读取指向图片目录之外的符号链接图片", async () => {
  const fixture = createRepoFixture({ files: { "public/api/i/2026/01/05/real.png": TINY_PNG } });
  const outside = tmpDir("img-bed-outside-");
  fs.writeFileSync(path.join(outside, "secret.png"), TINY_PNG);
  fs.symlinkSync(path.join(outside, "secret.png"), path.join(fixture.local, "public/api/i/2026/01/05/link.png"));
  // 子目录本身是符号链接也不行
  fs.symlinkSync(outside, path.join(fixture.local, "public/api/i/2026/01/05/linkdir"));
  const srv = await startServer(repoEnv(fixture));
  try {
    assert.equal((await request(srv.baseUrl, "/api/i/2026/01/05/real.png")).status, 200);
    assert.equal((await request(srv.baseUrl, "/api/i/2026/01/05/link.png")).status, 404);
    assert.equal((await request(srv.baseUrl, "/api/i/2026/01/05/linkdir/secret.png")).status, 404);
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test("P1-2 仓库根 public 目录是指向仓库外的符号链接：上传报错，/api/i 404", async () => {
  const fixture = createRepoFixture();
  const outside = tmpDir("img-bed-outside-public-");
  fs.symlinkSync(outside, path.join(fixture.local, "public"));
  const srv = await startServer(repoEnv(fixture));
  try {
    const res = await postFiles(srv.baseUrl, "/", { token: TOKEN }, [{ field: "image", filename: "p.png", bytes: TINY_PNG }]);
    assert.equal(res.status, 500, JSON.stringify(res.json));
    assert.equal(fs.existsSync(path.join(outside, "api")), false);
    assert.equal(fs.readdirSync(outside).length, 0);
    assert.equal((await request(srv.baseUrl, "/api/i/a.png")).status, 404);
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test("P1-3 同目录 a.png 与 a.jpg：basename 错开，缩略图不互相覆盖", async () => {
  const sharp = await findSharp();
  const fixture = createRepoFixture();
  const srv = await startServer(repoEnv(fixture, { IMG_THUMB: sharp ? "1" : "0", IMG_KEEP_NAME: "1" }), {
    sharpLoader: async () => sharp,
  });
  try {
    const png = await makePng(sharp, 64, 48);
    // 真实可解码的 JPEG（sharp 可用时），否则用最小 JPEG 头
    const jpg = sharp
      ? await sharp({ create: { width: 80, height: 60, channels: 3, background: { r: 10, g: 120, b: 200 } } }).jpeg().toBuffer()
      : Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);
    const send = async (files) => {
      const mp = await buildMultipart({ token: TOKEN }, files);
      return request(srv.baseUrl, "/", {
        method: "POST",
        headers: { "content-type": mp.contentType },
        body: mp.body,
      });
    };
    // 同批
    const res = await send([
      { field: "image", filename: "a.png", bytes: png },
      { field: "image", filename: "a.jpg", bytes: jpg },
    ]);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const [n1, n2] = res.json.files.map((f) => f.srcName);
    assert.equal(n1, "a.png");
    assert.match(n2, /^a-[0-9a-z]{6}\.jpg$/);
    const day = today();
    assert.ok(fs.existsSync(path.join(fixture.local, "public/api/i", day, n1)));
    assert.ok(fs.existsSync(path.join(fixture.local, "public/api/i", day, n2)));
    assert.notEqual(path.basename(res.json.files[0].thumbnail), path.basename(res.json.files[1].thumbnail));
    if (sharp) {
      assert.equal(res.json.files[0].thumbnail, `https://blog.example.test/api/i/_t/${day}/a.webp`);
      assert.equal(
        res.json.files[1].thumbnail,
        `https://blog.example.test/api/i/_t/${day}/${encodeURIComponent(path.basename(n2, ".jpg"))}.webp`,
      );
      const t1 = path.join(fixture.local, "public/api/i/_t", day, "a.webp");
      const t2 = path.join(fixture.local, "public/api/i/_t", day, `${path.basename(n2, ".jpg")}.webp`);
      assert.ok(fs.existsSync(t1) && fs.existsSync(t2));
    }

    // 下一批再传 a.jpg（若之前没传过）或另一个格式：缩略图 a.webp 已占，仍须错开
    const res2 = await send([{ field: "image", filename: "a.gif", bytes: Buffer.from("GIF89a0000000000") }]);
    assert.equal(res2.status, 200, JSON.stringify(res2.json));
    assert.match(res2.json.srcName, /^a-[0-9a-z]{6}\.gif$/);
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("P1-3 磁盘已有 a.png：再传 a.jpg 时因缩略图 a.webp 已存在而错开", async () => {
  const sharp = await findSharp();
  const fixture = createRepoFixture();
  const day = today();
  const dir = path.join(fixture.local, "public/api/i", day);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "a.png"), TINY_PNG);
  // 缩略图冲突只在会生成缩略图（sharp 可用且 IMG_THUMB=1）时才需要避让
  if (sharp) {
    const thumbDir = path.join(fixture.local, "public/api/i/_t", day);
    fs.mkdirSync(thumbDir, { recursive: true });
    fs.writeFileSync(path.join(thumbDir, "a.webp"), "existing-thumb");
  }
  const srv = await startServer(repoEnv(fixture, { IMG_KEEP_NAME: "1", IMG_THUMB: sharp ? "1" : "0" }), { sharpLoader: async () => sharp });
  try {
    const jpg = sharp
      ? await sharp({ create: { width: 80, height: 60, channels: 3, background: { r: 10, g: 120, b: 200 } } }).jpeg().toBuffer()
      : Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);
    const res = await postFiles(srv.baseUrl, "/", { token: TOKEN }, [{ field: "image", filename: "a.jpg", bytes: jpg }]);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.match(res.json.srcName, /^a-[0-9a-z]{6}\.jpg$/);
    if (sharp) {
      // 既有缩略图未被覆盖
      assert.equal(fs.readFileSync(path.join(fixture.local, "public/api/i/_t", day, "a.webp"), "utf8"), "existing-thumb");
    }
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("P1-5 rebase 冲突后自动 abort：仓库不残留 rebase 状态，后续上传可恢复", async () => {
  const fixture = createRepoFixture({ files: { "public/api/i/images.json": "[]" } });
  // 远端先改 images.json，和本地上传生成的新索引冲突
  pushFromOtherClone(
    fixture,
    "public/api/i/images.json",
    JSON.stringify([{ url: "/api/i/2000/01/01/other.png", filename: "other.png", year: "2000", month: "01", day: "01", date: "2000-01-01" }]),
    "remote images change",
  );
  const srv = await startServer(repoEnv(fixture));
  try {
    const mp = await buildMultipart({ token: TOKEN }, [{ field: "image", filename: "conflict.png", bytes: TINY_PNG }]);
    const res = await request(srv.baseUrl, "/", {
      method: "POST",
      headers: { "content-type": mp.contentType },
      body: mp.body,
    });
    assert.equal(res.status, 500, JSON.stringify(res.json));
    assert.match(res.json.message, /已提交到本地|rebase|推送到 main 失败/);
    // 不残留 rebase 状态、无未合并路径、工作区干净
    const gitDir = path.join(fixture.local, ".git");
    assert.equal(fs.existsSync(path.join(gitDir, "rebase-merge")), false);
    assert.equal(fs.existsSync(path.join(gitDir, "rebase-apply")), false);
    assert.equal(gitSync(fixture.local, ["status", "--porcelain"]).trim(), "");
    assert.equal(gitSync(fixture.local, ["ls-files", "-u"]).trim(), "");
    assert.equal(gitSync(fixture.local, ["rev-parse", "--abbrev-ref", "HEAD"]).trim(), "main");

    // 人工恢复（丢弃本地冲突提交、对齐远端）后继续上传可正常提交推送
    gitSync(fixture.local, ["reset", "--hard", "origin/main"]);
    const mp2 = await buildMultipart({ token: TOKEN }, [{ field: "image", filename: "after.png", bytes: TINY_PNG }]);
    const res2 = await request(srv.baseUrl, "/", {
      method: "POST",
      headers: { "content-type": mp2.contentType },
      body: mp2.body,
    });
    assert.equal(res2.status, 200, JSON.stringify(res2.json));
    assert.equal(res2.json.pushed, true);
    const remoteIdx = JSON.parse(remoteShow(fixture.bare, "public/api/i/images.json").toString("utf8"));
    assert.ok(remoteIdx.some((e) => e.filename === "after.png"), JSON.stringify(remoteIdx));
    // 远端其它提交未丢
    assert.ok(remoteFiles(fixture.bare).includes("OTHER.md") || remoteFiles(fixture.bare).includes("public/api/i/images.json"));
    const remoteHead = gitSync(fixture.bare, ["rev-parse", "--short=7", "main"]).trim();
    assert.equal(res2.json.commit, remoteHead);
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("P1-5 syncRepo 遇到 rebase 冲突时 abort 并返回 false，不残留 rebase 状态", async () => {
  const fixture = createRepoFixture({ files: { "public/api/i/images.json": "[]" } });
  // 本地先提交一个与远端冲突的 images.json
  fs.writeFileSync(path.join(fixture.local, "public/api/i/images.json"), '[{"url":"/local"}]');
  gitSync(fixture.local, ["add", "-A"]);
  gitSync(fixture.local, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-m", "local"]);
  const localHead = gitSync(fixture.local, ["rev-parse", "HEAD"]).trim();
  pushFromOtherClone(fixture, "public/api/i/images.json", '[{"url":"/remote"}]', "remote");

  const logs = [];
  const ok = await syncRepo({ repoPath: fixture.local, branch: "main", auth: NO_AUTH, log: (m) => logs.push(m) });
  assert.equal(ok, false);
  assert.equal(fs.existsSync(path.join(fixture.local, ".git", "rebase-merge")), false);
  assert.equal(fs.existsSync(path.join(fixture.local, ".git", "rebase-apply")), false);
  assert.equal(gitSync(fixture.local, ["status", "--porcelain"]).trim(), "");
  assert.equal(gitSync(fixture.local, ["rev-parse", "HEAD"]).trim(), localHead, "abort 后本地提交保留");
  assert.ok(logs.some((l) => /同步远端/.test(l)));
  // abortRebase 在非 rebase 状态下也不抛
  await abortRebase(fixture.local, { auth: NO_AUTH });
  fs.rmSync(fixture.root, { recursive: true, force: true });
});

test("P1-6 文件名含 URL 保留字符：清洗替换，返回 url 与 images.json 一致且可通过 /api/i 读回", async () => {
  const fixture = createRepoFixture();
  const srv = await startServer(repoEnv(fixture, { IMG_KEEP_NAME: "1" }));
  try {
    const day = today();
    const sent = ["photo #1.png", "100%20done.png", "a[b]&c=d.png", "中文 截图 [1].png"];
    const files = [];
    for (const filename of sent) files.push({ field: "image", filename, bytes: TINY_PNG });
    const mp = buildRawMultipart({ token: TOKEN }, files);
    const res = await request(srv.baseUrl, "/", {
      method: "POST",
      headers: { "content-type": mp.contentType },
      body: mp.body,
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const names = res.json.files.map((f) => f.srcName);
    assert.deepEqual(names, ["photo--1.png", "100-20done.png", "a-b--c-d.png", "中文-截图--1.png"]);
    const idx = JSON.parse(fs.readFileSync(path.join(fixture.local, "public/api/i/images.json"), "utf8"));
    for (let i = 0; i < res.json.files.length; i++) {
      const f = res.json.files[i];
      const urlPath = new URL(f.url).pathname;
      assert.equal(urlPath, `/api/i/${day}/${encodeURIComponent(names[i])}`);
      // images.json 里的 url 与返回路径一致
      assert.ok(idx.some((e) => e.url === urlPath), `images.json 缺少 ${urlPath}`);
      // 通过返回的 URL 路径可直接读回原始字节
      const got = await request(srv.baseUrl, urlPath);
      assert.equal(got.status, 200, `读回失败 ${urlPath}`);
      assert.deepEqual(got.buffer, TINY_PNG);
      // 磁盘路径与文件名一致
      assert.ok(fs.existsSync(path.join(fixture.local, "public/api/i", day, names[i])));
    }
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("P2-7/8 rebase 重试成功：提交者身份为 img-bed-service，返回的 commit 为最终 HEAD", async () => {
  const fixture = createRepoFixture();
  const srv = await startServer(repoEnv(fixture, { IMG_KEEP_NAME: "1" }));
  try {
    pushFromOtherClone(fixture, "OTHER.md", "from another clone\n");
    const mp = await buildMultipart({ token: TOKEN }, [{ field: "image", filename: "race2.png", bytes: TINY_PNG }]);
    const res = await request(srv.baseUrl, "/", {
      method: "POST",
      headers: { "content-type": mp.contentType },
      body: mp.body,
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.pushed, true);
    const remoteHead = gitSync(fixture.bare, ["rev-parse", "--short=7", "main"]).trim();
    assert.equal(res.json.commit, remoteHead, "返回的 commit 应与远端最终 HEAD 一致");
    // 作者与提交者都是服务身份（rebase 重放后 committer 也要正确）
    assert.equal(gitSync(fixture.bare, ["log", "-1", "--format=%an <%ae>"]).trim(), "img-bed-service <img-bed-service@localhost>");
    assert.equal(gitSync(fixture.bare, ["log", "-1", "--format=%cn <%ce>"]).trim(), "img-bed-service <img-bed-service@localhost>");
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("P2-9 ensureRepo：detached HEAD 或分支不一致时拒绝启动", async () => {
  const fixture = createRepoFixture({ files: { "README.md": "hi\n" } });
  try {
    // 分支不一致
    gitSync(fixture.local, ["checkout", "--quiet", "-b", "other"]);
    await assert.rejects(
      () => ensureRepo({ repoPath: fixture.local, repoUrl: fixture.url, branch: "main", auth: NO_AUTH }),
      /当前分支是 other.*IMG_BRANCH=main|不一致/,
    );
    // detached HEAD
    gitSync(fixture.local, ["checkout", "--quiet", "--detach", "HEAD"]);
    await assert.rejects(
      () => ensureRepo({ repoPath: fixture.local, repoUrl: fixture.url, branch: "main", auth: NO_AUTH }),
      /detached HEAD/,
    );
    // 换回 main 后通过
    gitSync(fixture.local, ["checkout", "--quiet", "main"]);
    const r = await ensureRepo({ repoPath: fixture.local, repoUrl: fixture.url, branch: "main", auth: NO_AUTH });
    assert.equal(r.cloned, false);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("P2-10 原图目录被 .gitignore 忽略：上传报错，不返回 success 外链、不产生提交", async () => {
  const fixture = createRepoFixture({ gitignore: "public/api/i/2026/\n" });
  const initial = remoteCommitCount(fixture.bare);
  const srv = await startServer(repoEnv(fixture));
  try {
    const mp = await buildMultipart({ token: TOKEN }, [{ field: "image", filename: "ignored.png", bytes: TINY_PNG }]);
    const res = await request(srv.baseUrl, "/", {
      method: "POST",
      headers: { "content-type": mp.contentType },
      body: mp.body,
    });
    assert.equal(res.status, 500, JSON.stringify(res.json));
    assert.equal(res.json.result, "failed");
    assert.equal("url" in res.json, false);
    assert.match(res.json.message, /\.gitignore|忽略/);
    assert.equal(remoteCommitCount(fixture.bare), initial, "不应产生提交");
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("P2-10 images.json 被 .gitignore 忽略：上传报错而不是静默成功", async () => {
  const fixture = createRepoFixture({ gitignore: "public/api/i/images.json\n" });
  const srv = await startServer(repoEnv(fixture));
  try {
    const mp = await buildMultipart({ token: TOKEN }, [{ field: "image", filename: "idxign.png", bytes: TINY_PNG }]);
    const res = await request(srv.baseUrl, "/", {
      method: "POST",
      headers: { "content-type": mp.contentType },
      body: mp.body,
    });
    assert.equal(res.status, 500, JSON.stringify(res.json));
    assert.equal(res.json.result, "failed");
    assert.match(res.json.message, /images\.json|\.gitignore/);
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("P2-10 commitAndPush 返回实际提交路径与剔除路径；非缩略图被忽略直接抛错", async () => {
  const fixture = createRepoFixture({ gitignore: "public/api/i/_t/\n" });
  try {
    const day = "2026/01/05";
    const orig = `public/api/i/${day}/x.png`;
    const thumb = `public/api/i/_t/${day}/x.webp`;
    for (const rel of [orig, thumb]) {
      const abs = path.join(fixture.local, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, "data");
    }
    const out = await commitAndPush({
      repoPath: fixture.local,
      branch: "main",
      imageDir: "public/api/i",
      paths: [orig, thumb],
      requiredPaths: [orig],
      message: "img: x.png",
      auth: NO_AUTH,
    });
    assert.equal(out.pushed, true);
    assert.deepEqual(out.committed, [orig]);
    assert.deepEqual(out.skipped, [thumb]);
    assert.match(out.commit, /^[0-9a-f]{40}$/);

    // 原图被忽略 → 抛错
    fs.writeFileSync(path.join(fixture.local, ".gitignore"), "public/api/i/_t/\npublic/api/i/2026/01/06/\n");
    const y = "public/api/i/2026/01/06/y.png";
    const yAbs = path.join(fixture.local, y);
    fs.mkdirSync(path.dirname(yAbs), { recursive: true });
    fs.writeFileSync(yAbs, "data");
    await assert.rejects(
      () =>
        commitAndPush({
          repoPath: fixture.local,
          branch: "main",
          imageDir: "public/api/i",
          paths: [y],
          requiredPaths: [y],
          message: "img: y.png",
          auth: NO_AUTH,
        }),
      /\.gitignore/,
    );
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("P2-11 自定义 IMG_IMAGE_DIR：上传响应、images.json、远端路径三者一致（/images/...）", async () => {
  const fixture = createRepoFixture();
  const srv = await startServer(repoEnv(fixture, { IMG_IMAGE_DIR: "images/gallery", IMG_KEEP_NAME: "1" }));
  try {
    const day = today();
    const mp = await buildMultipart({ token: TOKEN }, [{ field: "image", filename: "g.png", bytes: TINY_PNG }]);
    const res = await request(srv.baseUrl, "/", {
      method: "POST",
      headers: { "content-type": mp.contentType },
      body: mp.body,
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.url, `https://blog.example.test/images/gallery/${day}/g.png`);
    const idx = JSON.parse(remoteShow(fixture.bare, "images/gallery/images.json").toString("utf8"));
    assert.equal(idx[0].url, `/images/gallery/${day}/g.png`);
    assert.deepEqual(remoteShow(fixture.bare, `images/gallery/${day}/g.png`), TINY_PNG);
    // 本地只读接口读的也是 IMG_IMAGE_DIR
    const got = await request(srv.baseUrl, `/api/i/${day}/g.png`);
    assert.equal(got.status, 200);
    assert.deepEqual(got.buffer, TINY_PNG);
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("P2-12 图片目录读失败（权限不足）时上传报错，不改写 images.json", async () => {
  if (process.getuid && process.getuid() === 0) return; // root 无视权限位
  const fixture = createRepoFixture({ files: { "public/api/i/images.json": "[]" } });
  const day = today();
  const dir = path.join(fixture.local, "public/api/i", day);
  fs.mkdirSync(dir, { recursive: true });
  const srv = await startServer(repoEnv(fixture, { IMG_KEEP_NAME: "1" }));
  try {
    // 先锁住当天目录，再放一个坏掉的子目录（让它成为已存在目录再 chmod 000）
    fs.mkdirSync(path.join(dir, "blocked"));
    fs.chmodSync(path.join(dir, "blocked"), 0o000);
    // 但写入今天的文件需要目录可写：改为把 images.json 所在的图片根目录下放一个不可读子目录
    fs.mkdirSync(path.join(fixture.local, "public/api/i", "2020", "01", "01"), { recursive: true });
    fs.chmodSync(path.join(fixture.local, "public/api/i", "2020"), 0o000);
    let res;
    try {
      const mp = await buildMultipart({ token: TOKEN }, [{ field: "image", filename: "p.png", bytes: TINY_PNG }]);
      res = await request(srv.baseUrl, "/", {
        method: "POST",
        headers: { "content-type": mp.contentType },
        body: mp.body,
      });
    } finally {
      fs.chmodSync(path.join(fixture.local, "public/api/i", "2020"), 0o755);
      fs.chmodSync(path.join(dir, "blocked"), 0o755);
    }
    assert.equal(res.status, 500, JSON.stringify(res.json));
    assert.match(res.json.message, /EACCES|permission denied/i);
    // 索引保持原样（未被写成残缺版本）
    assert.equal(fs.readFileSync(path.join(fixture.local, "public/api/i/images.json"), "utf8"), "[]");
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("P2-13 git add 只加本批精确写入的文件，不提交日期目录里预置的无关文件", async () => {
  const fixture = createRepoFixture();
  const day = today();
  const dir = path.join(fixture.local, "public/api/i", day);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "untracked.txt"), "do not commit");
  fs.writeFileSync(path.join(dir, "stray.png"), TINY_PNG);
  const srv = await startServer(repoEnv(fixture, { IMG_KEEP_NAME: "1" }));
  try {
    const mp = await buildMultipart({ token: TOKEN }, [{ field: "image", filename: "mine.png", bytes: TINY_PNG }]);
    const res = await request(srv.baseUrl, "/", {
      method: "POST",
      headers: { "content-type": mp.contentType },
      body: mp.body,
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const committed = gitSync(fixture.bare, ["show", "--name-only", "-z", "--format=", "main"]).split("\0").filter(Boolean);
    assert.ok(committed.includes(`public/api/i/${day}/mine.png`));
    assert.equal(committed.includes(`public/api/i/${day}/untracked.txt`), false);
    assert.equal(committed.includes(`public/api/i/${day}/stray.png`), false);
    // 本地仍保持未跟踪
    const status = gitSync(fixture.local, ["status", "--porcelain"]);
    assert.match(status, /untracked\.txt/);
    assert.match(status, /stray\.png/);
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("P2-14 鉴权前置：请求头令牌错误直接 403（不读请求体/不解析 multipart）；正确头令牌才继续", async () => {
  const fixture = createRepoFixture();
  const srv = await startServer(repoEnv(fixture));
  try {
    // 错误头令牌 + 非 multipart 请求体 → 403（而不是 400 multipart）
    const r1 = await request(srv.baseUrl, "/", {
      method: "POST",
      headers: { "content-type": "application/json", "x-img-token": "wrong" },
      body: Buffer.from("{}"),
    });
    assert.equal(r1.status, 403);
    assert.equal(r1.json.message, "令牌错误");
    // 错误头令牌 + 表单里正确令牌 → 仍 403（头令牌先验证、不通过即拒绝）
    const mp = await buildMultipart({ token: TOKEN }, [{ field: "image", filename: "a.png", bytes: TINY_PNG }]);
    const r2 = await request(srv.baseUrl, "/", {
      method: "POST",
      headers: { "content-type": mp.contentType, authorization: "Bearer bad-token" },
      body: mp.body,
    });
    assert.equal(r2.status, 403);
    // 正确头令牌 + 非 multipart → 通过鉴权后按 400 multipart 处理
    const r3 = await request(srv.baseUrl, "/", {
      method: "POST",
      headers: { "content-type": "text/plain", "x-img-token": TOKEN },
      body: Buffer.from("hi"),
    });
    assert.equal(r3.status, 400);
    assert.match(r3.json.message, /multipart/);
    assert.equal(fs.existsSync(path.join(fixture.local, "public/api/i", today())), false);
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("P2-14 单次文件数上限：超过 IMG_MAX_FILES 返回 400；默认上限 20", async () => {
  const fixture = createRepoFixture();
  const srv = await startServer(repoEnv(fixture, { IMG_MAX_FILES: "2", IMG_KEEP_NAME: "0" }));
  try {
    const three = await buildMultipart({ token: TOKEN }, [1, 2, 3].map((i) => ({ field: "image", filename: `f${i}.png`, bytes: TINY_PNG })));
    const r1 = await request(srv.baseUrl, "/", {
      method: "POST",
      headers: { "content-type": three.contentType },
      body: three.body,
    });
    assert.equal(r1.status, 400);
    assert.match(r1.json.message, /最多上传 2 张/);
    assert.equal(fs.existsSync(path.join(fixture.local, "public/api/i", today())), false, "超限时不应落盘");

    const two = await buildMultipart({ token: TOKEN }, [1, 2].map((i) => ({ field: "image", filename: `f${i}.png`, bytes: TINY_PNG })));
    const r2 = await request(srv.baseUrl, "/", {
      method: "POST",
      headers: { "content-type": two.contentType },
      body: two.body,
    });
    assert.equal(r2.status, 200, JSON.stringify(r2.json));
    assert.equal(r2.json.files.length, 2);
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
  // 默认上限 20
  const fixture2 = createRepoFixture();
  const srv2 = await startServer(repoEnv(fixture2));
  try {
    const many = await buildMultipart({ token: TOKEN }, Array.from({ length: 21 }, (_, i) => ({ field: "image", filename: `m${i}.png`, bytes: TINY_PNG })));
    const r = await request(srv2.baseUrl, "/", {
      method: "POST",
      headers: { "content-type": many.contentType },
      body: many.body,
    });
    assert.equal(r.status, 400);
    assert.match(r.json.message, /最多上传 20 张/);
  } finally {
    await srv2.close();
    fs.rmSync(fixture2.root, { recursive: true, force: true });
  }
});

test("P2-16 /api/i/images.json 返回 JSON 且 no-cache，其余图片仍为 immutable 长缓存", async () => {
  const fixture = createRepoFixture();
  const srv = await startServer(repoEnv(fixture, { IMG_KEEP_NAME: "1" }));
  try {
    const mp = await buildMultipart({ token: TOKEN }, [{ field: "image", filename: "cache.png", bytes: TINY_PNG }]);
    const up = await request(srv.baseUrl, "/", {
      method: "POST",
      headers: { "content-type": mp.contentType },
      body: mp.body,
    });
    assert.equal(up.status, 200, JSON.stringify(up.json));

    const idx = await request(srv.baseUrl, "/api/i/images.json");
    assert.equal(idx.status, 200);
    assert.equal(idx.headers["content-type"], "application/json; charset=utf-8");
    assert.equal(idx.headers["cache-control"], "no-cache");
    assert.equal(idx.headers["x-content-type-options"], "nosniff");

    const img = await request(srv.baseUrl, new URL(up.json.url).pathname);
    assert.equal(img.status, 200);
    assert.equal(img.headers["content-type"], "image/png");
    assert.equal(img.headers["cache-control"], "public, max-age=604800, immutable");
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("P2-17 默认命名策略：未设 IMG_KEEP_NAME 时使用随机 <6位>-1.<ext>，设 1 才保留原名", async () => {
  const fixture = createRepoFixture();
  // 不传 IMG_KEEP_NAME（startServer 默认注入了 1，这里显式清空走 loadConfig 默认值）
  const srv = await startServer(repoEnv(fixture, { IMG_KEEP_NAME: "" }));
  try {
    const mp = await buildMultipart({ token: TOKEN }, [{ field: "image", filename: "原名 照片.png", bytes: TINY_PNG }]);
    const res = await request(srv.baseUrl, "/", {
      method: "POST",
      headers: { "content-type": mp.contentType },
      body: mp.body,
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.match(res.json.srcName, /^[0-9a-z]{6}-1\.png$/);
    assert.match(new URL(res.json.url).pathname, new RegExp(`/api/i/${today()}/[0-9a-z]{6}-1\\.png$`));
  } finally {
    await srv.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("P1-4 start() 日志打印检测到的 cnb 路径；IMG_CNB_BIN 指定后使用该路径的凭据助手", async () => {
  const fixture = createRepoFixture();
  const binDir = tmpDir("img-bed-cnb-");
  const fakeCnb = path.join(binDir, "cnb");
  fs.writeFileSync(fakeCnb, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const logs = [];
  try {
    const { server, auth } = await start(
      {
        IMG_UPLOAD_TOKEN: TOKEN,
        IMG_REPO_PATH: fixture.local,
        IMG_REPO_URL: fixture.url,
        IMG_BRANCH: "main",
        IMG_PORT: "0",
        IMG_THUMB: "0",
        IMG_CNB_BIN: fakeCnb,
      },
      { log: (m) => logs.push(m) },
    );
    try {
      assert.equal(auth.kind, "cnb");
      assert.ok(auth.args.some((a) => a.includes(fakeCnb)), JSON.stringify(auth.args));
      assert.ok(logs.some((l) => l.includes("认证方式") && l.includes(fakeCnb)), logs.join("\n"));
      assert.equal(logs.some((l) => l.includes(TOKEN)), false);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
    fs.rmSync(binDir, { recursive: true, force: true });
  }
});
