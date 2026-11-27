import { TRUNCATE_MAX_PAGES, TRUNCATE_PAGE, runTruncate } from '../_history-truncate';
import { createLogger } from '../_logger';

const logger = createLogger('history');

/** 只接受这几个 action；不传 action 是「读历史」的老约定，保持兼容 */
const ALLOWED_ACTIONS = new Set(['clear', 'delete', 'truncate']);

/**
 * POST /history —— 会话历史的读与删（单对象签名，别改成两参数写法）。
 *
 *   { conversation_id, limit? }          读该会话最近 limit 条（默认 50，最多 100）
 *   { action: 'clear' }                  清空该会话的消息
 *   { action: 'delete' }                 删除该会话（先清消息，再尝试删会话元数据）
 *   { action: 'truncate', expect? }      删掉最后一轮（最后一条 user 及其之后的回答），重答 / 编辑重发用。
 *                                        `expect` 是前端认为的服务端最后一条 user 正文，对不上就不删
 *
 * 会话 id 优先取 body.conversation_id，缺了回落到 makers-conversation-id 平台头。
 */
export async function onRequest(context: any) {
	// cloud-function 侧的 store 是 context.agent.store（不含 langgraph 适配器）
	const { request, agent } = context;

	const body = (request?.body ?? {}) as {
		conversation_id?: string;
		limit?: number;
		action?: string;
		/** truncate 用：前端认为的服务端最后一条 user 正文（校验用，见 _history-truncate.js） */
		expect?: string;
	};
	const targetId = (body.conversation_id?.trim() || agent?.conversation_id || '').trim();

	if (!targetId) {
		return new Response(JSON.stringify({ error: "'conversation_id' is required" }), {
			status: 400,
			headers: { 'Content-Type': 'application/json' },
		});
	}

	// action 只认白名单，未知的照旧按「读历史」处理会让人以为删掉了
	const action = typeof body.action === 'string' ? body.action.trim() : '';
	if (action && !ALLOWED_ACTIONS.has(action)) {
		return new Response(JSON.stringify({ ok: false, error: `unknown action: ${action}` }), {
			status: 400,
			headers: { 'Content-Type': 'application/json' },
		});
	}

	// POST /history { action: 'delete' } —— 真删服务端上的这个会话。
	// 前端会话列表只有本地索引（服务端 listConversations 是账号级的，见 ChatPanel 注释），
	// 所以「从列表里删掉」得同时把服务端的消息清掉，否则正文成了孤儿。
	// store.deleteConversation 不一定存在，缺了就只清消息，主目的（读不到历史）已经达成。
	if (action === 'delete') {
		if (!agent?.store?.clearMessages) {
			return new Response(JSON.stringify({ ok: false, error: 'store.clearMessages is unavailable in this runtime' }), {
				status: 501,
				headers: { 'Content-Type': 'application/json' },
			});
		}

		logger.log('POST /history action=delete targetId=%s', targetId);

		try {
			await agent.store.clearMessages({ conversationId: targetId });
			let dropped = false;
			if (typeof agent.store.deleteConversation === 'function') {
				const del = agent.store.deleteConversation.bind(agent.store) as (arg: unknown) => Promise<unknown>;
				// 签名在两份文档里对不上：官方文档是单对象 { conversationId }，
				// 本地 skill 参考是位置参数 deleteConversation(convId)。
				// 先按单对象（和 clearMessages / getMessages 的写法一致）调，抛错再退位置参数。
				// 两种都失败也只记日志：消息已经清空了，「历史为空」这个结果已经达成。
				try {
					await del({ conversationId: targetId });
					dropped = true;
				} catch {
					try {
						await del(targetId);
						dropped = true;
					} catch (e) {
						logger.error('deleteConversation failed (object & positional)', (e as Error).message);
					}
				}
			}
			return new Response(JSON.stringify({ ok: true, deleted: targetId, dropped }), {
				headers: { 'Content-Type': 'application/json' },
			});
		} catch (e) {
			logger.error('delete history failed', (e as Error).message);
			return new Response(JSON.stringify({ ok: false, error: (e as Error).message }), {
				status: 500,
				headers: { 'Content-Type': 'application/json' },
			});
		}
	}

	// POST /history { action: 'clear' } —— 清空会话：删掉该会话在服务端保存的全部消息记录，
	// 之后 /history 恢复出来就是空的（前端「清空」按钮走这条分支）。
	if (action === 'clear') {
		if (!agent?.store?.clearMessages) {
			return new Response(JSON.stringify({ ok: false, error: 'store.clearMessages is unavailable in this runtime' }), {
				status: 501,
				headers: { 'Content-Type': 'application/json' },
			});
		}

		logger.log('POST /history action=clear targetId=%s', targetId);

		try {
			await agent.store.clearMessages({ conversationId: targetId });
			return new Response(JSON.stringify({ ok: true, cleared: targetId }), {
				headers: { 'Content-Type': 'application/json' },
			});
		} catch (e) {
			logger.error('clearMessages failed', (e as Error).message);
			return new Response(JSON.stringify({ ok: false, error: (e as Error).message }), {
				headers: { 'Content-Type': 'application/json' },
			});
		}
	}

	// POST /history { action: 'truncate' } —— 删掉会话的**最后一轮**（最后一条 user 及其之后的回答）。
	//
	// 为什么非要服务端删：`/assistant` 拼 prompt 只用请求体里的 messages，前端截断 mirror
	// 模型就看不见旧答案，**但 store 里的旧消息还在**。不清的话 `/history` 回放会把
	// 「旧回答 + 新回答」一起列出来，重答三次刷新就是四条。
	//
	// 语义固定成「连最后那条 user 一起删」，是因为 `/assistant` 每答一轮都会
	// appendMessage 一条新的 user：重答 / 编辑重发都要用新的那条顶上去。
	// 只删回答的话，服务端会多出一条重复的 user 消息。
	if (action === 'truncate') {
		if (!agent?.store?.getMessages || typeof agent.store.deleteMessage !== 'function') {
			return new Response(
				JSON.stringify({ ok: false, error: 'store.getMessages / deleteMessage is unavailable in this runtime' }),
				{ status: 501, headers: { 'Content-Type': 'application/json' } },
			);
		}

		logger.log('POST /history action=truncate targetId=%s', targetId);

		/**
		 * 删一条消息。签名在两份文档里对不上（单对象 { conversationId, messageId } vs 位置参数），
		 * 和上面 deleteConversation 一样先按单对象调、抛错再退位置参数。但这里**不吞错**：
		 * 删不掉必须如实报出去，否则前端以为截干净了，刷新又是重复回答。
		 */
		const deleteOne = async (messageId: string): Promise<void> => {
			const del = agent.store.deleteMessage.bind(agent.store) as (...args: unknown[]) => Promise<unknown>;
			try {
				await del({ conversationId: targetId, messageId });
			} catch {
				await del(targetId, messageId);
			}
		};

		try {
			// 翻页 / 撞上限 / 半路删不动这些分支在 _history-truncate.js 里，配单测。
			// 这里只提供「取一页」和「删一条」这两个副作用。
			const result = await runTruncate({
				// 从最新往回删，每删一批再取一页 desc —— 删掉的自然不在下一页里，
				// 不依赖游标参数（不同版本 store 的游标名对不上）
				fetchPage: async () => {
					const batch = await agent.store.getMessages({
						conversationId: targetId,
						limit: TRUNCATE_PAGE,
						order: 'desc',
					});
					return Array.isArray(batch) ? batch : [];
				},
				deleteOne,
				expect: typeof body.expect === 'string' ? body.expect : '',
				maxPages: TRUNCATE_MAX_PAGES,
			});

			if (!result.ok) {
				logger.error('truncate failed: %s (deleted %d)', result.error ?? 'unknown', result.deleted);
				return new Response(JSON.stringify({ ok: false, error: result.error, deleted: result.deleted }), {
					status: 500,
					headers: { 'Content-Type': 'application/json' },
				});
			}
			// skipped：服务端没有那一轮（上一轮在落库前就失败了），没删任何东西也不算错
			return new Response(JSON.stringify({ ok: true, deleted: result.deleted, skipped: !!result.skipped }), {
				headers: { 'Content-Type': 'application/json' },
			});
		} catch (e) {
			logger.error('truncate failed', (e as Error).message);
			return new Response(JSON.stringify({ ok: false, error: (e as Error).message }), {
				status: 500,
				headers: { 'Content-Type': 'application/json' },
			});
		}
	}

	const limit = Math.min(Math.max(Number(body.limit) || 50, 1), 100);

	if (!agent?.store?.getMessages) {
		return new Response(JSON.stringify({ ok: false, error: 'store unavailable', messages: [] }), {
			status: 501,
			headers: { 'Content-Type': 'application/json' },
		});
	}

	logger.log('POST /history targetId=%s limit=%d', targetId, limit);

	try {
		// 必须 desc 取「最近 limit 条」，再翻回正序返回。
		// 用 asc 的话 limit 截的是最早的 50 条：会话一长，刷新后最近几轮就凭空消失，
		// 前端 mirror 也只重建出开头那段，模型后面直接失忆。
		const recent = await agent.store.getMessages({
			conversationId: targetId,
			limit,
			order: 'desc',
		});
		// 对外契约仍是时间正序（前端按顺序渲染 / 拼 prompt），只在这里翻一次
		const msgs = Array.isArray(recent) ? [...recent].reverse() : [];
		return new Response(JSON.stringify({ ok: true, messages: msgs }), {
			headers: { 'Content-Type': 'application/json' },
		});
	} catch (e) {
		logger.error('getMessages failed', (e as Error).message);
		return new Response(JSON.stringify({ ok: false, error: (e as Error).message, messages: [] }), {
			headers: { 'Content-Type': 'application/json' },
		});
	}
}
