import { createDsmlFilter, sseEvent } from './_shared';
import { chatCompletionsUrl, modelName, type AgentEnv } from './_model';
import {
	type Collector,
	createCollector,
	pushText,
	pushTool,
} from './_collector';
import { parseToolArgs } from './_tool-args';
import { planToolRound } from './_rounds';

/**
 * 手写的 OpenAI 风格 tool loop —— 刻意不引任何三方包（deepagents / langchain 那套在这台
 * 运行时上会在加载期崩，见 _model.ts 的注释），直接 fetch 打 AI Gateway。
 *
 * 事件按平台 SSE 协议发，但把标准字段不够用的地方补全了：协议里 tool_call 只有 name，
 * 前端却要显示「调用的是什么、参数是什么、回来了什么」，所以额外带上 id / arguments /
 * summary / content。运行时只做透传，不校验字段。
 */

export interface ToolResult {
	/** 一句话结果摘要，给界面上的工具片段当标题用（如「命中 3 篇」） */
	summary: string;
	/** 工具返回的完整结果（JSON 字符串），既发给前端展示，也回灌给模型（回灌时会按预算截断） */
	content: string;
}

export interface ToolDef {
	name: string;
	description: string;
	/** JSON Schema */
	parameters: Record<string, unknown>;
	/**
	 * 这条工具的结果回灌进模型上下文时的字符上限。默认走 MAX_TOOL_RESULT_CHARS；
	 * read_article 这类「结果本身就是一整篇正文」的工具会调大 —— 界面上拿到的仍是完整结果。
	 */
	maxResultChars?: number;
	run: (args: Record<string, unknown>, ctx: unknown) => Promise<ToolResult> | ToolResult;
}

/**
 * 回灌给模型的一条历史。
 *
 * content 默认还是字符串 —— 纯文本对话的行为字节级不变。只有「本轮带图且模型能读图」时，
 * 才会是一条 content array（见 _multimodal.ts 的 buildUserContent），这里刻意不 import
 * 那个模块的类型：本文件顶层不新增任何 import，否则整包可能加载期就崩。
 */
export interface HistoryMessage {
	role: 'user' | 'assistant';
	content: string | Record<string, unknown>[];
}

/** 运行时提示：发在正文之前，前端渲染成消息区顶部的一条细提示 */
export interface LoopNotice {
	level: 'info' | 'warn';
	/**
	 * `tool_suppressed`：兜底轮次的工具调用被丢弃（见 _rounds.ts 的判定表）。
	 * `image_too_large`：图片被体积闸门挡掉（assistant/index.ts 已在用，早先漏在这张联合外面）。
	 */
	code:
		| 'web_disabled'
		| 'vision_disabled'
		| 'image_failed'
		| 'image_too_large'
		| 'tool_suppressed';
	message: string;
}

interface ToolCallAcc {
	id: string;
	name: string;
	args: string;
}

interface GatewayChunk {
	choices?: {
		delta?: { content?: string; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] };
		finish_reason?: string | null;
	}[];
	usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | null;
}

/** 单轮最多执行几个并行工具调用（模型可能一次发一堆） */
const MAX_TOOL_CALLS_PER_TURN = 4;
/** 单条工具结果回灌进模型上下文时的字符上限（ToolDef.maxResultChars 可单条覆盖） */
const MAX_TOOL_RESULT_CHARS = 4_000;
/** 整个请求里工具结果累计进上下文的字符上限，超了丢最早的（maxToolContextChars 可覆盖） */
const MAX_TOOL_CONTEXT_CHARS = 20_000;
/**
 * 单条工具结果写进会话历史时保留的字符上限。
 * 存的是给界面重建卡片用的原始 JSON，砍一刀就会解析失败，所以超限的整条
 * 只留摘要、丢掉 content（卡片没了，但「调用过什么」还在）。
 */
const MAX_PERSISTED_TOOL_CHARS = 8_000;
const OMITTED_NOTE = '[更早的检索结果已省略]';

/**
 * 路由用它写会话历史。
 *
 * 为什么需要 parts：工具结果是**只发给浏览器**的 SSE 事件，从不进 store；
 * 而会话历史只存模型的正文。结果就是刷新一次页面，播放卡 / 文章卡片全没了，
 * 只剩一句「播放卡已经出好了」。parts 记下文字与工具结果的出现顺序，
 * 路由把它写进 assistant 消息的 metadata，恢复时再拼回 tool part。
 *
 * 具体逻辑在 _collector.ts（那里零 import，能被 node --test 直接加载）。
 */
export type ToolLoopCollector = Collector;

export interface ToolLoopOptions {
	env: AgentEnv;
	system: string;
	history: HistoryMessage[];
	tools: ToolDef[];
	/** 每个请求一份的可变状态，原样传给工具的 run() */
	ctx?: unknown;
	signal?: AbortSignal;
	/**
	 * **含最后一次「不给工具」的收尾轮**的总请求数，不是工具轮数。
	 * 默认 4 = 3 轮给工具 + 1 轮收尾。要跑完整工具链的路由（电台点歌）得显式调大，
	 * 见 assistant/index.ts 里的注释。
	 */
	maxIterations?: number;
	/** 整轮工具结果累计进上下文的字符上限，默认 MAX_TOOL_CONTEXT_CHARS */
	maxToolContextChars?: number;
	/** 逐字追加所有外发文字 / 记下工具结果，路由用它写会话历史（见 find/index.ts 的 collector） */
	collector?: ToolLoopCollector;
	/** 首轮模型调用前发给前端的运行态提示 */
	notices?: LoopNotice[];
	/** 视觉能力被上游否掉时回调一次（路由用它把 visionOk=false 记进进程内） */
	onVisionUnsupported?: () => void;
	logger?: { log(...args: unknown[]): void; error(...args: unknown[]): void };
}

// 逐块解析上游 SSE：每个事件形如 "data: {...}\n\n"，以 "data: [DONE]" 结束
async function* readGatewayStream(resp: Response, signal?: AbortSignal) {
	const reader = resp.body!.getReader();
	const decoder = new TextDecoder();
	let buffer = '';
	while (true) {
		if (signal?.aborted) break;
		const { done, value } = await reader.read();
		if (done) break;
		buffer += decoder.decode(value, { stream: true });
		let idx: number;
		while ((idx = buffer.indexOf('\n')) !== -1) {
			const line = buffer.slice(0, idx).trim();
			buffer = buffer.slice(idx + 1);
			if (!line.startsWith('data:')) continue;
			const payload = line.slice(5).trim();
			if (!payload || payload === '[DONE]') continue;
			try {
				yield JSON.parse(payload) as GatewayChunk;
			} catch {
				// 上游偶发的心跳/注释行
			}
		}
	}
}

function toGatewayTool(tool: ToolDef) {
	return {
		type: 'function',
		function: { name: tool.name, description: tool.description, parameters: tool.parameters },
	};
}

function pushToolCalls(calls: ToolCallAcc[], deltas: NonNullable<GatewayChunk['choices']>[number]['delta']): void {
	for (const tc of deltas?.tool_calls ?? []) {
		const idx = typeof tc.index === 'number' ? tc.index : calls.length;
		if (!calls[idx]) calls[idx] = { id: '', name: '', args: '' };
		const slot = calls[idx];
		if (tc.id) slot.id = tc.id;
		if (tc.function?.name) slot.name = tc.function.name;
		if (tc.function?.arguments) slot.args += tc.function.arguments;
	}
}

/**
 * 工具结果进上下文前的预算裁剪：单条按该工具的上限截断 + 累计超限时丢最早的。
 * 只动「喂给模型」的那条 message —— tool_result 事件里给界面的始终是完整结果。
 */
function applyToolBudget(
	messages: unknown[],
	toolMessages: { index: number; cap: number }[],
	totalCap: number,
): void {
	const entries = toolMessages.map(({ index, cap }) => {
		const m = messages[index] as { role: string; content: string };
		if (m.content.length > cap) m.content = `${m.content.slice(0, cap)}\n…（结果过长已截断）`;
		return m;
	});
	let total = entries.reduce((n, m) => n + m.content.length, 0);
	for (const m of entries) {
		if (total <= totalCap) break;
		if (m.content === OMITTED_NOTE) continue;
		total -= m.content.length - OMITTED_NOTE.length;
		m.content = OMITTED_NOTE;
	}
}

/**
 * 上游 4xx 是不是「带了图我不认识」。跟 _multimodal.ts 的 isVisionRejection 同一套判定，
 * 但这里不能再 import（顶层 import 限制），所以内联一份最小实现——改一处必须改两处。
 *
 * 比关键词表更宽的两条：400/422 空 body，以及只有 `upstream_error` 这类通用壳子的
 * 400/422。cpa.acetaffy.mom 拒图时就只回 `[code=upstream_error] The request could not be
 * completed.`，不认这两条的话降级永远触发不了。有具体原因的 4xx（超长、参数、余额）不认。
 */
const GENERIC_UPSTREAM_ERROR_RE = /upstream_error|the request could not be completed|internal_server_error|bad gateway/i;

function looksLikeVisionRejection(status: number, detail: string): boolean {
	if (status !== 400 && status !== 422) return false;
	const text = detail.toLowerCase();
	if (/image_url|multimodal|multi-modal|vision|image input/.test(text)) return true;
	if (/content/.test(text) && /(image|array|string|invalid|unsupported)/.test(text)) return true;
	return !text.trim() || GENERIC_UPSTREAM_ERROR_RE.test(text);
}

/** 把一条 content array 压回纯文本（降级重试用）：图片换成链接，其余文字照留 */
function degradeMessages(messages: Record<string, unknown>[]): void {
	for (const m of messages) {
		if (typeof m.content === 'string') continue;
		const parts = Array.isArray(m.content) ? m.content : [];
		const texts: string[] = [];
		const links: string[] = [];
		for (const part of parts) {
			const p = part as { type?: string; text?: string; image_url?: { url?: string } };
			if (p?.type === 'text' && typeof p.text === 'string') texts.push(p.text);
			else if (p?.type === 'image_url' && typeof p.image_url?.url === 'string') links.push(p.image_url.url);
		}
		if (links.length) {
			texts.push('（当前模型不能读图，以下图片没能一起发出去）', ...links.map((u) => `- ${u}`));
		}
		m.content = texts.join('\n\n').trim();
	}
}

function hasArrayContent(messages: Record<string, unknown>[]): boolean {
	return messages.some((m) => Array.isArray(m.content));
}

export async function* runToolLoop(opts: ToolLoopOptions): AsyncGenerator<string> {
	const { env, system, history, tools, ctx, signal } = opts;
	const turnModel = modelName(env);
	// 总轮数含收尾轮：最后一轮不给工具，专门让模型把结果写成回答。
	const maxIterations = Math.max(2, opts.maxIterations ?? 4);
	const logger = opts.logger ?? { log() {}, error() {} };
	const collector = opts.collector ?? createCollector();
	const toolsByName = new Map(tools.map((t) => [t.name, t]));
	const messages: Record<string, unknown>[] = [
		{ role: 'system', content: system },
		...history.map((m) => ({ role: m.role, content: m.content })),
	];
	/** 每条工具消息在 messages 里的下标 + 它回灌模型时的字符上限 */
	const toolMessages: { index: number; cap: number }[] = [];
	const usage = { input: 0, output: 0 };
	let rounds = 0;
	let toolCalls = 0;
	/**
	 * 循环上界在 maxIterations 之外还要留三格兜底请求。
	 *
	 * 兜底每一步都是一次**额外请求**，而上界是按请求数算的：
	 * 空转补问（一轮）+ 补问后模型终于发起的工具轮（一轮）+ 收尾轮补执行（一轮），
	 * 再加上补执行之后必须有的那轮纯文本收尾 —— 最多会顶出 3 格。
	 * 按 2 格算会踩到这条坑：补跑出来的工具结果落在循环外面，模型没机会写回答，
	 * 卡片出了、正文空着，等于白补。
	 */
	const extraBudget = 3;
	/** 收尾轮的「补执行」机会：全局只有一次，无限补等于没有上限 */
	let graceUsed = false;
	/** 空转补问机会：同样只有一次 */
	let emptyRetried = false;
	/** 下一轮是否无视轮次强行把工具递回去（空转补问专用） */
	let forceTools = false;
	/** 已经要求过模型收尾后仍超限：不再无限补问，直接给访客兜底说明 */
	let toolBudgetExhausted = false;

	for (const notice of opts.notices ?? []) {
		yield sseEvent({ type: 'notice', level: notice.level, code: notice.code, message: notice.message });
	}

	for (let round = 0; round < maxIterations + extraBudget; round++) {
		// 最后一轮不给工具，保证用户一定拿到一句最终回答；空转补问的那一轮例外 ——
		// 空转通常正是因为该调的没调（搜到歌没出卡），不把工具递回去它还是动不了。
		const allowTools = !toolBudgetExhausted && (forceTools || round < maxIterations - 1);
		forceTools = false;
		rounds = round + 1;

		let text = '';
		const calls: ToolCallAcc[] = [];
		const dsml = createDsmlFilter();

		try {
			const body: Record<string, unknown> = {
				model: turnModel,
				messages,
				temperature: 0,
				stream: true,
				stream_options: { include_usage: true },
			};
			if (allowTools) {
				body.tools = tools.map(toGatewayTool);
				body.tool_choice = 'auto';
			}

			let resp = await fetch(chatCompletionsUrl(env), {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Authorization: `Bearer ${env.apiKey}`,
				},
				body: JSON.stringify(body),
				signal,
			});

			// 视觉降级：乐观发出去，上游说「这条消息里的图我不认识」就压回纯文本重试一次。
			// 降级后 messages 里不再有 content array，后面轮次不会再进这个分支。
			if (!resp.ok && hasArrayContent(messages)) {
				const detail = await resp.text().catch(() => '');
				if (looksLikeVisionRejection(resp.status, detail)) {
					logger.log('vision rejected (%d), retrying as plain text', resp.status);
					degradeMessages(messages);
					if (opts.onVisionUnsupported) opts.onVisionUnsupported();
					yield sseEvent({
						type: 'notice',
						level: 'warn',
						code: 'vision_disabled',
						message: '当前模型读不了图，这次先把图片链接发过去，用文字继续聊。',
					});
					resp = await fetch(chatCompletionsUrl(env), {
						method: 'POST',
						headers: {
							'Content-Type': 'application/json',
							Authorization: `Bearer ${env.apiKey}`,
						},
						body: JSON.stringify({ ...body, messages }),
						signal,
					});
				}
			}
			if (!resp.ok || !resp.body) {
				const detail = await resp.text().catch(() => '');
				throw new Error(`AI Gateway ${resp.status}: ${detail.slice(0, 300)}`);
			}

			for await (const chunk of readGatewayStream(resp, signal)) {
				if (signal?.aborted) break;
				const delta = chunk.choices?.[0]?.delta;
				if (delta) {
					const piece = delta.content ? dsml.feed(delta.content) : '';
					if (piece) {
						text += piece;
						if (collector) collector.text += piece;
						pushText(collector, piece);
						yield sseEvent({ type: 'ai_response', content: piece });
					}
					pushToolCalls(calls, delta);
				}
				if (chunk.usage) {
					usage.input += chunk.usage.prompt_tokens ?? 0;
					usage.output += chunk.usage.completion_tokens ?? 0;
				}
			}
			const tail = dsml.flush();
			if (tail) {
				text += tail;
				if (collector) collector.text += tail;
				pushText(collector, tail);
				yield sseEvent({ type: 'ai_response', content: tail });
			}
			if (dsml.hits) logger.log('stripped %d DSML marker(s)', dsml.hits);

			// 模型把调用当正文吐了出来（见 _shared.ts 的 DSML 块处理）。
			// 文本已经清掉了，这里把解析出来的调用补进待执行列表 ——
			// 否则访客只会看到回答被清空，而播放卡永远不出。
			for (const leaked of dsml.calls) {
				if (!leaked.name) continue;
				const args = JSON.stringify(leaked.args ?? {});
				// 同一轮里既走了标准 tool_calls 又漏了一份正文：只留一份，别执行两次
				if (calls.some((call) => call.name === leaked.name && call.args === args)) continue;
				calls.push({
					id: `call_dsml_${round}_${calls.length}`,
					name: leaked.name,
					args,
				});
				logger.log('recovered DSML tool call: %s', leaked.name);
			}
		} catch (e) {
			const err = e as Error;
			if (err.name === 'AbortError' || signal?.aborted) {
				// 用户点了停止：已吐出的内容照常收尾
			} else {
				logger.error('model call failed', err.message);
				yield sseEvent({ type: 'error_message', content: err.message });
			}
			// 这一轮就到这里：已经吐出来的文字照常留给访客，
			// 但不再补问空回答（前端已经拿到 error_message 了）
			break;
		}

		const pending = calls.filter(Boolean);
		// 该执行、该收工、该丢弃、还是该补问一次 —— 判定全在 _rounds.ts（零 import，有单测）
		const action = planToolRound({
			allowTools,
			pending: pending.length,
			graceUsed,
			said: text.trim().length > 0,
			emptyRetried,
		});

		if (action === 'finish') break; // 有最终回答，收工

		if (action === 'retry') {
			// 既没说也没调：不是答完了，是活儿没干完（典型是搜到歌却没出卡）。
			// 补问一次，并把工具重新递回去；再来一轮还空着才认。
			emptyRetried = true;
			forceTools = true;
			logger.log('empty round %d, asking again with tools', rounds);
			continue;
		}

		if (action === 'suppress') {
			if (toolBudgetExhausted) {
				const fallback = '工具调用次数已用完，没能生成完整回答。请根据已显示的搜索结果重新提问，或换个问法再试。';
				logger.log('tool budget still exhausted after final request, returning fallback');
				yield sseEvent({ type: 'ai_response', content: fallback });
				collector.text += fallback;
				pushText(collector, fallback);
				break;
			}
			toolBudgetExhausted = true;
			// 补执行那次用完了还在要工具：只能丢，但不能「静默」地丢 ——
			// 一句提示 + 如实声明调用（否则下一轮上游会因 tool 消息指向未声明的 id 报 400）。
			logger.log('tool calls suppressed on round %d (%d call(s))', rounds, pending.length);
			yield sseEvent({
				type: 'notice',
				level: 'warn',
				code: 'tool_suppressed',
				message: '这一轮的工具次数用完了，将根据已经获取的信息继续回答。',
			});
			messages.push({
				role: 'assistant',
				content: text,
				tool_calls: pending.map((c) => ({
					id: c.id,
					type: 'function',
					function: { name: c.name, arguments: c.args },
				})),
			});
			for (const call of pending) {
				const summary = '这一轮的工具次数用完了，这次调用没有执行';
				yield sseEvent({ type: 'tool_call', id: call.id, name: call.name, arguments: call.args });
				// 界面上的工具片段在等一条结果，不给会一直转圈；这里如实说没执行
				yield sseEvent({
					type: 'tool_result',
					id: call.id,
					name: call.name,
					ok: false,
					summary,
					content: JSON.stringify({ error: 'tool budget exhausted' }),
				});
				pushTool(collector, { id: call.id, name: call.name, args: call.args, summary, content: '', ok: false });
				messages.push({
					role: 'tool',
					tool_call_id: call.id,
					content: JSON.stringify({ error: '本轮工具预算已用尽，这条调用没有执行' }),
				});
				toolMessages.push({ index: messages.length - 1, cap: MAX_TOOL_RESULT_CHARS });
			}
			// 超限不是结束：把「没执行」如实回灌后，必须再给模型一次不带工具的收尾请求，
			// 否则用户只看到失败卡片，拿不到基于已有搜索结果的回答。
			messages.push({
				role: 'system',
				content: '工具调用次数已用完，不要再调用任何工具。请根据对话和已经收到的工具结果，直接给出最终回答；信息不足的部分如实说明。',
			});
			continue;
		}

		// action === 'run'。收尾轮里还有调用：这次是补执行（只此一次），
		// 下一轮是不给工具的纯文本收尾，模型才有机会把串词写出来。
		if (!allowTools) {
			graceUsed = true;
			logger.log('grace round %d: running %d late call(s)', rounds, pending.length);
		}

		// 超过单轮上限的调用：不执行，但如实回灌一条说明，模型才知道自己被截了
		const executable = pending.slice(0, MAX_TOOL_CALLS_PER_TURN);
		const skipped = pending.slice(MAX_TOOL_CALLS_PER_TURN);

		for (const call of pending) {
			yield sseEvent({ type: 'tool_call', id: call.id, name: call.name, arguments: call.args });
		}

		messages.push({
			role: 'assistant',
			content: text,
			// 所有调用都要列在这里（包括因为超上限没执行的），
			// 否则后面的 tool 消息会指向一个 assistant 没声明过的 id，上游会报 400
			tool_calls: pending.map((c) => ({
				id: c.id,
				type: 'function',
				function: { name: c.name, arguments: c.args },
			})),
		});

		for (const call of executable) {
			toolCalls += 1;
			let summary: string;
			let content: string;
			let ok = true;
			try {
				const tool = toolsByName.get(call.name);
				if (!tool) throw new Error(`未知工具：${call.name}`);
				const args = parseToolArgs(call.args);
				const result = await tool.run(args, ctx);
				summary = result.summary;
				content = result.content;
			} catch (e) {
				const msg = (e as Error).message || String(e);
				ok = false;
				summary = `调用失败：${msg}`;
				// 参数解析失败时把原始 args 一起回灌 —— 只说「Unexpected end of JSON input」
				// 模型根本不知道自己漏了什么，下一轮只能盲猜。
				content = JSON.stringify({
					error: msg,
					...(e instanceof SyntaxError && call.args.trim()
						? {
								arguments: call.args.slice(0, 2_000),
								hint: '你的调用参数不是合法 JSON。照工具定义的 schema 重新调用一次，id 之类的值原样复制，不要截断、不要加尾逗号。',
							}
						: {}),
				});
				logger.error('tool %s failed: %s', call.name, msg);
			}
			// 前端看到完整结果；模型只拿到截断后的版本
			yield sseEvent({ type: 'tool_result', id: call.id, name: call.name, ok, summary, content });
			// 顺手记一份给会话历史：刷新后要靠它把卡片画回来
			pushTool(collector, {
				id: call.id,
				name: call.name,
				args: call.args,
				summary,
				content: content.length > MAX_PERSISTED_TOOL_CHARS ? '' : content,
				ok,
			});
			messages.push({ role: 'tool', tool_call_id: call.id, content });
			toolMessages.push({
				index: messages.length - 1,
				cap: toolsByName.get(call.name)?.maxResultChars ?? MAX_TOOL_RESULT_CHARS,
			});
		}

		for (const call of skipped) {
			yield sseEvent({
				type: 'tool_result',
				id: call.id,
				name: call.name,
				ok: false,
				summary: `本轮调用数超上限（${MAX_TOOL_CALLS_PER_TURN}），已跳过`,
				content: JSON.stringify({ error: 'too many tool calls in one turn' }),
			});
			// 跳过的调用也记一条：不然恢复历史时这段文字会「凭空出现」，没有对应的工具片段
			pushTool(collector, {
				id: call.id,
				name: call.name,
				args: call.args,
				summary: `本轮调用数超上限（${MAX_TOOL_CALLS_PER_TURN}），已跳过`,
				content: '',
				ok: false,
			});
			messages.push({
				role: 'tool',
				tool_call_id: call.id,
				content: JSON.stringify({ error: `本轮最多 ${MAX_TOOL_CALLS_PER_TURN} 个调用，这条被跳过了` }),
			});
			toolMessages.push({ index: messages.length - 1, cap: MAX_TOOL_RESULT_CHARS });
		}

		applyToolBudget(messages, toolMessages, opts.maxToolContextChars ?? MAX_TOOL_CONTEXT_CHARS);
	}

	yield sseEvent({
		type: 'usage',
		input_tokens: usage.input,
		output_tokens: usage.output,
		total_tokens: usage.input + usage.output,
	});
	logger.log('loop done rounds=%d toolCalls=%d in=%d out=%d', rounds, toolCalls, usage.input, usage.output);
	yield 'data: [DONE]\n\n';
}
