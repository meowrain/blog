/**
 * git 封装：
 *   - 保证仓库存在（缺 .git 时 clone；已有 .git 直接用，不改 remote URL），并校验当前分支
 *   - 认证二选一：GIT_ASKPASS（IMG_GIT_TOKEN）或 cnb 凭据助手（本机 `cnb login`，路径来自 IMG_CNB_BIN / PATH）
 *   - 进程内串行锁；push 被拒时 `pull --rebase --autostash` 后重试（最多 3 次），失败会 abort 清理
 *
 * 安全约定：
 *   - token 不进命令行参数（`ps` 看不到）、不进 .git/config、不进日志/报错
 *   - 所有 git 子进程设置 GIT_TERMINAL_PROMPT=0，避免无 tty 时卡死
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const GIT_TIMEOUT_MS = 180_000;
export const PUSH_ATTEMPTS = 3;
export const COMMIT_NAME = "img-bed-service";
export const COMMIT_EMAIL = "img-bed-service@localhost";
const COMMIT_IDENTITY = ["-c", `user.name=${COMMIT_NAME}`, "-c", `user.email=${COMMIT_EMAIL}`];
/** 凭据环境变量名：只传给 git 子进程，GIT_ASKPASS 脚本从这里读 token */
export const ASKPASS_TOKEN_ENV = "IMG_BED_GIT_TOKEN";
const THUMB_DIR_NAME = "_t";

/* -------------------------------------------------------------- 认证策略 */

/** POSIX shell 单引号转义：路径含空格、引号、$ 等都不会被展开 */
export function shellSingleQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

/** 用检测到的 cnb 绝对路径构造 git credential.helper（不写死 `cnb`，也不经过额外 shell 拼接） */
export function cnbCredentialHelper(cnbPath) {
  return `!${shellSingleQuote(cnbPath)} git-credential`;
}

/**
 * 纯函数：根据 token / 检测到的 cnb 路径构造 git 全局参数与环境变量。
 * 返回 { kind, args, env, describe, cnbPath }。token 永远不出现在 args 里。
 */
export function buildGitAuth({ gitToken = "", cnbPath = "", askpassPath = "" } = {}) {
  const token = String(gitToken || "").trim();
  if (token) {
    if (!askpassPath) throw new Error("buildGitAuth: 使用 IMG_GIT_TOKEN 时必须提供 GIT_ASKPASS 脚本路径");
    return {
      kind: "token",
      cnbPath: "",
      // 清空系统里已有的 credential.helper，确保只有 GIT_ASKPASS 提供凭证
      args: ["-c", "credential.helper=", "-c", "credential.username=cnb"],
      env: { GIT_ASKPASS: askpassPath, [ASKPASS_TOKEN_ENV]: token },
      describe: "IMG_GIT_TOKEN（GIT_ASKPASS 提供凭证）",
    };
  }
  const cnb = String(cnbPath || "").trim();
  if (cnb) {
    return {
      kind: "cnb",
      cnbPath: cnb,
      args: ["-c", "credential.helper=", "-c", `credential.helper=${cnbCredentialHelper(cnb)}`],
      env: {},
      describe: `cnb 凭据助手 ${cnb}（git-credential，复用本机 cnb login）`,
    };
  }
  return {
    kind: "none",
    cnbPath: "",
    args: [],
    env: {},
    describe: "当前无 git 认证来源（未配置 IMG_GIT_TOKEN，PATH 中也没有 cnb），仅适合 file:// 远端",
  };
}

/** 判断候选可执行文件是否可用 */
export function isExecutableFile(candidate) {
  try {
    const stat = fs.statSync(candidate);
    if (!stat.isFile()) return false;
    // POSIX 下要求有可执行位
    return process.platform === "win32" || (stat.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

/**
 * 查找 cnb 可执行文件：
 *   1) 优先使用显式配置的 IMG_CNB_BIN（必须存在且可执行）
 *   2) 否则在 PATH 中查找
 * 找到返回路径，否则返回 false。
 */
export function findCnbCli(envPath = process.env.PATH || "", explicitBin = "") {
  const explicit = String(explicitBin || "").trim();
  if (explicit) {
    const abs = path.resolve(explicit);
    if (isExecutableFile(abs)) return abs;
    // 配了但无效：继续尝试 PATH 查找（createAuth 会在描述里注明）
  }
  const names = process.platform === "win32" ? ["cnb.cmd", "cnb.exe", "cnb.bat", "cnb"] : ["cnb"];
  for (const dir of String(envPath).split(path.delimiter).filter(Boolean)) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return false;
}

/* -------------------------------------------------------------- GIT_ASKPASS */

let askpassFile = null;
let askpassDir = null;

/** 懒创建 GIT_ASKPASS 脚本（0700），进程退出时清理 */
export function ensureAskpass() {
  if (askpassFile) return askpassFile;
  askpassDir = fs.mkdtempSync(path.join(os.tmpdir(), "img-bed-askpass-"));
  askpassFile = path.join(askpassDir, "askpass.sh");
  // git 会带着提示语调用脚本：问用户名时回 cnb，问密码时回环境变量里的 token。
  // 用 printf 而不是 echo，避免 token 中的反斜杠被解释。
  const script = [
    "#!/bin/sh",
    'case "$1" in',
    "  *sername*|*用户名*) printf '%s\\n' 'cnb' ;;",
    `  *) printf '%s\\n' "$${ASKPASS_TOKEN_ENV}" ;;`,
    "esac",
    "",
  ].join("\n");
  fs.writeFileSync(askpassFile, script, { mode: 0o700 });
  process.once("exit", () => {
    try {
      if (askpassDir) fs.rmSync(askpassDir, { recursive: true, force: true });
    } catch {
      /* 清理失败不影响退出 */
    }
  });
  return askpassFile;
}

/** 为当前进程创建认证策略（服务启动时调用一次，测试里也可单独调用） */
export function createAuth({ gitToken = "", cnbBin = "", env = process.env } = {}) {
  const token = String(gitToken || "").trim();
  if (token) {
    return buildGitAuth({ gitToken: token, askpassPath: ensureAskpass() });
  }
  const explicit = String(cnbBin || "").trim();
  const cnbPath = findCnbCli(env.PATH || "", explicit);
  const auth = buildGitAuth({ gitToken: "", cnbPath: cnbPath || "" });
  if (explicit && cnbPath !== path.resolve(explicit)) {
    // IMG_CNB_BIN 配置了但不可用：在描述里说明，方便启动日志排查
    auth.describe += `（注意：IMG_CNB_BIN=${explicit} 不存在或不可执行，已忽略）`;
  }
  return auth;
}

/* -------------------------------------------------------------- 子进程调用 */

/** 把文本里可能出现的 token 替换成 ***，防止错误信息泄漏 */
export function redactSecrets(text, secrets = []) {
  let out = String(text ?? "");
  for (const secret of secrets) {
    const s = String(secret || "");
    if (s.length >= 4) out = out.split(s).join("***");
  }
  return out;
}

export function buildGitEnv(auth, baseEnv = process.env) {
  const env = {
    ...baseEnv,
    GIT_TERMINAL_PROMPT: "0",
    // 统一提交/变基身份（rebase 重放提交时需要 committer），不写 .git/config
    GIT_AUTHOR_NAME: COMMIT_NAME,
    GIT_AUTHOR_EMAIL: COMMIT_EMAIL,
    GIT_COMMITTER_NAME: COMMIT_NAME,
    GIT_COMMITTER_EMAIL: COMMIT_EMAIL,
  };
  // 不继承外部可能存在的 GIT_ASKPASS / SSH_ASKPASS 及身份覆盖，避免干扰
  delete env.GIT_ASKPASS;
  delete env.SSH_ASKPASS;
  if (auth?.env) Object.assign(env, auth.env);
  return env;
}

export function buildGitArgv(cwd, auth, args) {
  // --literal-pathspecs：文件名里可能有 `*`、`?`、`[` 等通配符字符，不能让 git 展开
  return ["--literal-pathspecs", "-C", cwd, ...(auth?.args || []), ...args];
}

export class GitError extends Error {
  constructor(message, { args = [], stderr = "", stdout = "", code = null } = {}) {
    super(message);
    this.name = "GitError";
    this.args = args;
    this.stderr = stderr;
    this.stdout = stdout;
    this.code = code;
  }
}

/**
 * 执行 git 子进程（execFile 语义，支持 stdin 输入；不经过 shell）。
 * 超过 timeout 会被 kill 并报错。
 */
export function runGit(
  cwd,
  args,
  { auth, env = process.env, timeout = GIT_TIMEOUT_MS, gitBin = "git", input, literalPathspecs = true } = {},
) {
  const argv = literalPathspecs ? buildGitArgv(cwd, auth, args) : ["-C", cwd, ...(auth?.args || []), ...args];
  const secrets = [auth?.env?.[ASKPASS_TOKEN_ENV]].filter(Boolean);
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(gitBin, argv, {
        env: buildGitEnv(auth, env),
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (spawnErr) {
      reject(new GitError(`git ${redactSecrets(args.join(" "), secrets)} 启动失败: ${spawnErr.message}`, { args }));
      return;
    }
    const outChunks = [];
    const errChunks = [];
    let settled = false;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGKILL");
      } catch {
        /* 已退出 */
      }
    }, timeout);
    timer.unref?.();

    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };

    child.stdout.on("data", (c) => outChunks.push(c));
    child.stderr.on("data", (c) => errChunks.push(c));
    child.on("error", (err) => {
      // spawn 失败（如 git 不在 PATH）没有 exit 事件
      finish(
        reject,
        new GitError(`git ${redactSecrets(args.join(" "), secrets)} 启动失败: ${err.message}`, {
          args,
          code: err.code ?? null,
        }),
      );
    });
    child.on("close", (code, signal) => {
      const stdout = redactSecrets(Buffer.concat(outChunks).toString("utf8"), secrets);
      const stderr = redactSecrets(Buffer.concat(errChunks).toString("utf8").trim(), secrets);
      if (code === 0 && !timedOut) {
        finish(resolve, stdout);
        return;
      }
      const detail = timedOut
        ? `超时（${timeout}ms）`
        : stderr || redactSecrets(stdout.trim(), secrets) || `退出码 ${code}${signal ? ` (${signal})` : ""}`;
      finish(
        reject,
        new GitError(`git ${redactSecrets(args.join(" "), secrets)} 失败: ${detail}`, {
          args,
          stderr,
          stdout,
          code: timedOut ? "ETIMEDOUT" : code,
        }),
      );
    });

    // 关闭 stdin（子进程不需要输入时）或写入 input
    child.stdin.on("error", () => {
      /* 子进程提前退出时 EPIPE，忽略，结果以 close 为准 */
    });
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

/* -------------------------------------------------------------- 仓库准备 */

export function isGitRepo(dir) {
  return fs.existsSync(path.join(dir, ".git"));
}

/**
 * 校验仓库当前分支等于期望分支。detached HEAD 或分支不一致都拒绝（返回清晰错误）。
 */
export async function verifyRepoBranch(repoPath, branch, { auth, env = process.env } = {}) {
  let current;
  try {
    current = (await runGit(repoPath, ["symbolic-ref", "--quiet", "--short", "HEAD"], { auth, env })).trim();
  } catch {
    throw new Error(
      `图床仓库 ${repoPath} 处于 detached HEAD 状态，无法确认当前分支；请切换到 ${branch} 分支后再启动`,
    );
  }
  if (current !== branch) {
    throw new Error(`图床仓库当前分支是 ${current}，与 IMG_BRANCH=${branch} 不一致；请切换分支或修改 IMG_BRANCH`);
  }
  return current;
}

/**
 * 确保本地仓库可用：
 *   - 已有 .git → 直接使用（不修改 remote URL），并校验当前分支
 *   - 缺 .git → 父目录建好后按 repoUrl/branch 单分支 clone，并校验分支
 */
export async function ensureRepo({ repoPath, repoUrl, branch, auth, log = () => {}, env = process.env }) {
  if (isGitRepo(repoPath)) {
    log(`使用已有仓库 ${repoPath}（不改动 remote）`);
    await verifyRepoBranch(repoPath, branch, { auth, env });
    return { cloned: false };
  }
  if (fs.existsSync(repoPath)) {
    const entries = fs.readdirSync(repoPath);
    if (entries.length > 0) {
      throw new Error(`${repoPath} 已存在但缺少 .git，无法作为图床仓库使用（请清空该目录或换 IMG_REPO_PATH）`);
    }
  } else {
    fs.mkdirSync(path.dirname(repoPath), { recursive: true });
  }
  const args = ["clone", "--branch", branch, "--single-branch", "--", repoUrl, repoPath];
  try {
    await runGit(fs.existsSync(repoPath) ? repoPath : path.dirname(repoPath), args, { auth, env });
  } catch (err) {
    throw friendlyGitError(err, auth, { action: "clone", commit: null });
  }
  await verifyRepoBranch(repoPath, branch, { auth, env });
  log(`已 clone ${repoUrl} (${branch}) -> ${repoPath}`);
  return { cloned: true };
}

/* -------------------------------------------------------------- 提交与推送 */

const AUTH_ERROR_PATTERNS = [
  /could not read Username/i,
  /terminal prompts disabled/i,
  /Authentication failed/i,
  /invalid credentials/i,
  /not logged in/i,
  /未找到有效的登录凭证/,
  /permission denied/i,
  /\b40[13]\b/,
  /HTTP Basic: Access denied/i,
];

export function isAuthError(message) {
  return AUTH_ERROR_PATTERNS.some((re) => re.test(String(message || "")));
}

/** 把 git 错误翻译成可操作的中文提示（认证错误不重试） */
export function friendlyGitError(err, auth, { action = "push", commit = null } = {}) {
  const msg = String(err?.message || err || "");
  if (!isAuthError(msg)) return err;
  let hint;
  if (auth?.kind === "token") {
    hint = "IMG_GIT_TOKEN 认证失败：请检查令牌是否有效、未过期，并勾选 repo-code 读写权限。";
  } else if (auth?.kind === "cnb") {
    hint = `cnb 凭据助手（${auth.cnbPath || "?"}）取不到有效凭证，通常是没有登录或在服务器上未登录；可在终端执行 \`cnb login\`，或改用 IMG_GIT_TOKEN。`;
  } else {
    hint = "当前无 git 认证来源：未配置 IMG_GIT_TOKEN，PATH 中也没有 cnb（可用 IMG_CNB_BIN 指定绝对路径），无法向需要认证的远端推送。";
  }
  const suffix = commit ? `（图片已提交到本地 ${commit.slice(0, 7)}，修复认证后 push 即可）` : "";
  return new GitError(`CNB 认证失败：${hint}${suffix} 原始错误: ${msg}`, {
    args: err?.args,
    stderr: err?.stderr,
    stdout: err?.stdout,
    code: err?.code,
  });
}

/** 是否是被 .gitignore 忽略导致的 add 失败（兼容中英文 locale） */
export function isIgnoredAddError(message) {
  return /ignored by one of your \.gitignore|已被.*\.gitignore.*忽略|被.*\.gitignore.*忽略/i.test(String(message || ""));
}

/** 是否缩略图路径（`<imageDir>/_t/...`） */
export function isThumbPath(p, imageDir = "public/api/i") {
  const posix = String(p).replace(/\\/g, "/");
  return posix.startsWith(`${String(imageDir).replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")}/${THUMB_DIR_NAME}/`);
}

/** 从路径集合中剔除缩略图目录下的条目 */
export function stripThumbPaths(paths, imageDir) {
  return paths.filter((p) => !isThumbPath(p, imageDir));
}

/** 查询哪些路径被 .gitignore 忽略（--no-index 只看规则，不要求文件被跟踪）；返回 Set */
export async function checkIgnored(repoPath, paths, { auth, env = process.env } = {}) {
  const list = paths.map((p) => String(p).replace(/\\/g, "/"));
  if (!list.length) return new Set();
  const input = `${list.join("\0")}\0`;
  try {
    // check-ignore 不支持 --literal-pathspecs，走 stdin 输入，文件名为字面量
    const out = await runGit(repoPath, ["check-ignore", "--no-index", "-z", "--stdin"], {
      auth,
      env,
      input,
      literalPathspecs: false,
    });
    return new Set(out.split("\0").filter(Boolean));
  } catch (err) {
    if (err && err.code === 1) return new Set(); // 没有任何路径被忽略
    throw err;
  }
}

/** 失败时执行 git rebase --abort 恢复到干净状态（忽略 abort 自身错误），避免仓库卡在 rebase 中 */
export async function abortRebase(repoPath, { auth, env = process.env } = {}) {
  try {
    await runGit(repoPath, ["rebase", "--abort"], { auth, env, timeout: 30_000 });
    return true;
  } catch {
    return false;
  }
}

/**
 * 提交并推送。
 * 返回 { commit（最终推送成功的 HEAD 完整 sha 或 null）, pushed, committed: 实际提交路径[], skipped: 被剔除路径[] }。
 * - 被 .gitignore 忽略的仅允许是缩略图（_t/），此时剔除并记入 skipped；
 *   原图或索引被忽略会直接抛错，不会静默返回成功外链。
 * - push 失败会抛错（本地 commit 保留，错误信息带最终 HEAD），认证失败直接给中文提示不重试。
 */
export async function commitAndPush({
  repoPath,
  branch,
  imageDir = "public/api/i",
  paths,
  requiredPaths,
  message,
  auth,
  env = process.env,
  log = () => {},
  attempts = PUSH_ATTEMPTS,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
}) {
  const g = (args) => runGit(repoPath, args, { auth, env });
  const norm = (p) => String(p).replace(/\\/g, "/");
  const required = new Set((requiredPaths || []).map(norm));

  // 1) 先查 .gitignore：只允许缩略图被忽略
  const ignored = await checkIgnored(repoPath, paths, { auth, env });
  const skipped = [];
  const notAllowedIgnored = [];
  for (const p of paths) {
    if (!ignored.has(norm(p))) continue;
    if (isThumbPath(p, imageDir)) skipped.push(norm(p));
    else notAllowedIgnored.push(norm(p));
  }
  if (notAllowedIgnored.length) {
    throw new Error(`以下必要文件被 .gitignore 忽略，拒绝静默跳过: ${notAllowedIgnored.join(", ")}`);
  }
  if (skipped.length) log(`以下缩略图被 .gitignore 忽略，不会提交: ${skipped.join(", ")}`);

  const addPaths = paths.map(norm).filter((p) => !ignored.has(p));
  if (!addPaths.length) throw new Error("没有可提交的文件（全部被 .gitignore 忽略）");

  // 2) 暂存本批精确路径（只加本次写入的文件，不动目录里的其它未跟踪文件）
  try {
    await g(["add", "--", ...addPaths]);
  } catch (err) {
    if (!isIgnoredAddError(err.message)) throw err;
    // 兜底：二次检查，剔除缩略图重试；非缩略图被忽略直接报错
    const again = await checkIgnored(repoPath, addPaths, { auth, env });
    for (const p of addPaths) {
      if (again.has(p) && !isThumbPath(p, imageDir)) {
        throw new Error(`必要文件被 .gitignore 忽略，拒绝提交: ${p}`);
      }
    }
    const retry = addPaths.filter((p) => !again.has(p));
    for (const p of addPaths) if (again.has(p)) skipped.push(p);
    if (retry.length) await g(["add", "--", ...retry]);
  }

  // 3) 取本批路径的暂存列表；-z 避免中文文件名被转义成 "\345\260\201..."
  const scope = addPaths;
  const staged = (await g(["diff", "--cached", "--name-only", "-z", "--", ...scope]))
    .split("\0")
    .filter(Boolean);
  // 必要路径（原图/索引）必须全部进入暂存，否则报错
  const stagedSet = new Set(staged.map(norm));
  const missing = [...required].filter((p) => !stagedSet.has(p) && !skipped.includes(p));
  if (missing.length) {
    throw new Error(`以下文件未能进入提交（可能被 .gitignore 忽略）: ${missing.join(", ")}`);
  }
  if (!staged.length) return { commit: null, pushed: false, committed: [], skipped };

  const committed = staged.map(norm);
  // 4) 提交（身份用 -c 临时指定，不写 .git/config）
  await g([...COMMIT_IDENTITY, "commit", "--quiet", "-m", message, "--", ...staged]);
  const readHead = async () => (await g(["rev-parse", "HEAD"])).trim();
  let commit = await readHead();
  log(`commit ${commit.slice(0, 7)}`);

  // 5) 推送：显式 refspec，被拒则 rebase 后重试；始终以最终 HEAD 为准
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      await g(["push", "origin", `HEAD:${branch}`]);
      commit = await readHead();
      log(`push 完成 ${commit.slice(0, 7)}`);
      return { commit, pushed: true, committed, skipped };
    } catch (err) {
      lastError = err;
      if (isAuthError(err.message)) {
        throw friendlyGitError(err, auth, { action: "push", commit });
      }
      if (attempt === attempts) break;
      // 远端被别人先推了：先 rebase 再重试；rebase 冲突则 abort 回滚到干净状态
      try {
        await g([...COMMIT_IDENTITY, "pull", "--rebase", "--autostash", "--quiet", "origin", branch]);
      } catch (rebaseErr) {
        await abortRebase(repoPath, { auth, env });
        commit = await readHead().catch(() => commit);
        if (isAuthError(rebaseErr.message)) {
          throw friendlyGitError(rebaseErr, auth, { action: "pull", commit });
        }
        lastError = rebaseErr;
        break;
      }
      commit = await readHead().catch(() => commit);
      await sleep(500 * attempt);
    }
  }
  commit = await readHead().catch(() => commit);
  const wrapped = new Error(
    `已提交到本地 ${commit.slice(0, 7)}，但推送到 ${branch} 失败（已重试 ${attempts} 次）: ${lastError?.message || lastError}`,
  );
  wrapped.commit = commit;
  wrapped.cause = lastError;
  throw wrapped;
}

/* -------------------------------------------------------------- 启动同步 */

/**
 * 启动时把本地仓库同步到远端最新：rebase --autostash 不破坏未提交内容。
 * 失败（无 upstream、远端不可达、rebase 冲突）会 abort rebase 确保不残留状态，只记日志不阻塞启动。
 */
export async function syncRepo({ repoPath, branch, auth, env = process.env, log = () => {}, timeout = 30_000 }) {
  try {
    await runGit(repoPath, [...COMMIT_IDENTITY, "pull", "--rebase", "--autostash", "--quiet", "origin", branch], {
      auth,
      env,
      timeout,
    });
    return true;
  } catch (err) {
    const aborted = await abortRebase(repoPath, { auth, env });
    const suffix = aborted ? "（已执行 rebase --abort 恢复）" : "";
    if (isAuthError(err.message)) {
      const friendly = friendlyGitError(err, auth, { action: "pull", commit: null });
      log(`同步远端失败（继续启动）: ${friendly.message}${suffix}`);
    } else {
      log(`同步远端跳过（继续启动）: ${err.message}${suffix}`);
    }
    return false;
  }
}

/* ------------------------------------------------------------------ 串行化 */

let tail = Promise.resolve();

/**
 * 同一时间只允许一个上传批次操作仓库：两次 add/commit/push 交错会把索引搞乱。
 * 一次任务失败不会卡死后续队列。
 */
export function withRepoLock(fn) {
  const run = tail.then(fn, fn);
  tail = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}
