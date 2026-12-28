# img-bed-service

独立可运行的图床上传后端服务：向它的 HTTP 接口 POST 图片（multipart，兼容 EasyImage / PicList 习惯），
服务按日期规则把图片写进本地 CNB 图床仓库（`img-bed`），顺手生成相册缩略图与画廊索引，
`git commit` + `git push` 到 CNB，最后返回图片外链。

- 运行时：Node >= 20，ESM，**零必装依赖**（只用 Node 内置模块）。`sharp` 仅作为可选动态加载，用于生成缩略图。
- 不依赖外部 HTTP 框架，纯 Node 实现；上传接口就是站点根路径 `POST /`（也接受 `/upload`、`/api/upload`）。

## 目录结构

```
img-bed-service/
├── src/
│   ├── server.js   # node:http 服务：路由、令牌校验、multipart 解析、CORS、/healthz、本地图片只读直出
│   ├── upload.js   # 上传编排：校验 → 落盘 → 缩略图 → 索引 → commit + push
│   ├── store.js    # 图片类型嗅探、文件名清洗、缩略图、images.json 增量维护
│   ├── git.js      # git 封装：认证策略、ensureRepo、commit/push、重试、串行锁
│   └── config.js   # 环境变量解析与启动校验
├── test/           # node:test 测试（自建临时 bare 仓库，不联网，不碰真实图床仓库）
├── .env.example    # 环境变量示例（带中文注释）
├── img-bed.service # systemd 单元模板（路径用占位符）
└── package.json    # start / dev / test 脚本
```

## 落盘规则

与 PicList 插件 `piclist-cnb-img-bed-plugin` 保持一致：

| 内容 | 仓库内路径 | 外链 |
|---|---|---|
| 原图 | `public/api/i/YYYY/MM/DD/<name>.<ext>` | `<IMG_BASE_URL>/api/i/YYYY/MM/DD/<name>.<ext>` |
| 缩略图 | `public/api/i/_t/YYYY/MM/DD/<name>.webp` | `<IMG_BASE_URL>/api/i/_t/YYYY/MM/DD/<name>.webp` |
| 画廊索引 | `public/api/i/images.json` | — |

- **图片类型只认 magic bytes**：`png` / `jpeg` / `webp` / `gif` / `avif`，以及实况照片（Live Photo）的静帧 `heic` 和伴生视频 `mov`（QuickTime，`ftyp` brand `qt  `）；其余（含 `svg`、伪装扩展名的文本、空文件）一律拒绝。不信任扩展名与 Content-Type。
- **实况照片**：一次 multipart 里同时提交静帧（jpg/png/webp/gif/avif/heic）与 `.mov` 伴生视频。配对规则：① 原始文件名去掉扩展名、忽略大小写相同即配对（如 `IMG_0001.JPG` + `IMG_0001.MOV`）；② 表单带 `live=1` 时，未按名字配对的 MOV 按提交顺序配给同批未配对的静帧。配对成功后 MOV 跟随静帧的最终 basename 落盘（`<name>.jpg` + `<name>.mov`），响应与 `images.json` 中该静帧条目带 `live: { video: "<MOV 外链>" }`。单独提交的 MOV 与没配上 MOV 的 HEIC 返回失败项（不落盘、不阻断同批其它文件）；HEIC 不再作为普通单图放开。
- **文件名**：默认 `IMG_KEEP_NAME=0`（与 EasyImage / PicList 插件一致）用 `<6位随机>-1.<ext>`；设 `IMG_KEEP_NAME=1` 保留清洗后的原名 —— 去掉路径分隔符、控制字符、Windows 非法字符、URL 保留字符（`# % ? & = [ ]` 等）与首尾点横线，空白转 `-`，上限 80 字符，中文保留；重名或缩略图/原图 basename 冲突时追加 `-<6位随机小写字母数字>`。
- **缩略图**：`IMG_THUMB=1` 且 `sharp` 可用时生成（宽 400、质量 72、不放大、按 EXIF 旋转）。同名不同扩展名（如 `a.png` 与 `a.jpg`）的缩略图都叫 `a.webp`，命名阶段会把缩略图路径也纳入占用检查，冲突时自动追加随机后缀，保证原图与缩略图 basename 一一对应。`sharp` 不可用时不报错，响应里带 `warnings`，上传照常成功。`sharp` 默认沿 Node 模块解析向上找到博客仓库的 `node_modules/sharp`，也可以用 `IMG_SHARP_PATH` 显式指定。MOV 自身不生成缩略图（它配在静帧上，缩略图来自静帧）；HEIC 静帧 sharp 通常解不了，会改用 `ffmpeg`（`IMG_FFMPEG_BIN`，默认 `ffmpeg`）抽配对 MOV 的首帧再压 webp，失败只记 warning。
- **画廊索引**：`IMG_INDEX=1` 时增量更新 `images.json` —— 保留既有条目顺序、删掉磁盘上已不存在的条目、新图按日期倒序插入（同一天的新图插在同日期既有条目之后）；忽略 `_t`、`recycle`、`cache`、`gallery-meow` 目录以及 `images.json` / `index.html` / `favicon.ico`。`.mov` 不单独成条目，扫描时按「同目录同 basename」配回静帧条目的 `live.video`；孤立 MOV 不入索引。`images.json` 里的 `url` 与上传响应使用同一规则：去掉开头 `public/`（自定义 `IMG_IMAGE_DIR` 如 `images/gallery` 则为 `/images/gallery/...`），每个路径段 `encodeURIComponent`。

## HTTP 接口

默认监听 `127.0.0.1:8787`（`IMG_HOST` / `IMG_PORT` 可改）。所有响应都是 JSON（本地图片直出与 `OPTIONS` 除外），并带 CORS 头 `Access-Control-Allow-Origin: *`。

### 上传：`POST /`

别名：`POST /upload`、`POST /api/upload`。

- 请求体：`multipart/form-data`
- 文件字段：`image`（可重复；也接受 `image[]`、`file`、`files`），一次可传多张，默认最多 20 张（`IMG_MAX_FILES`），超出返回 400
- 实况照片：静帧放 `image`，伴生 `.mov` 放 `image` 或 `video` / `liveVideo` / `live_video` 字段均可；原始文件名相同（忽略扩展名与大小写）即自动配对，或带表单字段 `live=1` 按顺序配对。两者合计计入 `IMG_MAX_FILES`
- 令牌来源（三选一）：
  - 表单字段 `token`
  - 请求头 `X-Img-Token: <token>`
  - 请求头 `Authorization: Bearer <token>`
- 请求头带令牌时先鉴权（不读请求体、不解析 multipart），错误直接 403；表单 `token` 在 multipart 解析后验证。

**单张成功响应**（EasyImage 兼容）：

```json
{
  "result": "success",
  "code": 200,
  "url": "https://blog.meowrain.cn/api/i/2026/12/27/example.png",
  "srcName": "example.png",
  "thumbnail": "https://blog.meowrain.cn/api/i/_t/2026/12/27/example.webp",
  "size": 12345,
  "commit": "a1b2c3d",
  "pushed": true
}
```

- `thumbnail`：未开启缩略图或 `sharp` 不可用时为空字符串。
- `live`：仅实况照片会带，形如 `{ "video": "https://.../api/i/2026/12/27/example.mov" }`；普通单图响应无此字段（与旧版一致）。
- `commit`：本次提交的短 sha（无改动时为 `null`）；`pushed`：是否真正推送成功。
- `warnings`：可选数组，例如 `sharp` 不可用、单张缩略图失败等。

**多张响应**：顶层给第一张成功的 `url` / `srcName`，并带 `files` 数组（每项 `result: "success" | "failed"`）；整批只产生一个 commit。部分失败时成功的文件照常提交，全失败时返回 400/413 且不产生提交。

```json
{
  "result": "success",
  "code": 200,
  "url": "https://blog.meowrain.cn/api/i/2026/12/27/a.png",
  "srcName": "a.png",
  "files": [
    { "result": "success", "url": "https://blog.meowrain.cn/api/i/2026/12/27/a.png", "srcName": "a.png", "thumbnail": "", "size": 123 },
    { "result": "failed", "code": 400, "message": "不支持的图片类型（只接受 png / jpeg / webp / gif / avif）" }
  ],
  "commit": "a1b2c3d",
  "pushed": true
}
```

**错误响应**：`{ "result": "failed", "code": <HTTP 状态码>, "message": "<中文说明>" }`

| 状态码 | 场景 |
|---|---|
| 400 | 缺少 `image` 字段、不是 multipart、畸形请求目标、字段/文件数量超限、空文件、类型不支持 |
| 403 | 令牌错误（`{"result":"failed","code":403,"message":"令牌错误"}`） |
| 413 | 单张超过 `IMG_MAX_BYTES`，或总请求体超过 `IMG_MAX_BYTES * 8 + 1MB` |
| 404 | 未知路径 |
| 500 | 服务端失败（落盘/git 等异常，信息中不会包含令牌） |

### 其它接口

- `GET /healthz`：探活，返回 `{ ok, repo, branch, baseUrl }`，不含任何令牌。
- `GET` / `HEAD /api/i/<...>`：从本地仓库图片目录只读直出，方便本地自测。会拒绝 `..`、`.`、空段、NUL、反斜杠穿越；图片根目录、中间路径与目标文件逐级校验不允许符号链接，并确认真实路径落在 `realpath(repoPath)` 内。`images.json` 返回 `application/json; charset=utf-8` 且 `Cache-Control: no-cache`，其它图片保留 `public, max-age=604800, immutable`。视频（`.mov`/`.mp4`/`.webm`）按 `Accept-Ranges: bytes` 支持单段 `Range`（206 / 416），`.heic` 返回 `image/heic`、`.mov` 返回 `video/quicktime`。
- `OPTIONS <任意路径>`：CORS 预检，返回 204，允许头 `content-type, authorization, x-img-token`。

### curl 示例

```bash
# 单张（表单字段 token）
curl -X POST http://127.0.0.1:8787/ \
  -F token="$IMG_UPLOAD_TOKEN" \
  -F image=@./pic.png

# 单张（Bearer 头）
curl -X POST http://127.0.0.1:8787/ \
  -H "Authorization: Bearer $IMG_UPLOAD_TOKEN" \
  -F image=@./pic.png

# 多张（同一个 image 字段重复）
curl -X POST http://127.0.0.1:8787/ \
  -H "X-Img-Token: $IMG_UPLOAD_TOKEN" \
  -F image=@./a.png -F image=@./b.jpg

# 实况照片：同名静帧 + MOV（不需要额外字段）
curl -X POST http://127.0.0.1:8787/ \
  -H "X-Img-Token: $IMG_UPLOAD_TOKEN" \
  -F image=@./IMG_0001.JPG -F video=@./IMG_0001.MOV

# 实况照片：文件名不同时带 live=1 按顺序配对
curl -X POST http://127.0.0.1:8787/ \
  -H "X-Img-Token: $IMG_UPLOAD_TOKEN" \
  -F live=1 -F image=@./still.jpg -F image=@./clip.mov

# 错误示例：缺图 400 / 令牌错 403 / 非图片 400 / 超大 413
curl -i -X POST http://127.0.0.1:8787/ -F token="$IMG_UPLOAD_TOKEN"
curl -i -X POST http://127.0.0.1:8787/ -F token=wrong -F image=@./pic.png
curl -i -X POST http://127.0.0.1:8787/ -F token="$IMG_UPLOAD_TOKEN" -F image=@./README.md
dd if=/dev/urandom of=big.png bs=1M count=6 && \
  curl -i -X POST http://127.0.0.1:8787/ -F token="$IMG_UPLOAD_TOKEN" -F image=@./big.png

# 探活
curl http://127.0.0.1:8787/healthz
```

## 配置（环境变量）

启动时校验：缺少 `IMG_UPLOAD_TOKEN` 会直接报错退出。完整注释版见 `.env.example`。

| 变量 | 默认值 | 说明 |
|---|---|---|
| `IMG_UPLOAD_TOKEN` | 必填 | 上传令牌，多个用逗号分隔；timing-safe 比较 |
| `IMG_REPO_PATH` | 自动解析 | 先找 `<博客目录>/../img-bed`，不存在再找 `../../img-bed`（兼容 worktree 布局）；缺 `.git` 时启动自动 clone，已有仓库直接使用且不改 remote；启动时校验当前分支等于 `IMG_BRANCH`（detached HEAD 或分支不符拒绝启动） |
| `IMG_REPO_URL` | `https://cnb.cool/meowyyds/img-bed` | 首次 clone 与说明用仓库地址 |
| `IMG_BRANCH` | `main` | 推送分支 |
| `IMG_BASE_URL` | `https://blog.meowrain.cn` | 外链前缀 |
| `IMG_IMAGE_DIR` | `public/api/i` | 仓库内图片目录（相对仓库、不可含 `..`） |
| `IMG_HOST` | `127.0.0.1` | 监听地址 |
| `IMG_PORT` | `8787` | 监听端口 |
| `IMG_MAX_BYTES` | `20971520` | 单文件大小上限（字节，20MB；实况照片的 JPEG/HEIC 与 MOV 各按此上限） |
| `IMG_MAX_FILES` | `20` | 单次请求最多文件数，超出返回 400 |
| `IMG_KEEP_NAME` | `0` | 0 用 `<6位随机>-1.<ext>`（与 EasyImage 默认一致），1 保留清洗后的原文件名 |
| `IMG_THUMB` | `1` | 1 生成 `_t/` 缩略图 |
| `IMG_INDEX` | `1` | 1 更新 `images.json` |
| `IMG_GIT_TOKEN` | 空 | 可选，CNB 访问令牌；走 `GIT_ASKPASS` |
| `IMG_CNB_BIN` | 空 | 可选，cnb 可执行文件绝对路径；优先级高于 PATH 查找，适合 systemd |
| `IMG_SHARP_PATH` | 空 | 可选，显式指定 sharp 模块入口或包目录 |
| `IMG_FFMPEG_BIN` | `ffmpeg` | 可选，ffmpeg 可执行文件（HEIC 静帧用 MOV 首帧做缩略图）；不存在时只记 warning |

### git 认证策略

1. **设了 `IMG_GIT_TOKEN`**（优先）：通过 `GIT_ASKPASS` 脚本提供用户名 `cnb` + 令牌。令牌只存在于 git 子进程的环境变量里，**不进命令行、不进 `.git/config`、不改 remote URL、不进日志/报错**；同时清空已有 `credential.helper` 防止系统凭据管理器抢先。
2. **没设 `IMG_GIT_TOKEN`**：查找 cnb 可执行文件 —— 先看 `IMG_CNB_BIN`（须存在且可执行），再查 `PATH`；找到后用其**绝对路径**构造 `-c credential.helper='!<单引号转义后的 cnb 路径> git-credential'`（路径含空格、引号、`$`、`;` 都安全，不写死 `cnb`），复用本机 `cnb login` 的登录态。
3. 两者都没有：服务仍可启动，启动日志会提示"当前无 git 认证来源，仅适合 file:// 远端"；推送到需要认证的远端会返回明确的中文提示。

启动日志会打印当前使用的认证方式；使用 cnb 凭据助手时会打印检测到的 cnb 绝对路径。所有 git 子进程都设置 `GIT_TERMINAL_PROMPT=0` 与 `GIT_AUTHOR_*` / `GIT_COMMITTER_*` 身份环境变量，不会卡在交互式输入上，rebase 重放提交也使用统一身份。

### 提交与推送

- 同一时间只允许一个上传批次操作仓库（进程内串行锁），某批失败不会卡死后续队列。
- 落盘前预检目标路径：仓库内图片目录、当日目录、`_t` 目录、`images.json` 任一级是符号链接或非目录直接报错（500），不会沿链接写到仓库外。
- 落盘只用 O_EXCL 新建文件（不覆盖、不跟随符号链接），`images.json` 以临时文件 + rename 原子替换（目标若是符号链接直接拒绝）；`pickName` 用 `lstat` 判占用（悬空符号链接也算占用）。
- 提交时只 `git add` 本批精确写入的路径（原图 + 缩略图 + `images.json`），不会把日期目录里的其它未跟踪文件带进提交。
- `.gitignore` 处理：提交前用 `git check-ignore --no-index --stdin -z` 检查，只有 `_t/` 下的缩略图允许被忽略 —— 被忽略的缩略图不提交，对应响应 `thumbnail` 置空并带 `warnings`；原图或 `images.json` 被忽略则直接报错（500），不返回成功外链。
- 用 `git diff --cached --name-only -z` 取暂存列表（中文文件名安全），`git commit -m "img: <names>" -- <staged>`，提交身份用 `-c user.name=img-bed-service -c user.email=img-bed-service@localhost`。
- 推送用显式 refspec `HEAD:<branch>`；被拒时先 `pull --rebase --autostash origin <branch>` 再重试，最多 3 次；rebase 冲突会立即 `git rebase --abort` 恢复干净状态并报错（本地提交保留、不残留 rebase 状态）。认证错误不重试，直接返回可操作的中文提示。
- 重试成功后重新 `rev-parse HEAD`，响应里的 `commit` 与错误信息中的本地 commit 始终是最终值。
- 提交前不会无脑 `pull`；启动时做一次 `pull --rebase --autostash` 同步远端，失败（无 upstream、远端不可达、rebase 冲突）会 `rebase --abort` 清理并只记日志跳过，不阻塞启动。

## 启动方式

```bash
cd img-bed-service

# 准备环境变量（至少填 IMG_UPLOAD_TOKEN）
cp .env.example .env && chmod 600 .env

# 后台启动（nohup；pid 与日志在 .run/，已被 git 忽略）
./start.sh            # 默认 start：./start.sh start

# 或直接前台运行（Node 20.6+ 支持 --env-file）
node --env-file=.env src/server.js
pnpm start    # = node src/server.js
pnpm dev      # = node --watch src/server.js
pnpm test     # = node --test test/*.test.js
```

`start.sh` 是一个零依赖的 bash 启动脚本，只负责 `.env` + `node --env-file` 的进程管理：

| 命令 | 作用 |
|---|---|
| `./start.sh` / `./start.sh start` | 后台启动（nohup），日志写到 `.run/img-bed.log`，启动后探测 `/healthz` |
| `./start.sh run` | 前台运行，Ctrl+C 退出（调试用；systemd 也可直接 ExecStart 这个） |
| `./start.sh stop` | 停掉后台进程（先 SIGTERM，10 秒后退 SIGKILL） |
| `./start.sh restart` | 重启 |
| `./start.sh status` | 看进程与 `/healthz` 状态（未运行时退出码 1） |

- 配置读取同目录 `.env`（`IMG_ENV_FILE` 可换文件），shell 里已有的同名环境变量优先于 `.env`。
- `IMG_RUN_DIR` / `IMG_PID_FILE` / `IMG_LOG_FILE` 可覆盖 `.run/` 的位置；`IMG_PORT` 会用于启动后的探活。
- 找不到 `node` 时会回退到 `~/.nvm/versions/node` 下最新版本。

不需要 `pnpm install`：服务本身没有必装依赖。想启用缩略图时，只要 `sharp` 能从模块解析路径找到即可（例如在博客仓库根目录已安装 `sharp`，或全局安装，或设置 `IMG_SHARP_PATH`）。

### systemd

模板见同目录 `img-bed.service`：替换 `<SERVICE_DIR>`、`<NODE_BIN>`、`<RUN_USER>`、`<RUN_GROUP>`、`<RUN_USER_HOME>` 等占位符后放到 `/etc/systemd/system/img-bed.service`，再：

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now img-bed
journalctl -u img-bed -f
```

## 接入 PicList / EasyImage 客户端

- **API 地址**：`http://<host>:<port>/`（兼容旧的 EasyImage 路径；也可以填 `/upload` 或 `/api/upload`）
- **API 令牌**：填 `IMG_UPLOAD_TOKEN` 里配置的某个令牌（客户端会以表单 `token` 字段或请求头发送）
- **PicList / PicGo**：类型选 EasyImage（或支持 EasyImage 协议的插件），按上面的地址和令牌填写；返回字段 `url` 即外链，PicList 多图上传时会把同一字段重复提交到 `image`。
- 自签/内网部署时，客户端需能访问到服务地址；公网使用务必走 HTTPS 反代（见下）。

## 反向代理提醒

- **不要**把没有 HTTPS 的端口直接暴露到公网：令牌在表单与请求头中明文传输。
- 反向代理（Nginx / Caddy）需要转发 `Content-Type`（含 multipart boundary）并建议限制请求体大小（如 `client_max_body_size` 不低于 `IMG_MAX_BYTES * 8 + 1MB`，或按需调小并同步调低 `IMG_MAX_BYTES`）。
- 本服务需要**本地磁盘上的常驻进程**（持有 git 仓库、串行锁、临时文件），不能放到 serverless / 云函数里。
- 若放在反代之后，建议只允许上传路径与 `/healthz` 对外，`/api/i/*` 线上仍由博客反代到 CNB，不必对外开放。
- `pushed: false` 或 push 失败时本地提交仍在，修复认证/网络后可以手动 push 或在下次请求前先同步。

## 安全说明

- 上传令牌支持多个（逗号分隔），比较使用 `crypto.timingSafeEqual`，长度补齐避免按长度短路。
- 图片类型只认 magic bytes，拒绝 `svg`（可携带脚本），拒绝空文件；`heic` 只在作为实况照片静帧并配有 `.mov` 时接受，`mov` 只在配有静帧时接受；落盘文件名清洗掉路径分隔符、控制字符与 URL 保留字符，防止目录穿越与链接错位；外链与 `images.json` 对每个路径段 `encodeURIComponent`。
- 写盘前逐级 `lstat` 拒绝符号链接目录/文件，文件用 `flag: 'wx'` 原子新建，缩略图与索引走临时文件 + rename；上传无法通过符号链接写到仓库外。
- `IMG_IMAGE_DIR` 必须是仓库内相对路径，拒绝绝对路径与 `..`。
- 本地只读接口 `/api/i/*` 在解码后拒绝 `.` / `..` / 空段 / 反斜杠 / NUL，并用 `resolve` 前缀与 `realpath` 双重校验，防止路径穿越与符号链接逃逸。
- `IMG_GIT_TOKEN` 与 `IMG_UPLOAD_TOKEN` 不会出现在日志、错误信息、命令行参数、`.git/config` 或 remote URL 里；错误信息里出现的令牌会被替换成 `***`。
- `/healthz` 与根目录不存在任何管理接口；服务只暴露上传、本地只读图片、探活三类路由。

## 已知边界

- 单进程串行锁只保护同一进程；如果同时跑多个服务实例操作同一个本地仓库，可能互相干扰，建议每个仓库只跑一个实例。
- push 失败时本地会保留提交（返回 500 并给出可操作提示），不会自动回滚已落盘的图片与索引；下次成功上传会一并推送（如果 rebase 无冲突）。
- `images.json` 的增量更新保留旧条目顺序，因此新图在同一天内会追加在同日期旧图之后，而不是严格按文件名排序。
- `sharp` 不可用时缩略图不生成；之后安装 `sharp` 再上传新图不会自动补齐旧图缩略图（可在图床仓库运行它自己的缩略图脚本）。
- rebase 冲突时服务会自动 `rebase --abort` 并返回失败，但已落盘的原图/缩略图/索引与本地提交会保留在工作区与本地分支上（不会自动回滚）；需要人工处理冲突后重试。
- `IMG_IMAGE_DIR` 若与已提交的 `images.json` 旧记录前缀不同，旧记录会被删除重建（属预期迁移行为）。
- `IMG_IMAGE_DIR` 变更后，旧的 `images.json` 路径与 `/api/i/*` 直出根路径需自行迁移。
- 服务不处理图片内容安全审核、水印、去重。
