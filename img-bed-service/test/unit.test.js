import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  ASKPASS_TOKEN_ENV,
  buildGitArgv,
  buildGitAuth,
  buildGitEnv,
  cnbCredentialHelper,
  createAuth,
  findCnbCli,
  friendlyGitError,
  isAuthError,
  isIgnoredAddError,
  isThumbPath,
  redactSecrets,
  shellSingleQuote,
  stripThumbPaths,
} from "../src/git.js";
import { parseRequestTarget, resolveImageRequest, tokenFromHeaders } from "../src/server.js";
import { publicUrl, tokenMatches } from "../src/upload.js";
import { execFileSync } from "node:child_process";
import { tmpDir } from "./helpers.js";

test("tokenMatches：多令牌 timing-safe 比较", () => {
  const allowed = ["alpha-token", "beta-token-2"];
  assert.equal(tokenMatches("alpha-token", allowed), true);
  assert.equal(tokenMatches("beta-token-2", allowed), true);
  assert.equal(tokenMatches("  beta-token-2 ", allowed), true);
  assert.equal(tokenMatches("wrong", allowed), false);
  assert.equal(tokenMatches("alpha-token-x", allowed), false);
  assert.equal(tokenMatches("", allowed), false);
  assert.equal(tokenMatches(undefined, allowed), false);
  assert.equal(tokenMatches("alpha-token", []), false);
});

test("publicUrl 去掉 public/ 前缀、逐段编码并拼接 baseUrl", () => {
  assert.equal(publicUrl("https://blog.meowrain.cn", "public/api/i/2026/01/05/a.png"), "https://blog.meowrain.cn/api/i/2026/01/05/a.png");
  assert.equal(publicUrl("https://blog.meowrain.cn", "public/api/i/_t/2026/01/05/a.webp"), "https://blog.meowrain.cn/api/i/_t/2026/01/05/a.webp");
  // 中文与空格按路径段编码，不编码 `/`
  assert.equal(
    publicUrl("https://blog.meowrain.cn", "public/api/i/2026/01/05/中文 截图.png"),
    `https://blog.meowrain.cn/api/i/2026/01/05/${encodeURIComponent("中文 截图.png")}`,
  );
  // 自定义目录同样去掉 public/ 规则
  assert.equal(publicUrl("https://blog.meowrain.cn/", "images/g/2026/01/05/a.png"), "https://blog.meowrain.cn/images/g/2026/01/05/a.png");
});

test("buildGitAuth：设置 IMG_GIT_TOKEN 时用 GIT_ASKPASS，token 不进 argv", () => {
  const secret = "cnb_super_secret_token_123";
  const auth = buildGitAuth({ gitToken: secret, hasCnb: true, askpassPath: "/tmp/askpass.sh" });
  assert.equal(auth.kind, "token");
  assert.equal(auth.env.GIT_ASKPASS, "/tmp/askpass.sh");
  assert.equal(auth.env[ASKPASS_TOKEN_ENV], secret);
  // token 不得出现在任何命令行参数里
  assert.equal(auth.args.some((a) => a.includes(secret)), false);
  const argv = buildGitArgv("/repo", auth, ["push", "origin", "HEAD:main"]);
  assert.equal(argv.some((a) => a.includes(secret)), false);
  // 环境变量里保留了 token 供 askpass 读取
  const env = buildGitEnv(auth, { PATH: "/usr/bin", GIT_ASKPASS: "/evil/askpass" });
  assert.equal(env[ASKPASS_TOKEN_ENV], secret);
  assert.equal(env.GIT_ASKPASS, "/tmp/askpass.sh");
  assert.equal(env.GIT_TERMINAL_PROMPT, "0");
  // 清空既有 helper，避免系统凭据管理器抢先
  assert.deepEqual(auth.args, ["-c", "credential.helper=", "-c", "credential.username=cnb"]);
});

test("buildGitAuth：未设 token 且无 cnb 时明确提示仅适合 file://；有 cnb 时用检测到的绝对路径构造助手", () => {
  const none = buildGitAuth({ gitToken: "", cnbPath: "" });
  assert.equal(none.kind, "none");
  assert.deepEqual(none.args, []);
  assert.deepEqual(none.env, {});
  assert.match(none.describe, /无 git 认证来源|仅适合 file:\/\/|仅适合 file:/);
  assert.match(none.describe, /file:\/\//);

  const cnb = buildGitAuth({ gitToken: "", cnbPath: "/usr/local/bin/cnb" });
  assert.equal(cnb.kind, "cnb");
  assert.equal(cnb.cnbPath, "/usr/local/bin/cnb");
  assert.deepEqual(cnb.args, ["-c", "credential.helper=", "-c", "credential.helper=!'/usr/local/bin/cnb' git-credential"]);
  assert.deepEqual(cnb.env, {});
  assert.match(cnb.describe, /\/usr\/local\/bin\/cnb/);

  // 旧参数 hasCnb 不再被认作 cnb 路径
  const legacy = buildGitAuth({ gitToken: "", hasCnb: true });
  assert.equal(legacy.kind, "none");

  // 有 token 但没有 askpass 路径属于编程错误
  assert.throws(() => buildGitAuth({ gitToken: "x", cnbPath: "" }), /GIT_ASKPASS/);
});

test("cnb 凭据助手：路径含空格/单引号/元字符时仍安全，且真实执行不被 shell 注入", () => {
  // shellSingleQuote：单引号被正确转义
  assert.equal(shellSingleQuote("abc"), "'abc'");
  assert.equal(shellSingleQuote("a'b"), "'a'\\''b'");

  const base = tmpDir();
  // 目录名故意带空格、单引号、$ 与分号，验证不会展开也不会被截断成额外命令
  const weirdDir = path.join(base, "cnb dir's $HOME; touch pwned");
  fs.mkdirSync(weirdDir, { recursive: true });
  const fakeCnb = path.join(weirdDir, "cnb");
  fs.writeFileSync(
    fakeCnb,
    "#!/bin/sh\n# 读 stdin 的 credential 请求并返回固定凭据（模拟 cnb git-credential）\ncat >/dev/null\nprintf 'username=cnbuser\\npassword=cnbpass\\n'\n",
    { mode: 0o755 },
  );
  try {
    const auth = buildGitAuth({ gitToken: "", cnbPath: fakeCnb });
    assert.equal(auth.kind, "cnb");
    const helperArg = auth.args.find((a) => a.startsWith("credential.helper=!"));
    // 路径经过单引号转义后原样出现在 helper 里，没有裸露的空格/分号/$
    assert.equal(helperArg, `credential.helper=!${shellSingleQuote(fakeCnb)} git-credential`);
    // 用真实 git 执行 credential fill，确认 helper 能运行且把凭据交回 git
    const out = execFileSync(
      "git",
      ["-C", base, ...auth.args, "credential", "fill"],
      {
        input: "protocol=https\nhost=cnb.cool\n\n",
        encoding: "utf8",
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      },
    );
    assert.match(out, /username=cnbuser/);
    assert.match(out, /password=cnbpass/);
    // 注入命令没有被执行
    assert.equal(fs.existsSync(path.join(base, "pwned")), false);
    assert.equal(fs.existsSync(path.join(process.cwd(), "pwned")), false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("IMG_CNB_BIN：findCnbCli 优先使用显式路径；createAuth 把它放进 helper", () => {
  const dir = tmpDir();
  const binDir = tmpDir();
  try {
    const explicit = path.join(dir, "cnb");
    fs.writeFileSync(explicit, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    // PATH 里另有 cnb，但显式配置优先
    const onPath = path.join(binDir, "cnb");
    fs.writeFileSync(onPath, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    assert.equal(findCnbCli(binDir, explicit), explicit);
    // 显式路径不存在或不可执行时回退 PATH
    assert.equal(findCnbCli(binDir, path.join(dir, "missing")), onPath);
    const notExec = path.join(dir, "not-exec");
    fs.writeFileSync(notExec, "x");
    assert.equal(findCnbCli(binDir, notExec), onPath);
    assert.equal(findCnbCli("", explicit), explicit);

    const auth = createAuth({ env: { PATH: "" }, cnbBin: explicit });
    assert.equal(auth.kind, "cnb");
    assert.ok(auth.args.some((a) => a.includes(explicit)), JSON.stringify(auth.args));
    // 显式路径失效且 PATH 里也没有：kind=none 且描述里提示配置无效
    const broken = createAuth({ env: { PATH: "" }, cnbBin: path.join(dir, "missing") });
    assert.equal(broken.kind, "none");
    assert.match(broken.describe, /IMG_CNB_BIN/);
    assert.equal(cnbCredentialHelper(explicit), `!${shellSingleQuote(explicit)} git-credential`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(binDir, { recursive: true, force: true });
  }
});

test("buildGitEnv 不继承外部 GIT_ASKPASS/SSH_ASKPASS", () => {
  const env = buildGitEnv(buildGitAuth({}), { PATH: "/bin", GIT_ASKPASS: "/x", SSH_ASKPASS: "/y", FOO: "1" });
  assert.equal(env.GIT_ASKPASS, undefined);
  assert.equal(env.SSH_ASKPASS, undefined);
  assert.equal(env.GIT_TERMINAL_PROMPT, "0");
  assert.equal(env.FOO, "1");
  // 统一提交/变基身份
  assert.equal(env.GIT_AUTHOR_NAME, "img-bed-service");
  assert.equal(env.GIT_AUTHOR_EMAIL, "img-bed-service@localhost");
  assert.equal(env.GIT_COMMITTER_NAME, "img-bed-service");
  assert.equal(env.GIT_COMMITTER_EMAIL, "img-bed-service@localhost");
});

test("findCnbCli 在 PATH 中查找可执行 cnb", () => {
  const dir = tmpDir();
  try {
    assert.equal(findCnbCli(dir), false);
    const fake = path.join(dir, process.platform === "win32" ? "cnb.cmd" : "cnb");
    fs.writeFileSync(fake, "#!/bin/sh\n");
    fs.chmodSync(fake, 0o755);
    assert.equal(findCnbCli(dir), fake);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("redactSecrets 抹掉错误信息中的 token", () => {
  assert.equal(redactSecrets("fatal: bad token abcdef123 for url", ["abcdef123"]), "fatal: bad token *** for url");
  assert.equal(redactSecrets("nothing", ["", "x"]), "nothing");
});

test("isAuthError / friendlyGitError / isIgnoredAddError / stripThumbPaths", () => {
  assert.equal(isAuthError("fatal: could not read Username for 'https://cnb.cool'"), true);
  assert.equal(isAuthError("remote: HTTP Basic: Access denied"), true);
  assert.equal(isAuthError("error: 403 Forbidden"), true);
  assert.equal(isAuthError("! [rejected] main -> main (fetch first)"), false);

  const friendly = friendlyGitError(new Error("Authentication failed for https://cnb.cool"), { kind: "token" }, { commit: "abcdef1234567" });
  assert.match(friendly.message, /CNB 认证失败/);
  assert.match(friendly.message, /IMG_GIT_TOKEN/);
  assert.match(friendly.message, /abcdef1/);
  // 非认证错误原样返回
  const raw = new Error("network down");
  assert.equal(friendlyGitError(raw, { kind: "token" }), raw);

  assert.equal(isIgnoredAddError("The following paths are ignored by one of your .gitignore files: _t"), true);
  assert.equal(isIgnoredAddError("fatal: pathspec did not match"), false);

  assert.equal(isThumbPath("public/api/i/_t/2026/01/05/a.webp", "public/api/i"), true);
  assert.equal(isThumbPath("public/api/i/2026/01/05/a.png", "public/api/i"), false);
  assert.equal(isThumbPath("images/_t/2026/01/05/a.webp", "images"), true);
  // 非 thumb 目录即使名字含 _t 也不算
  assert.equal(isThumbPath("public/api/i/_t2/2026/01/05/a.webp", "public/api/i"), false);

  const kept = stripThumbPaths(
    ["public/api/i/2026/01/05", "public/api/i/images.json", "public/api/i/_t/2026/01/05/a.webp"],
    "public/api/i",
  );
  assert.deepEqual(kept, ["public/api/i/2026/01/05", "public/api/i/images.json"]);
});

test("resolveImageRequest 防路径穿越", () => {
  const repo = "/srv/img-bed";
  const ok = resolveImageRequest(repo, "public/api/i", "/api/i/2026/01/05/a.png");
  assert.equal(ok?.abs, path.resolve(repo, "public/api/i/2026/01/05/a.png"));
  // 中文按 URL 编码
  const cn = resolveImageRequest(repo, "public/api/i", `/api/i/2026/01/05/${encodeURIComponent("中文-photo.png")}`);
  assert.equal(cn?.abs, path.resolve(repo, "public/api/i/2026/01/05/中文-photo.png"));

  for (const bad of [
    "/api/i/../.git/config",
    "/api/i/2026/%2e%2e/%2e%2e/.git/config",
    "/api/i/%2e%2e%2f%2e%2e%2fetc%2fpasswd",
    "/api/i/2026/01/%252e%252e/x.png", // 双重编码后是普通文件名，但解码一次后含 %2e%2e，不当作穿越
    "/api/i/",
    "/api/i/a%00b",
    "/api/i//etc/passwd",
    "/api/i/2026/./a.png",
    "/api/i/..%5c..%5csecret",
    "/other/path",
  ]) {
    const r = resolveImageRequest(repo, "public/api/i", bad);
    if (bad === "/api/i/2026/01/%252e%252e/x.png") {
      // 只解码一次：%252e -> %2e 字面量，仍在图片目录内，不算穿越，但也不能逃出根目录
      assert.ok(r === null || r.abs.startsWith(path.resolve(repo, "public/api/i") + path.sep));
    } else {
      assert.equal(r, null, `应拒绝: ${bad}`);
    }
  }
  // 兄弟目录前缀相同也不行（resolve 后前缀校验）
  const sibling = resolveImageRequest("/srv/img-bed/public/api/i", "public/api/i", "/api/i/../i-evil/x.png");
  assert.equal(sibling, null);
  // 非法百分号编码
  assert.equal(resolveImageRequest(repo, "public/api/i", "/api/i/%E0%A4%A"), null);
});

test("parseRequestTarget：畸形请求目标返回 null，正常路径原样规范化", () => {
  assert.equal(parseRequestTarget("//["), null);
  assert.equal(parseRequestTarget("//evil.example/x"), null);
  assert.equal(parseRequestTarget("http://["), null);
  assert.equal(parseRequestTarget("http://example.com/upload"), null);
  assert.equal(parseRequestTarget(""), null);
  assert.equal(parseRequestTarget("*"), null);
  assert.equal(parseRequestTarget("/"), "/");
  assert.equal(parseRequestTarget("/healthz?x=1"), "/healthz");
  assert.equal(parseRequestTarget("/api/i/2026/01/05/a.png"), "/api/i/2026/01/05/a.png");
  // 百分号编码保留到后续解析，不在这一层解码
  assert.equal(parseRequestTarget("/api/i/%E4%B8%AD.png"), "/api/i/%E4%B8%AD.png");
  // `/./`、`/../` 交给 URL 规范化（穿越仍由 resolveImageRequest 拒绝）
  assert.equal(parseRequestTarget("/api/i/a/../b.png"), "/api/i/b.png");
});

test("tokenFromHeaders：X-Img-Token 与 Authorization: Bearer 取值", () => {
  assert.equal(tokenFromHeaders({ "x-img-token": " abc " }), "abc");
  assert.equal(tokenFromHeaders({ authorization: "Bearer xyz" }), "xyz");
  assert.equal(tokenFromHeaders({ authorization: "bearer  xyz " }), "xyz");
  assert.equal(tokenFromHeaders({ authorization: "Basic abc" }), "");
  assert.equal(tokenFromHeaders({}), "");
});
