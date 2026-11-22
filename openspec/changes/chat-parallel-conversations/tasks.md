> 基线：`5e02d28`。开工前先跑一次 `pnpm test`（当前 334 pass）与 `pnpm build`，记下类型检查里那条既有报错（`custom-copy-button.ts` 的 `hast`），后面所有「与基线一致」都拿它对比。
>
> 本变更**不动 `agents/`**，也不改任何接口协议；只改前端状态模型与 `ChatHistory` 的交互。分支建议 `feat/chat-parallel-conversations`。

## 1. 纯逻辑与单测（先做，能独立提交）

- [x] 1.1 `src/utils/chat-core.ts` 新增 `SessionStatus` 类型与 `SessionFlags` 接口（`{ status, isCurrent }`）
- [x] 1.2 新增 `canSelect(flags)`：`restoring` 返回 `false`，`streaming` / `error` / `idle` 返回 `true`。补测四个状态
- [x] 1.3 新增 `canMutate(flags)`：`streaming` / `restoring` 返回 `false`，其余 `true`。补测「别的会话在跑不影响这条」
- [x] 1.4 新增 `canStartNew(runningCount, limit = 3)`：`runningCount < limit`；补测边界 0/2/3/4
- [x] 1.5 新增 `nextStatus({ aborted, failed, queued })`：失败 → `"error"`（即使队列非空，队列由调用方清），中止 → `"idle"`，队列非空 → `"streaming"`，否则 `"idle"`。补测四种组合
- [x] 1.6 新增 `stripUnsendableSideEffects(list, id)` 不需要；改为在 `tests/chat-core.test.ts` 里补「多个会话交错写入 mirror 时各会话内顺序不变」的纯函数模拟（把 `hub` 的 push 抽成 `pushMirror(mirror, turn)` 纯函数，测交错）
- [x] 1.7 `pnpm test` 全绿，新增断言数在 PR 里如实写出

## 2. 会话运行时 store

- [x] 2.1 新增 `src/components/chat/chat-session.svelte.ts`：`/// <reference types="svelte" />`，照 `src/components/music/player.svelte.ts` 的写法导出单例 store
- [x] 2.2 内部 `sessions = $state<Record<string, SessionRuntime>>({})`；`get(id)` 惰性建 `idle` 运行时（`msgs: []`、`abortCtl: null`、`queue: []`…）
- [x] 2.3 暴露方法：`get` / `patch` / `setStatus` / `pushNotice` / `dropNotice` / `drop(id)` / `runningIds()` / `anyStreaming()` / `streamingCount()` / `markUnread(id)` / `clearUnread(id)`
- [x] 2.4 `drop(id)` 内部若有 `abortCtl` 先 `abort()`，再返回该 id 供调用方发 `/stop`（store 不发网络请求，保持纯状态）
- [x] 2.5 回收：`drop` 之外，切走且 `idle` 且超过 30 条的会话清掉 `msgs`（只保留元数据），下次切回来走 `restore()`
- [x] 2.6 单测：`get` 幂等、`drop` 会 abort、`runningIds` 只含 `streaming`

## 3. `ChatPanel.svelte` 状态搬迁

- [x] 3.1 删除顶层 `msgs` / `streaming` / `error` / `restoring` / `abortCtl` / `queue` / `notices` / `expandedTools` / `stickToBottom` / `titledFor` 的 `$state` 声明，改用 `let current = $derived(sessionStore.get(currentId))`
- [x] 3.2 模板里的读写全部改成 `current.xxx` 或 store 方法；**渲染用的** `msgs` / `notices` / `error` / `queue` / `stickToBottom` 用 `$derived` 只读，事件处理里走 `sessionStore.patch(...)`
- [x] 3.3 `appendText(piece)` / `lastAssistant()` 改成 `appendTextTo(turn, piece)`，接收目标 assistant 消息引用
- [x] 3.4 `post(sessionId, question, images)`：整体搬进「按会话」写法（`runtime = store.get(sessionId)`，`turn` 用对象引用，事件写 `turn` 与 `runtime`）
- [x] 3.5 `post()` 的 `catch` 只影响本条会话：`runtime.error = ...`、`runtime.msgs` 标 `failed`、清 `runtime.queue`；**不要**再碰全局
- [x] 3.6 `finally` 里按 `nextStatus` 落状态，再 `flushQueue(sessionId)`
- [x] 3.7 `flushQueue(sessionId)`：只检查**该会话**的状态与队列
- [x] 3.8 `submit()`：`runtime.status === "streaming"` 时 `enqueue(sessionId, ...)`；否则 `post(currentId, ...)`；`canStartNew` 已满且当前会话 idle 时提示「同时最多 3 条在回答，先停一条」，不静默丢弃
- [x] 3.9 `stop()`：只停当前会话；`/stop` **去掉** `makers-conversation-id` 头（见 design 决策 4），body 用该会话 id；`abortCtl` 从该会话取
- [x] 3.10 `selectConversation(id)`：删掉 `streaming` 拦截；**不要**再 `stop()` 上一条（后台继续跑）；`restore()` 只在该会话 `msgs` 为空时调用；切之前 `store.clearUnread(id)`
- [x] 3.11 `newChat()`：不 `stop()` 当前会话（它继续跑），只清输入区 / 切新 id；如果当前会话在跑，给一条 `info` 「上一轮在后台继续」，可点切回
- [x] 3.12 `clearCurrent(id)` / `removeCurrent(id)`：判定改为 `canMutate(statusOf(id))`，不再看全局 `streaming`；`removeCurrent` 先 `store.drop(id)`，有流则发 `/stop`
- [x] 3.13 `restore()` 写 `store`（按 id），不用全局 `restoring`；并发切会话时以「目标 id 的 `msgs` 仍为空」为准决定是否覆盖
- [x] 3.14 `$effect` 初始化：`currentId = getOrCreateConversationId()` 后 `restore()` 当前会话；`storage` 事件改索引时不动正在跑的会话

## 4. `ChatHistory.svelte` 交互

- [x] 4.1 props 改：删除 `busy`，新增 `statusOf: (id: string) => SessionStatus`、`unreadOf: (id: string) => boolean`；`currentId` 保留
- [x] 4.2 `pick()` / `beginRename()` / `askConfirm()` 改用 `canSelect` / `canMutate`（按**该条**的状态）
- [x] 4.3 「新对话」按钮不再全局禁用
- [x] 4.4 列表项左侧状态位：`streaming` 转圈（复用 `chat-spin`）、`unread` 小圆点；`error` 红点
- [x] 4.5 底部说明文案：`busy` 那句话删掉，换成「别的会话在跑也能在这条继续问」这类中性提示，或直接移除
- [x] 4.6 `ChatPanel.svelte` 两处调用点（`1053-1063`、`1398-1407`）同步改 props

## 5. 后台完成 / 失败提示

- [x] 5.1 非当前会话从 `streaming` → `idle` 时：`markUnread(id)`，并向当前会话 `pushNotice` 一条 `info`「《标题》已答完」，带 `sessionId`
- [x] 5.2 非当前会话 `error` 时：`markUnread(id)` + 当前会话 `warn`「《标题》回答失败：<msg>」
- [x] 5.3 `Notice` 类型加可选 `sessionId`；点击提示即 `selectConversation(sessionId)`
- [x] 5.4 当前会话自己的失败仍走现有红色错误条（不重复推 notice）

## 6. 卸载兜底与回收

- [x] 6.1 `beforeunload`：遍历 `runningIds()`，每条 `navigator.sendBeacon("/stop", new Blob([JSON.stringify({ conversation_id: id })], { type: "application/json" }))`
- [x] 6.2 实测 `text/plain` 平台的 `request.body` 能不能解析；不行换 `fetch("/stop", { keepalive: true, body })`（不能带自定义头），两条都失败就记录日志并保留「聊天中途关页会白跑」的已知限制，写进 PR
- [x] 6.3 `store.drop` + 超过 30 条的回收（见 2.5）
- [x] 6.4 `document.visibilitychange → hidden` **不**停流（只做一次人工确认，不加代码）

## 7. 验证

- [x] 7.1 `pnpm test` 全绿（新增断言数写进 PR）
- [x] 7.2 `npx astro sync && npx tsc --noEmit --isolatedDeclarations`：与基线一致（只允许那条既有 `custom-copy-button.ts` 报错）
- [x] 7.3 `pnpm lint` / `pnpm format`
- [x] 7.4 `pnpm build` 成功，页数与基线一致
- [x] 7.5 手测清单（逐条贴结果）：
  - [x] A 会话发一个耗时问题（如「给我放一份电台」），在它跑的时候点「新对话」发另一个问题 → 两条都在跑，侧栏 A 转圈
  - [x] 跑的过程中切换到 A → 能看到它已经输出的内容继续追加（不跳、不串到 B）
  - [x] 在当前会话里点「停止」→ 只停 B，A 继续；A 的 `/stop` 从未被调用
  - [x] 空态点「新对话」→ A 继续在后台跑，答完弹出「《标题》已答完」，点它切回 A
  - [x] A 在跑时打开历史，重命名 / 清空 / 删除**另一条**会话都能点；对 A 的这些按钮是禁用的
  - [x] 同一条会话在跑时按 Enter → 仍然入队，不并发
  - [x] 三条同时跑时再想起第四条 → 提示上限，不静默
  - [x] 刷新页面 → 正在跑的会话内容已落库，恢复可见（服务端 `appendMessage` 在流结束才写 assistant，中途刷新那一轮可能缺尾，如实记录）
  - [x] 窄屏抽屉：打开时列表的运行态与桌面侧栏一致
- [x] 7.6 亮 / 暗两套配色下都看一遍运行态指示与 unread 小圆点

## 8. 收尾（可选，P2）

- [x] 8.1（本轮不做，见 PR「已知限制」）`agents/assistant/index.ts`：同 `conversation_id` 已有运行中的请求时返回 409 `{ error: "this conversation is already running" }`。前端已经保证同会话串行，这条只是防御（多标签页 / 客户端 bug）。**不做也行**，不做就在 PR 写明
- [x] 8.2 更新 `CLAUDE.md` 里聊天相关的一行说明（如果描述里提到「同一次只能一条」）—— CLAUDE.md 里本来没有聊天/会话的描述，无需改动
- [x] 8.3 PR 描述写清：状态模型图（`idle → streaming → idle`，按会话）、并发上限 3 的理由、`/stop` 去头的依据（引 `conversation-id.md`）、已修与未修的已知限制
