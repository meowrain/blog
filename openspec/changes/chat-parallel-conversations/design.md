## Context

先读这几处（行号按 `5e02d28` 核对）：

- `src/components/chat/ChatPanel.svelte`
  - `195-228` 行：**所有**会话状态都是组件顶层单例 —— `msgs` / `input` / `streaming` / `error` / `restoring` / `abortCtl` / `currentId` / `queue` / `notices` / `expandedTools` / `stickToBottom`
  - `456-480` 行 `selectConversation()`：`if (streaming || restoring || id === currentId) return;` —— 生成中直接切不走；即使能进去，上一段还有 `if (abortCtl) void stop();`，切会话=掐断
  - `591-744` 行 `post()`：`streaming = true`（全局）；`msgs = [...msgs, ...]`；写流靠 `appendText()`，而 `appendText()`（`252-258` 行）就是「往 `msgs` 的最后一条 assistant 里写」——**流的归属是用「谁是最后一条」来猜的**，这正是并发下会串消息的地方
  - `746-751` 行 `flushQueue()`：`if (streaming || restoring ...) return;`，队列也是全局单例
  - `785-806` 行 `stop()`：读全局 `abortCtl`，且**带了** `makers-conversation-id` 头（与平台约定相反，见下）
  - `1056`、`1401` 行：两处 `busy={streaming || restoring}` 传给 `ChatHistory`
- `src/components/chat/ChatHistory.svelte`
  - `107-109` 行 `pick()`、`86-88` 行 `beginRename()`、`113-115` 行 `askConfirm()`：全都被同一个 `busy` 拦住；`157-159` 行的「新对话」也是
  - `266-270` 行：`busy` 时底部固定显示「正在回答，先点「停止」再切换会话。」
- `src/components/music/player.svelte.ts` 是仓库里已有的 runes 模块（`.svelte.ts` + `/// <reference types="svelte" />` + 顶层 `$state`），新 store 照这个写，不要自己发明模式
- `src/utils/chat-core.ts` 是本仓库「纯逻辑 + 单测」的既定位置（`tests/chat-core.test.ts` 已有 60+ 断言），状态机放这里

平台面（已核对，改动不需要动服务端）：

- `reference/edgeone-makers/docs/agents.md:42`：请求按 `conversation_id` 粘性路由到同一实例；实例按会话保活（最长 6 小时）。**不同 conversation_id 各自路由、互不排队**，所以「同时只能一条」纯粹是前端造成的
- `reference/edgeone-makers/docs/billing-plan-comparison.md:65`：免费版 Agents 会话最大并发 40 —— 并发几条完全在额度内，但前端要设一个上限（建议 3），避免访客一口气开十个流
- `.cnb` / `.agents/skills/edgeone-makers-tools/.../platform/conversation-id.md:104-110`：**`/stop` 不能带 `makers-conversation-id`**，目标 id 只能走 body（sticky 会把 `/stop` 钉回卡住的那个实例，`abortActiveRun` 够不到 runner）。现有 `ChatPanel.svelte:796-804` 违反了这条 —— 这次顺手修掉
- `agents/stop/index.ts` 已经是从 `body.conversation_id` 读的，服务端不用改
- `agents/_shared.ts:227-282` `createSSEResponse`：每条流自带 5s 心跳，互不影响；`request.signal` 是每条请求各自的

## Goals / Non-Goals

**Goals:**

- 生成中依然可以：开新对话、切到别的会话去问、回头看历史、重命名 / 清空 / 删除**别的**会话
- 每条会话自己排队、自己停止；切回来能看到它跑到哪了
- 后台会话答完时，当前界面能看到「《标题》已答完」并能一键切回
- 关页面时不给服务端留白跑的流
- 所有「谁能切、谁能停、谁能排队」的判定都可单测，不依赖浏览器

**Non-Goals:**

- 同一会话内并行（仍然串行排队，见 proposal）
- 跨标签页同步运行态（`storage` 事件只同步索引与指针；另一个标签页拿不到这条流的 reader）
- 服务端改造（`agents/` 一行不动；可选的 409 防御放最后一组，做不做都不影响验收）
- 把 `attachments` 也做成按会话（输入区只有一份，切会话时清空是现有行为，保留）

## Decisions

### 1. 状态以会话 id 为键，放进 runes 模块

新增 `src/components/chat/chat-session.svelte.ts`：

```ts
export type SessionStatus = "idle" | "streaming" | "restoring" | "error";

export interface SessionRuntime {
  msgs: Msg[];
  mirror: { role: "user" | "assistant"; content: string; images?: string[] }[];
  status: SessionStatus;
  abortCtl: AbortController | null;
  queue: QueuedMsg[];
  notices: Notice[];
  error: string;
  expandedTools: Record<string, boolean>;
  stickToBottom: boolean;
  /** 后台答完、用户还没看过的会话：列表里点一个圆点，切过去就清 */
  unread: boolean;
  /** 最后一次活动时间（用于「后台完成」排序与超时回收） */
  lastActivityAt: number;
}

export function createSessionStore(): { ... }
```

`ChatPanel.svelte` 里原来那一批 `$state` 全部换成 `store.current` 派生：

```ts
let current = $derived(store.get(currentId));
let msgs = $derived(current.msgs);   // 只读渲染用
let streaming = $derived(current.status === "streaming");
```

写入侧一律走 store 的方法（`store.patch(id, fn)`），因为 `$derived` 不能赋值。**不要**为了少改几行把 `msgs` 保留成组件级 `$state` 再对齐 —— 那等于两套真相，一定会漏。

- 为什么不用 Svelte 的 `Map`+`$state`：`$state(new Map())` 的 fine-grained 更新在深层对象上要配合 `$state.snapshot` 才稳，本项目已有 `player.svelte.ts` 用普通对象 + 整体替换的写法，沿用即可。
- 为什么放 `.svelte.ts`：`msgs` 里是 `Part[]` 等纯数据，`abortCtl` 是普通对象，都能放进 runes；纯判定函数（见决策 3）放 `chat-core.ts`，测试不依赖 svelte 编译产物。

### 2. 流的事件按会话路由，不再「写最后一条」

`post()` 签名改为 `post(sessionId: string, question: string, images: string[])`，并且：

- 进入时 `const runtime = store.get(sessionId)`，把这一轮的 assistant 消息**对象引用**留在局部变量 `turn`；
- 收到 `ai_response` / `tool_call` / `tool_result` / `notice` 时全部写进 `turn` 和 `runtime`，**不读** `msgs[msgs.length-1]`；
- `mirror` 也写 `runtime.mirror`；
- `finally` 里 `runtime.status = runtime.queue.length ? ... : "idle"`，并 `flushQueue(sessionId)`。

原来的 `lastAssistant()` / `appendText(piece)` 两个全局函数删掉，改成 `appendTextTo(turn, piece)`。

- 一个必须守住的不变式：**同一会话同一时刻只有一个流**（`status === "streaming"` 时 `submit()` 一律进队列）。这样 `mirror` 的「末尾只有一个 user」约定不会被破坏，服务端 `agents/assistant/index.ts:137-160` 的历史裁切逻辑不用动。
- 不同会话的流之间没有任何共享可写状态：`expandedTools`、`notices`、`stickToBottom` 都按会话存。剥开来看，剩下真正共享的只有 `attachments`（输入框）和 `conversations`（索引），这两个本来就该全局。

### 3. 「谁能操作」做成纯函数

`chat-core.ts` 新增：

```ts
export interface SessionFlags {
  status: "idle" | "streaming" | "restoring" | "error";
  isCurrent: boolean;
}

/** 列表项：能不能切换 */
export function canSelect(flags: SessionFlags): boolean;      // restoring 才拦，streaming 不拦
/** 列表项：能不能重命名 / 清空 / 删除（只拦「这条自己在跑」） */
export function canMutate(flags: SessionFlags): boolean;      // status !== "streaming" && status !== "restoring"
/** 能不能再开一条新的并发生成 */
export function canStartNew(runningCount: number, limit = 3): boolean;
/** 这一轮结束后的下一状态（含失败与中止） */
export function nextStatus(opts: { aborted: boolean; failed: boolean; queued: number }): "idle" | "error" | "streaming";
```

`ChatHistory` 的 `busy` prop 删除，换成 `statusOf: (id) => SessionFlags["status"]` 与 `currentId`，组件内部用 `canSelect` / `canMutate` 判定。这样每个按钮的 disabled 条件是**可测的组合**，而不是一个大布尔。

### 4. `/stop` 不再带 `makers-conversation-id`

```ts
await fetch("/stop", {
  method: "POST",
  headers: { "Content-Type": "application/json" },   // ← 去头
  body: JSON.stringify({ conversation_id: sessionId }),
});
```

这是平台明确的铁律（见上文引用），也是并发下更要紧的一点：多条流同时存在时，如果 `/stop` 被 sticky 到「当前在看的那条」而不是「要停的那条」，停错会话的代价比现在大得多。

### 5. 后台完成的提示

- 会话从 `streaming` 落到 `idle` 且 `isCurrent === false` 时，`store` 给那条会话置 `unread = true`，并往**当前**会话的 `notices` 里推一条：`info`，「《标题》已答完，点这里查看」，带 `sessionId`，点击即 `selectConversation(id)`。
- 列表项左侧的状态位：`streaming` 转圈、`unread` 一个小圆点（视觉上区分开），`unread` 在切过去时清掉。
- **不做**浏览器 Notification / 声音：站内一个聊天页，弹系统通知太吵。

### 6. 崩溃与回收

- `removeCurrent(id)`：删除前先 `store.drop(id)`（其中若有 `abortCtl` 先 abort 再 `sendBeacon('/stop')`，避免「删了会话，服务端还在跑」）。
- `beforeunload`：对所有 `status === "streaming"` 的会话 `navigator.sendBeacon("/stop", new Blob([JSON.stringify({conversation_id: id})], {type:"application/json"}))`。`sendBeacon` 默认 `Content-Type` 是 `text/plain`，但 `agents/stop/index.ts` 读的是 `request.body`（平台已解析），body 字段名对得上就够；如果实测平台不认 `text/plain`，退回 `fetch(..., {keepalive:true})`（亦不能带自定义头，同样只靠 body）。
- `sessions` 里只保留「最近 N 条会话 + 所有正在跑的」，`N = MAX_CONVERSATIONS`（30）已经够，超出的在切走且 `idle` 后回收（内存里丢 `msgs`，重新切回来照旧从 `/history` 恢复）。
- 页面隐藏（`document.visibilitychange → hidden`）**不**停流：用户切去别的标签页再回来是常见操作，停了反而错。

### 7. 切换会话时的 UI 状态

- `stickToBottom`、`expandedTools` 按会话存（这个必须做，否则切回来会跳到底部或折叠全乱）。
- `attachments`（待发图片）不按会话存：输入框只有一份，切会话时维持现有 `clearAttachments()` 行为，并在切换时如果有未发送的图给一条提示「已清空未发送的图片」。**理由**：把附件做成按会话会让「切回来图片还在」和「图片属于谁」变得含糊，收益低。
- 当前会话的 `streaming` 只影响输入区的「排队 / 停止」按钮和输入框 placeholder，不影响侧栏。

## Risks / Trade-offs

| 风险 | 处理 |
|---|---|
| 三条流同时跑，模型网关撞限流（429 / 5xx） | 前端上限 3 条并发生成；单条失败只让**那条**会话进入 `error`，其它照跑（现在的实现是一条失败清空全局 `queue`，这个行为要改成按会话） |
| 后台会话答完但用户永远不看，白花钱 | 上限 3 + `sendBeacon` 兜底 + `unread` 提示已经能覆盖；不做自动停 |
| `mirror` 与 `msgs` 两套表示在并发下错位 | 两者都按会话存、都只在 `post(sessionId)` 里写，且同会话内串行 —— 用单测把「两个会话交错 push 后各自 mirror 完整」钉住 |
| 切走的会话在后台失败（网络断、上游 5xx） | 与该会话 `unread` 一样推一条 `warn` 提示，并在列表项上标红点；绝不静默 |
| `$derived` 只读导致大量改写 | 这是主要工作量。按 `ChatPanel.svelte` 现有的函数边界逐个搬：`post` / `flushQueue` / `stop` / `restore` / `selectConversation` / `clearCurrent` / `removeCurrent` / `newChat` / `submit`，共 9 个函数，改动集中在这些里面，模板只改绑定来源 |
| 两处 `ChatHistory` 实例（桌面侧栏 + 窄屏抽屉）都要改 | 改成同一份 props（`statusOf` / `currentId`），两处调用点一并改 |

## Migration / 兼容

- 无数据结构变更：`eo_chat_conversations` 索引与 `eo_chat_conversation_id` 指针原样保留，旧浏览器刷新后行为不变（只是现在能并发）。
- 没有 `current` 的会话 id（老索引里某条）在第一次 `get()` 时惰性建一个 `idle` 空运行时，`restore()` 之后正常。
- 无服务端迁移。`/stop` 去掉请求头后，旧的「带头」调用方不存在（只有本前端调它），可以安全改。

## Open Questions

1. `sendBeacon` 的 `text/plain` 平台能不能解析出 `request.body.conversation_id`？—— 实现时先按 body 写，实测不认就换 `fetch(..., {keepalive:true})`，两条都不能带自定义头，所以差别只在能否在卸载后完成请求。**不阻塞**，退一步「不发」也只会浪费一笔 token。
2. 并发生成上限 3 是否合适？—— 免费版额度 40，3 是保守值；做成 `chat-session.svelte.ts` 顶部常量，后面好调。
3. 是否需要「后台完成的浏览器通知」？—— 按决策 5 不做；如果访客反馈容易忘，再单独加。
