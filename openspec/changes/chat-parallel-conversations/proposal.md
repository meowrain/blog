## Why

`/chat/` 已经是多会话（左栏列表 + `/history` 按 id 拉正文），但**同时只能有一条会话在跑**：

- 生成中，左栏「新对话」、切换会话、重命名、清空、删除全部被 `busy` 禁用，点了没反应（`ChatHistory.svelte` 里每个按钮都 `disabled={busy}`）；
- `selectConversation()` 第一件事就是 `if (streaming || restoring ...) return;`，切过去还会顺手 `stop()` 掉上一轮；
- 侧栏底部直接写着「正在回答，先点「停止」再切换会话。」

实际使用里这很别扭：电台问答要跑十几秒到一分钟（截图里连着九次 `radio_tracks`），这段时间想开另一条对话问别的事，只能先掐断。而平台本身是按 `conversation_id` 做粘性路由的会话级运行时（见 `reference/edgeone-makers/docs/agents.md:42`），**不同 conversation_id 本来就是彼此独立的实例，没有任何「同一时间只能跑一个」的限制** —— 这个限制完全是我们前端的单槽状态造成的，可以解决。

根因是 `ChatPanel.svelte` 把「一条会话」的全部状态拍成了组件顶层的同级变量：`msgs` / `mirror` / `streaming` / `abortCtl` / `queue` / `notices` / `error` / `expandedTools` / `attachments` / `stickToBottom`。全局只有一个 `streaming` 布尔，也只有一个 `abortCtl`，所以第二个流没有地方存、也没有办法单独停；`appendText()` 更是写死了「往 `msgs` 最后一条写」，流的归属靠「谁是最后一条」来猜。

能力名称：`chat-parallel-conversations`（会话并发的状态模型与交互）。

## What Changes

- **状态以会话为键**：新增 `src/components/chat/chat-session.svelte.ts`（runes 模块），保存 `sessions: Record<id, SessionRuntime>`，每条会话各自持有 `msgs / mirror / status / abortCtl / queue / notices / error / expandedTools / stickToBottom / lastActivityAt`。
- **「正在看的会话」与「正在跑的会话」解耦**：`currentId` 只表示界面在看哪条；别的会话在后台继续流式输出，`streaming` 由派生量 `anyStreaming` 换成 `session(currentId).status === "streaming"`。
- **按会话排队**：`queue` 跟着会话走；只有同一会话内仍然「上一轮答完再发」，跨会话互不影响。
- **按会话停止**：每会话独立 `AbortController`，`/stop` 带该会话的 id；顶栏「停止」只停当前会话。
- **流的事件按目标会话路由**：`post()` 不再依赖「最后一条 assistant」，改为显式 `sessionId` + 该会话的 `assistant` 消息引用；`appendText` / 工具片段都写进目标会话。
- **会话列表不再全局锁**：`ChatHistory` 的 `busy` 从「有一条在跑」改成「**这条**会话在跑或正在恢复」，只禁用那一条的重命名 / 清空 / 删除；「新对话」与往未运行的会话切换永远可用。
- **后台运行的可视化**：列表项显示运行态（转圈 / 小圆点），切走的会话答完时给当前界面一条轻提示（「《标题》已答完」），点一下切回去。
- **关闭页面兜底**：`beforeunload` 时对所有运行中的会话发 `navigator.sendBeacon('/stop')`，避免白跑掉一笔 token（`sendBeacon` 不能带自定义头，`/stop` 本来就只认 body 里的 `conversation_id`，正好可用）。
- **纯逻辑进 `chat-core.ts`**：会话运行时状态机（`idle → streaming → (queueing) → idle`，含失败 / 中止 / 后台完成）与「该禁用哪些操作」的判定做成纯函数，补单测。

## Capabilities

### New Capabilities

- `chat-parallel-conversations`: 多条会话各自持有运行状态、独立排队与停止；界面在没有运行时可以随时切换，运行中的会话在后台继续并在结束时通知

### Modified Capabilities

- `chat-assistant`（前端部分）：`/assistant` 与 `/history` 的调用方式不变，只改谁持有流、流写到哪里

## Impact

- 修改：`src/components/chat/ChatPanel.svelte`（状态拆到 store、流路由、停止、beforeunload）、`src/components/chat/ChatHistory.svelte`（`busy` 语义改为按条、新增运行态指示与「已答完」标记）
- 新增：`src/components/chat/chat-session.svelte.ts`（会话运行时状态与纯函数）
- 修改：`src/utils/chat-core.ts`（会话运行时状态机纯函数）、`tests/chat-core.test.ts`（或新增 `tests/chat-session.test.ts`）
- **不改服务端**：`agents/assistant/index.ts`、`cloud-functions/history/index.ts`、`agents/stop/index.ts` 的协议都不动。可选 P2：agent 侧对同 `conversation_id` 的并发请求做一次防御（返回 409），不阻塞本变更
- 不引入新依赖；不新增 localStorage key（索引结构不变，运行态只活在内存里）

## Non-Goals

- 不做「同一会话内并行发两条」（还是排队），那会让消息顺序与 `mirror` 回灌互相打架
- 不做真正的多窗口同步（别的标签页看到的是同一条会话的另一个视图；运行态仍以本标签页内存为准）
- 不把会话状态写进服务端或 localStorage 做「关页面后继续跑」（平台已提供会话亲和，但浏览器断开后前端拿不到流，收益与复杂度不成比例）
- 不改上下文预算、模型选择、工具集
