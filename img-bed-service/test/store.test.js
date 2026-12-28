import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { loadConfig, normalizeImageDir, parseTokens, resolveDefaultRepoPath } from "../src/config.js";
import {
  PathSafetyError,
  dateParts,
  existsNoFollow,
  parseImagePath,
  pickName,
  repoRelToUrlPath,
  sanitizeBaseName,
  sniffImage,
  thumbPathFor,
  updateIndex,
  writeThumb,
} from "../src/store.js";
import { TINY_PNG, findSharp, tmpDir } from "./helpers.js";

test("sniffImage 识别 png/jpeg/webp/gif/avif/mov/heic 的 magic bytes", () => {
  assert.equal(sniffImage(TINY_PNG)?.ext, ".png");
  assert.equal(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]))?.ext, ".jpg");
  assert.equal(sniffImage(Buffer.from("GIF89a0000000000"))?.ext, ".gif");
  assert.equal(sniffImage(Buffer.from("RIFF0000WEBPVP8 0000"))?.ext, ".webp");
  // avif：ftyp 盒子，兼容 brand 含 avif（即使同时带 mif1 也优先判 avif）
  const avif = Buffer.concat([
    Buffer.from([0, 0, 0, 0x18]),
    Buffer.from("ftypmif1"),
    Buffer.from([0, 0, 0, 0]),
    Buffer.from("mif1avif"),
  ]);
  assert.equal(sniffImage(avif)?.ext, ".avif");
  assert.equal(sniffImage(avif)?.mime, "image/avif");

  // QuickTime MOV：主 brand `qt  `（4 字节，含两个尾空格）
  const mov = Buffer.concat([
    Buffer.from([0, 0, 0, 0x10]),
    Buffer.from("ftypqt  "),
    Buffer.from([0, 0, 0, 0]),
  ]);
  assert.equal(sniffImage(mov)?.ext, ".mov");
  assert.equal(sniffImage(mov)?.mime, "video/quicktime");

  // HEIC：ftypheic / ftypheix / mif1 容器
  const heic = Buffer.concat([
    Buffer.from([0, 0, 0, 0x18]),
    Buffer.from("ftypheic"),
    Buffer.from([0, 0, 0, 0]),
    Buffer.from("mif1heic"),
  ]);
  assert.equal(sniffImage(heic)?.ext, ".heic");
  assert.equal(sniffImage(heic)?.mime, "image/heic");
  const heicMif1 = Buffer.concat([
    Buffer.from([0, 0, 0, 0x10]),
    Buffer.from("ftypmif1"),
    Buffer.from([0, 0, 0, 0]),
  ]);
  assert.equal(sniffImage(heicMif1)?.ext, ".heic");

  // 拒绝：svg、文本、空、过短
  assert.equal(sniffImage(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>")), null);
  assert.equal(sniffImage(Buffer.from("hello world, not an image")), null);
  assert.equal(sniffImage(Buffer.alloc(0)), null);
  assert.equal(sniffImage(Buffer.from("png")), null);
  // 扩展名伪装成 png 的文本不是图片（由调用方按 magic 判断）
  assert.equal(sniffImage(Buffer.from("not really a png file at all")), null);
  // 其它 ftyp（如 mp4）不认
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x10]), Buffer.from("ftypisom"), Buffer.from([0, 0, 0, 0])]);
  assert.equal(sniffImage(mp4), null);
});

test("sanitizeBaseName 清洗路径分隔符、控制字符、空白并保留中文", () => {
  assert.equal(sanitizeBaseName("../../etc/passwd"), "passwd");
  assert.equal(sanitizeBaseName("a\\b\\c.png"), "c");
  assert.equal(sanitizeBaseName("my photo (1).JPG"), "my-photo-(1)");
  assert.equal(sanitizeBaseName("中文 截图.png"), "中文-截图");
  assert.equal(sanitizeBaseName("  ..--hidden--.png"), "hidden");
  assert.equal(sanitizeBaseName("mid..dots--ok.png"), "mid..dots--ok");
  assert.equal(sanitizeBaseName("\u0000\u0001bad\u001fname.png"), "bad-name");
  assert.equal(sanitizeBaseName("a:b*c?d\"e<f>g|h.png"), "a-b-c-d-e-f-g-h");
  // URL 保留字符 # % & ? 一律替换成 -，避免外链与路径对不上
  assert.equal(sanitizeBaseName("photo #1.png"), "photo--1");
  assert.equal(sanitizeBaseName("100%20done.png"), "100-20done");
  assert.equal(sanitizeBaseName("a&b=c.png"), "a-b-c");
  assert.equal(sanitizeBaseName(""), "image");
  assert.equal(sanitizeBaseName("...."), "image");
  assert.equal(sanitizeBaseName(`${"x".repeat(200)}.png`).length, 80);
});

test("pickName：保留原名、重名追加随机串、随机名模式与 reserved", () => {
  const dir = tmpDir();
  try {
    assert.equal(pickName(dir, { keepName: true, originalName: "假期 照片.png", ext: ".jpg" }), "假期-照片.jpg");
    fs.writeFileSync(path.join(dir, "a.png"), "x");
    const dup = pickName(dir, { keepName: true, originalName: "a.jpg", ext: ".png" });
    assert.match(dup, /^a-[0-9a-z]{6}\.png$/);
    // reserved 防止同批重名
    const r1 = pickName(dir, { keepName: true, originalName: "b.jpg", ext: ".jpg", reserved: new Set(["b.jpg"]) });
    assert.match(r1, /^b-[0-9a-z]{6}\.jpg$/);
    // 不保留原名
    const rnd = pickName(dir, { keepName: false, originalName: "whatever.png", ext: ".png" });
    assert.match(rnd, /^[0-9a-z]{6}-1\.png$/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("pickName：悬空符号链接算占用、缩略图同名冲突（a.png/a.jpg → a.webp）会追加随机后缀", () => {
  const dir = tmpDir();
  const thumbDir = path.join(dir, "_t");
  fs.mkdirSync(thumbDir);
  try {
    // 悬空符号链接：existsSync 会返回 false，lstat 必须判为已占用
    fs.symlinkSync(path.join(dir, "nowhere"), path.join(dir, "dangling.png"));
    assert.equal(existsNoFollow(path.join(dir, "dangling.png")), true);
    const picked = pickName(dir, { keepName: true, originalName: "dangling.png", ext: ".png" });
    assert.match(picked, /^dangling-[0-9a-z]{6}\.png$/);

    // 同批 reserved：先选了 a.png（连带缩略图 a.webp），a.jpg 不能复用
    const reserved = new Set(["a.png", "a.webp"]);
    const second = pickName(dir, { keepName: true, originalName: "a.jpg", ext: ".jpg", reserved, thumbDir });
    assert.match(second, /^a-[0-9a-z]{6}\.jpg$/);

    // 磁盘上已有缩略图 _t/a.webp（例如之前传过 a.png）：a.jpg 也要避让
    fs.writeFileSync(path.join(thumbDir, "a.webp"), "x");
    const third = pickName(dir, { keepName: true, originalName: "a.jpg", ext: ".jpg", thumbDir });
    assert.match(third, /^a-[0-9a-z]{6}\.jpg$/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("URL 规则：repoRelToUrlPath / parseImagePath 去掉 public/ 并逐段编码，默认与自定义目录一致", () => {
  assert.equal(repoRelToUrlPath("public/api/i/2026/01/05/a.png"), "/api/i/2026/01/05/a.png");
  assert.equal(
    repoRelToUrlPath("public/api/i/2026/01/05/中文 截图.png"),
    `/api/i/2026/01/05/${encodeURIComponent("中文 截图.png")}`,
  );
  assert.equal(repoRelToUrlPath("images/gallery/2026/01/05/a.png"), "/images/gallery/2026/01/05/a.png");
  assert.equal(repoRelToUrlPath("public/assets/x.png"), "/assets/x.png");

  const def = parseImagePath("2026/01/05/photo.png", "public/api/i");
  assert.equal(def.url, "/api/i/2026/01/05/photo.png");
  const custom = parseImagePath("2026/01/05/photo.png", "images/gallery");
  assert.equal(custom.url, "/images/gallery/2026/01/05/photo.png");
  const cn = parseImagePath("2026/01/05/中文.png", "public/api/i");
  assert.equal(cn.url, `/api/i/2026/01/05/${encodeURIComponent("中文.png")}`);
  assert.equal(cn.filename, "中文.png");
});

test("dateParts 与 thumbPathFor", () => {
  assert.deepEqual(dateParts(new Date(2026, 0, 5)), { year: "2026", month: "01", day: "05" });
  assert.equal(
    thumbPathFor("public/api/i", "public/api/i/2026/01/05/a.png"),
    "public/api/i/_t/2026/01/05/a.webp",
  );
  assert.equal(thumbPathFor("public/api/i", "other/2026/01/05/a.png"), null);
});

test("updateIndex 保留既有顺序、删除不存在项、新图按日期倒序插入并忽略特殊目录", () => {
  const root = tmpDir();
  try {
    const w = (rel, content) => {
      const abs = path.join(root, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content);
    };
    // 既有索引：新→旧；其中 2026/01/02 的图已从磁盘删除
    const oldIndex = [
      { url: "/api/i/2026/01/03/x.png", filename: "x.png", year: "2026", month: "01", day: "03", date: "2026-01-03" },
      { url: "/api/i/2026/01/02/gone.png", filename: "gone.png", year: "2026", month: "01", day: "02", date: "2026-01-02" },
      { url: "/api/i/2026/01/01/old.png", filename: "old.png", year: "2026", month: "01", day: "01", date: "2026-01-01" },
    ];
    w("images.json", JSON.stringify(oldIndex));
    w("2026/01/03/x.png", "x");
    w("2026/01/01/old.png", "o");
    // 新图
    w("2026/01/04/new.png", "n");
    w("2026/01/01/older.png", "o2");
    // 应忽略的内容
    w("_t/2026/01/04/new.webp", "t");
    w("recycle/2026/01/04/r.png", "r");
    w("cache/2026/01/04/c.png", "c");
    w("gallery-meow/2026/01/04/g.png", "g");
    w("index.html", "h");
    w("favicon.ico", "i");

    const info = updateIndex(root);
    assert.equal(info.added, 2);
    assert.equal(info.removed, 1);
    assert.equal(info.changed, true);
    const out = JSON.parse(fs.readFileSync(path.join(root, "images.json"), "utf8"));
    // 同日期的新图插在同日期既有条目之后（稳定、不扰动旧顺序）
    assert.deepEqual(
      out.map((e) => e.url),
      ["/api/i/2026/01/04/new.png", "/api/i/2026/01/03/x.png", "/api/i/2026/01/01/old.png", "/api/i/2026/01/01/older.png"],
    );
    // 再跑一次无变化
    const again = updateIndex(root);
    assert.equal(again.changed, false);
    assert.equal(again.added, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("writeThumb 生成宽 400、不放大；sharp 不可用时 loadSharp 返回 null", async () => {
  const sharp = await findSharp();
  const dir = tmpDir();
  try {
    if (!sharp) {
      assert.equal(await (await import("../src/store.js")).loadSharp(), null);
      return;
    }
    const big = await sharp({ create: { width: 800, height: 600, channels: 3, background: "#336699" } }).png().toBuffer();
    const src = path.join(dir, "big.png");
    const dst = path.join(dir, "_t", "big.webp");
    fs.writeFileSync(src, big);
    await writeThumb(sharp, src, dst);
    const meta = await sharp(dst).metadata();
    assert.equal(meta.format, "webp");
    assert.equal(meta.width, 400);

    // 小图不放大
    const smallSrc = path.join(dir, "small.png");
    const smallDst = path.join(dir, "_t", "small.webp");
    fs.writeFileSync(smallSrc, TINY_PNG);
    await writeThumb(sharp, smallSrc, smallDst);
    const smallMeta = await sharp(smallDst).metadata();
    assert.equal(smallMeta.width, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("配置加载：必填校验与默认值", () => {
  assert.throws(() => loadConfig({}), /IMG_UPLOAD_TOKEN/);
  assert.throws(() => loadConfig({ IMG_UPLOAD_TOKEN: " , , " }), /IMG_UPLOAD_TOKEN/);
  assert.deepEqual(parseTokens("a, b ,,c"), ["a", "b", "c"]);
  assert.throws(() => normalizeImageDir("../etc"), /IMG_IMAGE_DIR/);
  assert.throws(() => normalizeImageDir("/abs"), /IMG_IMAGE_DIR/);
  assert.equal(normalizeImageDir("public/api/i/"), "public/api/i");
  assert.equal(normalizeImageDir("./public//api/i"), "public/api/i");
  assert.throws(() => loadConfig({ IMG_UPLOAD_TOKEN: "t", IMG_PORT: "70000" }), /IMG_PORT/);

  const cfg = loadConfig({ IMG_UPLOAD_TOKEN: "t1,t2" });
  assert.deepEqual(cfg.tokens, ["t1", "t2"]);
  assert.equal(cfg.repoUrl, "https://cnb.cool/meowyyds/img-bed");
  assert.equal(cfg.branch, "main");
  assert.equal(cfg.baseUrl, "https://blog.meowrain.cn");
  assert.equal(cfg.imageDir, "public/api/i");
  assert.equal(cfg.host, "127.0.0.1");
  assert.equal(cfg.port, 8787);
  assert.equal(cfg.maxBytes, 20 * 1024 * 1024);
  // 默认与 EasyImage 一致：随机名（IMG_KEEP_NAME=0）
  assert.equal(cfg.keepName, false);
  assert.equal(cfg.thumb, true);
  assert.equal(cfg.buildIndex, true);
  assert.equal(cfg.maxFiles, 20);
  assert.equal(cfg.gitToken, "");
  assert.equal(cfg.cnbBin, "");
  // 默认仓库路径由 resolveDefaultRepoPath 解析（worktree 下也能指向真实 ../dev/img-bed）
  assert.equal(cfg.repoPath, resolveDefaultRepoPath());
  if (fs.existsSync("/home/meowrain/projects/img-bed")) {
    assert.equal(cfg.repoPath, "/home/meowrain/projects/img-bed");
  }

  const custom = loadConfig({
    IMG_UPLOAD_TOKEN: "t",
    IMG_KEEP_NAME: "1",
    IMG_THUMB: "false",
    IMG_INDEX: "0",
    IMG_BASE_URL: "https://img.example.test/",
    IMG_PORT: "9999",
    IMG_HOST: "0.0.0.0",
    IMG_BRANCH: "dev",
    IMG_REPO_PATH: "/tmp/x-repo",
    IMG_GIT_TOKEN: "secret-token",
    IMG_CNB_BIN: "/opt/cnb/bin/cnb",
    IMG_MAX_FILES: "5",
  });
  assert.equal(custom.keepName, true);
  assert.equal(custom.maxFiles, 5);
  assert.equal(custom.cnbBin, "/opt/cnb/bin/cnb");
  assert.equal(custom.thumb, false);
  assert.equal(custom.buildIndex, false);
  assert.equal(custom.baseUrl, "https://img.example.test");
  assert.equal(custom.port, 9999);
  assert.equal(custom.host, "0.0.0.0");
  assert.equal(custom.branch, "dev");
  assert.equal(custom.repoPath, path.resolve("/tmp/x-repo"));
  assert.equal(custom.gitToken, "secret-token");
});

test("updateIndex：旧条目的未编码 url 归一化后保留；自定义 imageDir 生成 /images/... 的 url", () => {
  const root = tmpDir();
  try {
    const w = (rel, content) => {
      const abs = path.join(root, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content);
    };
    // 旧格式（未编码中文 URL）的既有索引
    const oldIndex = [
      { url: "/images/gallery/2026/01/03/中文.png", filename: "中文.png", year: "2026", month: "01", day: "03", date: "2026-01-03" },
    ];
    w("images.json", JSON.stringify(oldIndex));
    w("2026/01/03/中文.png", "x");
    w("2026/01/04/new.png", "n");

    const info = updateIndex(root, { imageDir: "images/gallery" });
    assert.equal(info.changed, true);
    const out = JSON.parse(fs.readFileSync(path.join(root, "images.json"), "utf8"));
    assert.deepEqual(
      out.map((e) => e.url),
      [
        "/images/gallery/2026/01/04/new.png",
        `/images/gallery/2026/01/03/${encodeURIComponent("中文.png")}`,
      ],
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("updateIndex：images.json 为符号链接时拒绝；读目录权限错误向上抛且不写索引", () => {
  const root = tmpDir();
  const outside = tmpDir();
  try {
    const outsideIndex = path.join(outside, "images.json");
    fs.writeFileSync(outsideIndex, JSON.stringify([{ url: "/api/i/2026/01/01/x.png" }]));
    fs.mkdirSync(path.join(root, "2026/01/02"), { recursive: true });
    fs.writeFileSync(path.join(root, "2026/01/02/a.png"), "x");
    fs.symlinkSync(outsideIndex, path.join(root, "images.json"));

    assert.throws(() => updateIndex(root), (err) => err instanceof PathSafetyError);
    // 仓库外的目标文件未被改写
    assert.equal(fs.readFileSync(outsideIndex, "utf8"), JSON.stringify([{ url: "/api/i/2026/01/01/x.png" }]));
    fs.unlinkSync(path.join(root, "images.json"));

    // 悬空符号链接也不行
    fs.symlinkSync(path.join(outside, "missing.json"), path.join(root, "images.json"));
    assert.throws(() => updateIndex(root), (err) => err instanceof PathSafetyError);
    fs.unlinkSync(path.join(root, "images.json"));

    // 读目录权限错误：非 root 才能模拟
    if (process.getuid && process.getuid() !== 0) {
      const denied = path.join(root, "2026/01/02");
      fs.chmodSync(denied, 0o000);
      try {
        assert.throws(() => updateIndex(root), /EACCES|permission denied/i);
        // 不应写出索引
        assert.equal(fs.existsSync(path.join(root, "images.json")), false);
      } finally {
        fs.chmodSync(denied, 0o755);
      }
    }
    // 图片根目录不存在：当作空画廊（没有既有索引可对比时不算变化，也不凭空建文件）
    const empty = path.join(tmpDir(), "no-such-dir");
    const info = updateIndex(empty);
    assert.equal(info.total, 0);
    assert.equal(info.changed, false);
    assert.equal(fs.existsSync(path.join(empty, "images.json")), false);
    fs.rmSync(path.dirname(empty), { recursive: true, force: true });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test("writeThumb：目标是符号链接或目录时拒绝写入，不碰仓库外文件", async () => {
  const sharp = await findSharp();
  const dir = tmpDir();
  const outside = tmpDir();
  try {
    if (!sharp) return;
    const src = path.join(dir, "src.png");
    fs.writeFileSync(src, TINY_PNG);
    const outsideFile = path.join(outside, "keep.webp");
    fs.writeFileSync(outsideFile, "untouched");
    fs.mkdirSync(path.join(dir, "_t"), { recursive: true });
    const link = path.join(dir, "_t", "src.webp");
    fs.symlinkSync(outsideFile, link);
    await assert.rejects(() => writeThumb(sharp, src, link), (err) => err instanceof PathSafetyError);
    assert.equal(fs.readFileSync(outsideFile, "utf8"), "untouched");
    // 目录也不能被当成缩略图目标
    const asDir = path.join(dir, "_t", "src2.webp");
    fs.mkdirSync(asDir);
    await assert.rejects(() => writeThumb(sharp, src, asDir), (err) => err instanceof PathSafetyError);

    // _t 目录本身是符号链接：传 root 时逐级检查必须拒绝
    const dir2 = tmpDir();
    try {
      fs.symlinkSync(outside, path.join(dir2, "_t"));
      await assert.rejects(
        () => writeThumb(sharp, src, path.join(dir2, "_t", "x.webp"), undefined, undefined, { root: dir2 }),
        (err) => err instanceof PathSafetyError,
      );
      assert.equal(fs.existsSync(path.join(outside, "x.webp")), false);
    } finally {
      fs.rmSync(dir2, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test("resolveDefaultRepoPath：优先博客兄弟 ../img-bed，其次 worktree 下的 ../../img-bed", () => {
  // 正式部署：<projects>/blog/img-bed-service → 选 <projects>/img-bed
  const normal = resolveDefaultRepoPath("/p/blog/img-bed-service", (p) => p === "/p/img-bed");
  assert.equal(normal, "/p/img-bed");
  // worktree：<projects>/blog-worktrees/<wt>/img-bed-service → 第一候选不存在，选 <projects>/img-bed
  const wt = resolveDefaultRepoPath("/p/blog-worktrees/wt/img-bed-service", (p) => p === "/p/img-bed");
  assert.equal(wt, "/p/img-bed");
  // 两个都存在时优先 ../img-bed
  const both = resolveDefaultRepoPath("/p/blog/img-bed-service", (p) => p === "/p/img-bed");
  assert.equal(both, "/p/img-bed");
  // 都不存在时回退到第一候选
  const none = resolveDefaultRepoPath("/p/blog/img-bed-service", () => false);
  assert.equal(none, "/p/img-bed");
});
