import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { describe, it } from 'node:test';
import type { ToolDef } from '../agents/_agent-loop.ts';
import type { HistoryMessage } from '../agents/_history.ts';

registerHooks({
	resolve(specifier, context, nextResolve) {
		if (context.parentURL?.includes('/agents/') && specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
			return nextResolve(`${specifier}.ts`, context);
		}
		return nextResolve(specifier, context);
	},
});

const { runToolLoop } = await import('../agents/_agent-loop.ts');
const {
	applyToolBudget,
	truncateToolContent,
	OMITTED_TOOL_NOTE,
	TRUNCATED_TOOL_NOTE,
} = await import('../agents/_tool-budget.ts');
const { buildRoundHint, remainingToolRounds } = await import('../agents/_rounds.ts');
const {
	createToolCallGuard,
	duplicateCallResult,
	normalizeToolArgs,
	DUPLICATE_CALL_SUMMARY,
} = await import('../agents/_loop-guard.ts');
const { fetchWithRetry, isRetryableStatus, DEFAULT_RETRY_DELAYS } = await import('../agents/_retry.ts');
const { expandHistory } = await import('../agents/_history.ts');

function sseChunk(delta: Record<string, unknown>, finishReason: string | null = null): string {
	return `data: ${JSON.stringify({ choices: [{ delta, finish_reason: finishReason }] })}\n\n`;
}

function sseResponse(deltas: Record<string, unknown>[], usage?: Record<string, number>): Response {
	const chunks = deltas.map((delta, index) => sseChunk(delta, index === deltas.length - 1 ? 'stop' : null));
	if (usage) chunks.push(`data: ${JSON.stringify({ choices: [], usage })}\n\n`);
	return new Response(chunks.join('') + 'data: [DONE]\n\n');
}

function toolCall(id: string, name: string, args: Record<string, unknown>, index = 0): Record<string, unknown> {
	return { index, id, type: 'function', function: { name, arguments: JSON.stringify(args) } };
}

const ENV = { apiKey: 'test', baseUrl: 'https://gateway.example/v1' };

async function collect(gen: AsyncGenerator<string>): Promise<string[]> {
	const events: string[] = [];
	for await (const event of gen) events.push(event);
	return events;
}

describe('历史消息的 toolTrace 展开', () => {
	it('assistant 带 toolTrace 时展开为 assistant(tool_calls) + role:tool', async () => {
		const requests: Record<string, unknown>[] = [];
		globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
			requests.push(JSON.parse(String(init.body)));
			return sseResponse([{ content: '好的' }]);
		}) as typeof fetch;

		const history: HistoryMessage[] = [
			{ role: 'user', content: '搜一下 AI 新闻' },
			{
				role: 'assistant',
				content: '我查到了。',
				toolTrace: [
					{ name: 'web_search', args: '{"query":"AI"}', summary: '命中 2 条', ok: true, content: '{"items":[]}' },
					{ name: 'read_page', args: '{"url":"https://a.com"}', summary: '读取成功' },
				],
			},
			{ role: 'user', content: '继续' },
		];

		await collect(
			runToolLoop({
				env: ENV,
				system: '你是助手',
				history,
				tools: [],
				maxIterations: 2,
			}),
		);

		assert.equal(requests.length, 1);
		const messages = requests[0].messages as Record<string, unknown>[];
		// system + user + assistant + 2 tool + user
		assert.equal(messages.length, 6);
		assert.equal(messages[0].role, 'system');
		assert.equal(messages[1].role, 'user');

		const assistant = messages[2];
		assert.equal(assistant.role, 'assistant');
		assert.equal(assistant.content, '我查到了。');
		const toolCalls = assistant.tool_calls as { id: string; type: string; function: { name: string; arguments: string } }[];
		assert.equal(toolCalls.length, 2);
		assert.equal(toolCalls[0].id, 'hist_1_0');
		assert.equal(toolCalls[0].type, 'function');
		assert.equal(toolCalls[0].function.name, 'web_search');
		assert.equal(toolCalls[0].function.arguments, '{"query":"AI"}');
		assert.equal(toolCalls[1].id, 'hist_1_1');
		assert.equal(toolCalls[1].function.name, 'read_page');
		// 缺省 args 补成 '{}'
		assert.equal(toolCalls[1].function.arguments, '{"url":"https://a.com"}');

		const tool0 = messages[3];
		assert.equal(tool0.role, 'tool');
		assert.equal(tool0.tool_call_id, 'hist_1_0');
		assert.deepEqual(JSON.parse(String(tool0.content)), { ok: true, summary: '命中 2 条', content: '{"items":[]}' });

		const tool1 = messages[4];
		assert.equal(tool1.role, 'tool');
		assert.equal(tool1.tool_call_id, 'hist_1_1');
		assert.deepEqual(JSON.parse(String(tool1.content)), { ok: true, summary: '读取成功', content: '' });

		assert.deepEqual(messages[5], { role: 'user', content: '继续' });
	});

	it('没有 toolTrace 的历史消息原样透传（无 tool_calls / tool 消息）', async () => {
		const requests: Record<string, unknown>[] = [];
		globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
			requests.push(JSON.parse(String(init.body)));
			return sseResponse([{ content: '好' }]);
		}) as typeof fetch;

		const history: HistoryMessage[] = [
			{ role: 'user', content: '你好' },
			{ role: 'assistant', content: '你好呀' },
			{ role: 'user', content: '在吗' },
		];
		await collect(
			runToolLoop({
				env: ENV,
				system: '你是助手',
				history,
				tools: [],
				maxIterations: 2,
			}),
		);
		const messages = requests[0].messages as Record<string, unknown>[];
		assert.deepEqual(messages.slice(1), history);
		assert.equal(messages.some((m) => m.role === 'tool'), false);
		assert.equal(messages.some((m) => 'tool_calls' in m), false);

		// 空 toolTrace 数组同样不展开
		const empty = expandHistory([{ role: 'assistant', content: 'x', toolTrace: [] }]);
		assert.deepEqual(empty.messages, [{ role: 'assistant', content: 'x' }]);
		assert.deepEqual(empty.toolMessages, []);
	});

	it('历史 tool 消息也纳入预算裁剪且截断后仍是合法 JSON', async () => {
		const requests: Record<string, unknown>[] = [];
		globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
			requests.push(JSON.parse(String(init.body)));
			return sseResponse([{ content: '好' }]);
		}) as typeof fetch;

		const big = JSON.stringify({ data: 'x'.repeat(6_000) });
		const history: HistoryMessage[] = [
			{ role: 'user', content: '读一下' },
			{
				role: 'assistant',
				content: '',
				toolTrace: [{ name: 'read_page', args: '{"url":"https://a.com"}', summary: '读取成功', ok: true, content: big }],
			},
			{ role: 'user', content: '继续' },
		];
		await collect(
			runToolLoop({
				env: ENV,
				system: '你是助手',
				history,
				tools: [],
				maxIterations: 2,
			}),
		);
		const messages = requests[0].messages as Record<string, unknown>[];
		const toolMsg = messages.find((m) => m.role === 'tool') as { content: string };
		const parsed = JSON.parse(toolMsg.content);
		// 外层 JSON 仍合法，带截断提示与 partial，长度不超 MAX_TOOL_RESULT_CHARS
		assert.equal(parsed.truncated, true);
		assert.equal(parsed.originalLength > 4_000, true);
		assert.equal(parsed.note, TRUNCATED_TOOL_NOTE);
		assert.equal(typeof parsed.partial, 'string');
		assert.ok(toolMsg.content.length <= 4_000);
	});

	it('历史消息下标从 0 算，toolTrace 的 id 用消息下标 + 调用下标', () => {
		const out = expandHistory([
			{ role: 'user', content: 'q' },
			{ role: 'assistant', content: 'a', toolTrace: [{ name: 't', args: '{}' }] },
		]);
		assert.equal(out.toolMessages.length, 1);
		assert.equal(out.toolMessages[0].index, 2);
		assert.equal(out.toolMessages[0].name, 't');
		const assistant = out.messages[1] as { tool_calls: { id: string }[] };
		assert.equal(assistant.tool_calls[0].id, 'hist_1_0');
	});
});

describe('applyToolBudget 的 JSON 安全截断', () => {
	it('单条超限：合法 JSON，带 truncated / originalLength / note / partial，且长度不超 cap', () => {
		const content = JSON.stringify({ items: Array.from({ length: 200 }, (_, i) => ({ i, text: `内容${i}` })) });
		const cap = 500;
		const out = truncateToolContent(content, cap);
		assert.ok(out.length <= cap, `长度 ${out.length} 超过 cap ${cap}`);
		const parsed = JSON.parse(out);
		assert.equal(parsed.truncated, true);
		assert.equal(parsed.originalLength, content.length);
		assert.equal(parsed.note, TRUNCATED_TOOL_NOTE);
		assert.equal(typeof parsed.partial, 'string');
		assert.ok(content.startsWith(parsed.partial));
		assert.ok(parsed.partial.length > 0);
	});

	it('单条未超限时原样返回', () => {
		const content = '{"ok":true}';
		assert.equal(truncateToolContent(content, 100), content);
	});

	it('含大量引号 / 换行的内容也不切出半截 JSON', () => {
		const content = JSON.stringify({ text: 'a"b\nc'.repeat(400) });
		const out = truncateToolContent(content, 300);
		assert.ok(out.length <= 300);
		const parsed = JSON.parse(out);
		assert.equal(parsed.truncated, true);
		assert.ok(content.startsWith(parsed.partial));
	});

	it('累计超限：最早整条替换为合法 JSON 省略提示，且不再重复替换', () => {
		const messages: { role: string; content: string }[] = [
			{ role: 'tool', content: JSON.stringify({ n: 1, text: 'a'.repeat(100) }) },
			{ role: 'tool', content: JSON.stringify({ n: 2, text: 'b'.repeat(100) }) },
			{ role: 'tool', content: JSON.stringify({ n: 3, text: 'c'.repeat(100) }) },
		];
		applyToolBudget(
			messages,
			[
				{ index: 0, cap: 4_000 },
				{ index: 1, cap: 4_000 },
				{ index: 2, cap: 4_000 },
			],
			350,
		);
		const omitted = JSON.parse(messages[0].content);
		assert.equal(omitted.omitted, true);
		assert.equal(omitted.note, OMITTED_TOOL_NOTE);
		// 第二条与第三条是合法 JSON（未被裸切）
		assert.equal(JSON.parse(messages[1].content).n, 2);
		assert.equal(JSON.parse(messages[2].content).n, 3);
	});

	it('单条截断与累计省略同时作用于历史与本轮的混合登记', () => {
		const messages: { role: string; content: string }[] = [
			{ role: 'tool', content: 'x'.repeat(500) },
			{ role: 'tool', content: 'y'.repeat(500) },
		];
		applyToolBudget(
			messages,
			[
				{ index: 0, cap: 300 },
				{ index: 1, cap: 300 },
			],
			400,
		);
		assert.ok(messages[0].content.length <= 400);
		const first = JSON.parse(messages[0].content);
		assert.equal(first.omitted, true);
		const second = JSON.parse(messages[1].content);
		assert.equal(second.truncated, true);
	});
});

describe('同轮多工具并行执行', () => {
	it('两个工具并发执行，tool_call 先于执行全部发出，结果按原顺序回灌', async () => {
		let active = 0;
		let maxActive = 0;
		let started = 0;
		const runOrder: string[] = [];
		const toolRun = (name: string) => async () => {
			started += 1;
			active += 1;
			maxActive = Math.max(maxActive, active);
			await new Promise((resolve) => setTimeout(resolve, 30));
			active -= 1;
			runOrder.push(name);
			return { summary: `done ${name}`, content: JSON.stringify({ name }) };
		};

		const requests: Record<string, unknown>[] = [];
		globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
			requests.push(JSON.parse(String(init.body)));
			if (requests.length === 1) {
				return sseResponse([
					{
						tool_calls: [
							toolCall('call-a', 'slow_a', { q: 1 }, 0),
							toolCall('call-b', 'slow_b', { q: 2 }, 1),
						],
					},
				]);
			}
			return sseResponse([{ content: '都完成了' }]);
		}) as typeof fetch;

		const tools: ToolDef[] = [
			{ name: 'slow_a', description: 'a', parameters: { type: 'object' }, run: toolRun('slow_a') },
			{ name: 'slow_b', description: 'b', parameters: { type: 'object' }, run: toolRun('slow_b') },
		];

		const events = await collect(
			runToolLoop({
				env: ENV,
				system: '你是助手',
				history: [{ role: 'user', content: '跑两个' }],
				tools,
				maxIterations: 3,
			}),
		);
		const parsed = events.flatMap((e) => (e.startsWith('data: ') && e.trim() !== 'data: [DONE]' ? [JSON.parse(e.slice(6))] : []));
		assert.equal(maxActive, 2, '两个工具应当并发执行');
		assert.equal(started, 2);

		// 两个 tool_call 事件都在任何 tool_result 之前
		const toolCallIdx = parsed.map((e, i) => (e.type === 'tool_call' ? i : -1)).filter((i) => i >= 0);
		const toolResultIdx = parsed.map((e, i) => (e.type === 'tool_result' ? i : -1)).filter((i) => i >= 0);
		assert.equal(toolCallIdx.length, 2);
		assert.equal(toolResultIdx.length, 2);
		assert.ok(Math.max(...toolCallIdx) < Math.min(...toolResultIdx));

		// tool_result 按原调用顺序发出
		const results = parsed.filter((e) => e.type === 'tool_result');
		assert.deepEqual(
			results.map((r) => r.id),
			['call-a', 'call-b'],
		);

		// 第二轮请求里的 tool 消息也按原顺序
		const messages = requests[1].messages as Record<string, unknown>[];
		const assistant = messages.find((m) => m.role === 'assistant') as { tool_calls: { id: string }[] };
		assert.deepEqual(
			assistant.tool_calls.map((c) => c.id),
			['call-a', 'call-b'],
		);
		const toolMsgs = messages.filter((m) => m.role === 'tool');
		assert.deepEqual(
			toolMsgs.map((m) => m.tool_call_id),
			['call-a', 'call-b'],
		);
	});

	it('一个工具失败只影响自己的结果，另一个照常成功', async () => {
		const requests: Record<string, unknown>[] = [];
		globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
			requests.push(JSON.parse(String(init.body)));
			if (requests.length === 1) {
				return sseResponse([
					{
						tool_calls: [
							toolCall('ok-1', 'good', {}, 0),
							toolCall('bad-1', 'bad', {}, 1),
						],
					},
				]);
			}
			return sseResponse([{ content: '好了' }]);
		}) as typeof fetch;
		const tools: ToolDef[] = [
			{ name: 'good', description: 'g', parameters: { type: 'object' }, run: () => ({ summary: '成功', content: '{"ok":1}' }) },
			{
				name: 'bad',
				description: 'b',
				parameters: { type: 'object' },
				run: () => {
					throw new Error('炸了');
				},
			},
		];
		const events = await collect(
			runToolLoop({
				env: ENV,
				system: 's',
				history: [{ role: 'user', content: 'q' }],
				tools,
				maxIterations: 3,
			}),
		);
		const output = events.join('');
		assert.match(output, /"type":"tool_result".*"id":"ok-1".*"ok":true/);
		assert.match(output, /"type":"tool_result".*"id":"bad-1".*"ok":false/);
	});
});

describe('重复调用检测（loop guard）', () => {
	it('规范化参数：键排序后相同即视为重复，数组顺序保持', () => {
		assert.equal(normalizeToolArgs('{"b":1,"a":2}'), normalizeToolArgs('{"a":2,"b":1}'));
		assert.notEqual(normalizeToolArgs('{"a":[1,2]}'), normalizeToolArgs('{"a":[2,1]}'));
		const guard = createToolCallGuard();
		const first = guard.claim('t', '{"b":1,"a":2}');
		assert.equal(first.duplicate, false);
		guard.remember(first.key, '第一次');
		const second = guard.claim('t', '{"a":2,"b":1}');
		assert.equal(second.duplicate, true);
		assert.equal(guard.summaryOf(second.key), '第一次');
		// 不同工具、不同参数不算重复
		assert.equal(guard.claim('u', '{"a":2,"b":1}').duplicate, false);
		assert.equal(guard.claim('t', '{"a":3}').duplicate, false);
	});

	it('duplicateCallResult 返回合法的协议 JSON', () => {
		const r = duplicateCallResult('命中 3 条');
		assert.equal(r.ok, false);
		assert.equal(r.summary, DUPLICATE_CALL_SUMMARY);
		const parsed = JSON.parse(r.content);
		assert.equal(parsed.error, 'duplicate_call');
		assert.equal(parsed.previousSummary, '命中 3 条');
		assert.match(parsed.hint, /不要原样重复/);
	});

	it('同一轮里重复调用只执行一次，第二次被拦，协议仍合法', async () => {
		let runs = 0;
		const requests: Record<string, unknown>[] = [];
		globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
			requests.push(JSON.parse(String(init.body)));
			if (requests.length === 1) {
				return sseResponse([
					{
						tool_calls: [
							toolCall('d-1', 'search', { q: 'AI', limit: 3 }, 0),
							toolCall('d-2', 'search', { limit: 3, q: 'AI' }, 1),
						],
					},
				]);
			}
			return sseResponse([{ content: '完成' }]);
		}) as typeof fetch;
		const tools: ToolDef[] = [
			{
				name: 'search',
				description: '搜',
				parameters: { type: 'object' },
				run: () => {
					runs += 1;
					return { summary: '命中 5 条', content: '{"items":[1,2,3,4,5]}' };
				},
			},
		];
		const collector: { text: string; parts?: unknown[] } = { text: '', parts: [] };
		const events = await collect(
			runToolLoop({
				env: ENV,
				system: 's',
				history: [{ role: 'user', content: 'q' }],
				tools,
				maxIterations: 3,
				collector: collector as never,
			}),
		);
		assert.equal(runs, 1, '重复的调用不应真正执行');
		const parsed = events.flatMap((e) => (e.startsWith('data: ') && e.trim() !== 'data: [DONE]' ? [JSON.parse(e.slice(6))] : []));
		const results = parsed.filter((e) => e.type === 'tool_result');
		assert.equal(results.length, 2);
		assert.equal(results[0].id, 'd-1');
		assert.equal(results[0].ok, true);
		assert.equal(results[0].summary, '命中 5 条');
		assert.equal(results[1].id, 'd-2');
		assert.equal(results[1].ok, false);
		assert.equal(results[1].summary, DUPLICATE_CALL_SUMMARY);
		const dupContent = JSON.parse(results[1].content);
		assert.equal(dupContent.error, 'duplicate_call');
		assert.equal(dupContent.previousSummary, '命中 5 条');

		// collector 两条都记了
		const parts = (collector.parts ?? []) as { kind: string; id?: string }[];
		assert.deepEqual(
			parts.filter((p) => p.kind === 'tool').map((p) => p.id),
			['d-1', 'd-2'],
		);

		// 第二轮请求：assistant 声明了两个 id，后面跟两条 tool 消息
		const messages = requests[1].messages as Record<string, unknown>[];
		const assistant = messages.filter((m) => m.role === 'assistant').at(-1) as { tool_calls: { id: string }[] };
		assert.deepEqual(
			assistant.tool_calls.map((c) => c.id),
			['d-1', 'd-2'],
		);
		const toolMsgs = messages.filter((m) => m.role === 'tool');
		assert.deepEqual(
			toolMsgs.map((m) => m.tool_call_id),
			['d-1', 'd-2'],
		);
		assert.equal(JSON.parse(String(toolMsgs[1].content)).error, 'duplicate_call');
	});

	it('跨轮重复同样被拦', async () => {
		let runs = 0;
		const requests: Record<string, unknown>[] = [];
		globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
			requests.push(JSON.parse(String(init.body)));
			if (requests.length === 1) {
				return sseResponse([{ tool_calls: [toolCall('r-1', 'search', { q: 'AI' }, 0)] }]);
			}
			if (requests.length === 2) {
				return sseResponse([{ tool_calls: [toolCall('r-2', 'search', { q: 'AI' }, 0)] }]);
			}
			return sseResponse([{ content: '完成' }]);
		}) as typeof fetch;
		const tools: ToolDef[] = [
			{
				name: 'search',
				description: '搜',
				parameters: { type: 'object' },
				run: () => {
					runs += 1;
					return { summary: '命中 1 条', content: '{"n":1}' };
				},
			},
		];
		const events = await collect(
			runToolLoop({
				env: ENV,
				system: 's',
				history: [{ role: 'user', content: 'q' }],
				tools,
				maxIterations: 4,
			}),
		);
		assert.equal(runs, 1);
		const parsed = events.flatMap((e) => (e.startsWith('data: ') && e.trim() !== 'data: [DONE]' ? [JSON.parse(e.slice(6))] : []));
		const results = parsed.filter((e) => e.type === 'tool_result');
		assert.equal(results.length, 2);
		assert.equal(results[1].summary, DUPLICATE_CALL_SUMMARY);
		assert.equal(JSON.parse(results[1].content).previousSummary, '命中 1 条');
	});
});

describe('system 轮次提示', () => {
	it('buildRoundHint 按轮次计算剩余可调用轮次', () => {
		assert.equal(remainingToolRounds(0, 3, true), 2);
		assert.equal(remainingToolRounds(1, 3, true), 1);
		assert.equal(remainingToolRounds(2, 3, false), 0);
		assert.equal(remainingToolRounds(2, 3, true), 1);
		assert.match(buildRoundHint(0, 3, true), /\[工具轮次：第 1 轮，剩余可调用工具的轮次：2\]/);
		assert.match(buildRoundHint(2, 3, false), /\[工具轮次：第 3 轮，剩余可调用工具的轮次：0\]/);
		assert.match(buildRoundHint(2, 3, false), /下一轮也不会再提供工具/);
		assert.match(buildRoundHint(1, 3, true), /下一轮将不再提供工具/);
	});

	it('每轮请求的 system 消息带正确轮次提示，且不改原始 system 内容', async () => {
		const requests: Record<string, unknown>[] = [];
		globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
			requests.push(JSON.parse(String(init.body)));
			if (requests.length === 1) {
				return sseResponse([{ tool_calls: [toolCall('c1', 'ping', {}, 0)] }]);
			}
			return sseResponse([{ content: '最终回答' }]);
		}) as typeof fetch;
		const tools: ToolDef[] = [
			{ name: 'ping', description: 'p', parameters: { type: 'object' }, run: () => ({ summary: 'pong', content: '{}' }) },
		];
		const system = '你是站内助手。';
		await collect(
			runToolLoop({
				env: ENV,
				system,
				history: [{ role: 'user', content: 'q' }],
				tools,
				maxIterations: 3,
			}),
		);
		assert.equal(requests.length, 2);
		const first = (requests[0].messages as { role: string; content: string }[])[0];
		const second = (requests[1].messages as { role: string; content: string }[])[0];
		assert.equal(first.role, 'system');
		assert.ok(first.content.startsWith(system));
		assert.match(first.content, /\[工具轮次：第 1 轮，剩余可调用工具的轮次：2\]/);
		assert.ok(second.content.startsWith(system));
		assert.match(second.content, /\[工具轮次：第 2 轮，剩余可调用工具的轮次：1\]/);
		// 不越拼越长：只出现一次提示
		assert.equal(second.content.split('[工具轮次：').length - 1, 1);
	});

	it('收尾轮明确告诉模型下一轮不再提供工具，usage 统计不受影响', async () => {
		const requests: Record<string, unknown>[] = [];
		globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
			requests.push(JSON.parse(String(init.body)));
			if (requests.length === 1) {
				return sseResponse([{ content: '直接回答' }], { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 });
			}
			return sseResponse([{ content: '收尾' }], { prompt_tokens: 20, completion_tokens: 7, total_tokens: 27 });
		}) as typeof fetch;

		// maxIterations=2：第 1 轮允许工具（剩余 1 轮），第 2 轮即为收尾轮
		const events = await collect(
			runToolLoop({
				env: ENV,
				system: 'sys',
				history: [{ role: 'user', content: 'q' }],
				tools: [{ name: 't', description: 't', parameters: { type: 'object' }, run: () => ({ summary: '', content: '' }) }],
				maxIterations: 2,
			}),
		);
		assert.equal(requests.length, 1);
		const sys = (requests[0].messages as { content: string }[])[0].content;
		assert.match(sys, /\[工具轮次：第 1 轮，剩余可调用工具的轮次：1\]/);
		const usageEvent = JSON.parse(events.find((e) => e.includes('"type":"usage"'))!.slice(6));
		assert.equal(usageEvent.input_tokens, 10);
		assert.equal(usageEvent.output_tokens, 5);
		assert.equal(usageEvent.total_tokens, 15);
	});
});

describe('上游网关重试退避', () => {
	it('仅 429 / 5xx 可重试，4xx 不重试', () => {
		assert.equal(isRetryableStatus(429), true);
		assert.equal(isRetryableStatus(500), true);
		assert.equal(isRetryableStatus(503), true);
		assert.equal(isRetryableStatus(400), false);
		assert.equal(isRetryableStatus(401), false);
		assert.equal(isRetryableStatus(402), false);
		assert.equal(isRetryableStatus(404), false);
		assert.equal(isRetryableStatus(422), false);
		assert.deepEqual(DEFAULT_RETRY_DELAYS, [400, 1_200]);
	});

	it('500 → 503 → 200：重试两次，按 400ms / 1200ms 退避', async () => {
		const delays: number[] = [];
		let calls = 0;
		const resp = await fetchWithRetry(
			'https://gateway.example/v1/chat/completions',
			{ method: 'POST' },
			{
				fetchImpl: (async () => {
					calls += 1;
					if (calls === 1) return new Response('boom', { status: 500 });
					if (calls === 2) return new Response('unavailable', { status: 503 });
					return new Response('ok', { status: 200 });
				}) as typeof fetch,
				sleep: async (ms) => {
					delays.push(ms);
				},
			},
		);
		assert.equal(resp.status, 200);
		assert.equal(calls, 3);
		assert.deepEqual(delays, [400, 1_200]);
	});

	it('4xx 不重试（视觉拒绝走下层的降级分支）', async () => {
		let calls = 0;
		const delays: number[] = [];
		const resp = await fetchWithRetry(
			'https://gateway.example/v1/chat/completions',
			{ method: 'POST' },
			{
				fetchImpl: (async () => {
					calls += 1;
					return new Response('bad request: image_url', { status: 400 });
				}) as typeof fetch,
				sleep: async (ms) => {
					delays.push(ms);
				},
			},
		);
		assert.equal(resp.status, 400);
		assert.equal(calls, 1);
		assert.deepEqual(delays, []);
	});

	it('网络异常重试，用尽后抛出最后一次错误', async () => {
		let calls = 0;
		const delays: number[] = [];
		await assert.rejects(
			fetchWithRetry(
				'https://gateway.example/v1/chat/completions',
				{ method: 'POST' },
				{
					fetchImpl: (async () => {
						calls += 1;
						throw new Error(`network down ${calls}`);
					}) as typeof fetch,
					sleep: async (ms) => {
						delays.push(ms);
					},
				},
			),
			/network down 3/,
		);
		assert.equal(calls, 3);
		assert.deepEqual(delays, [400, 1_200]);
	});

	it('AbortError 不重试', async () => {
		let calls = 0;
		const abortErr = new Error('aborted');
		abortErr.name = 'AbortError';
		await assert.rejects(
			fetchWithRetry(
				'https://gateway.example/v1/chat/completions',
				{ method: 'POST' },
				{
					fetchImpl: (async () => {
						calls += 1;
						throw abortErr;
					}) as typeof fetch,
					sleep: async () => {
						throw new Error('should not sleep');
					},
				},
			),
			/aborted/,
		);
		assert.equal(calls, 1);
	});

	it('等待期间被 abort：立刻中断，不发下一次请求', async () => {
		let calls = 0;
		const ctl = new AbortController();
		await assert.rejects(
			fetchWithRetry(
				'https://gateway.example/v1/chat/completions',
				{ method: 'POST' },
				{
					signal: ctl.signal,
					fetchImpl: (async () => {
						calls += 1;
						return new Response('boom', { status: 503 });
					}) as typeof fetch,
					sleep: async (_ms, signal) => {
						ctl.abort();
						assert.equal(signal?.aborted, true);
						const err = new Error('aborted');
						err.name = 'AbortError';
						throw err;
					},
				},
			),
			(err: Error) => err.name === 'AbortError',
		);
		assert.equal(calls, 1);
	});

	it('runToolLoop 集成：先 500 后 200 自动恢复，不产生 error_message', async () => {
		let calls = 0;
		const requests: Record<string, unknown>[] = [];
		globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
			calls += 1;
			if (calls === 1) return new Response('upstream error', { status: 500 });
			requests.push(JSON.parse(String(init.body)));
			return sseResponse([{ content: '恢复成功' }]);
		}) as typeof fetch;
		const events = await collect(
			runToolLoop({
				env: ENV,
				system: 's',
				history: [{ role: 'user', content: 'hi' }],
				tools: [],
				maxIterations: 2,
			}),
		);
		const output = events.join('');
		assert.match(output, /恢复成功/);
		assert.doesNotMatch(output, /error_message/);
		assert.equal(calls, 2);
		assert.equal(requests.length, 1);
	});

	it('runToolLoop 集成：abort 后不发 error_message 也不重试', async () => {
		let calls = 0;
		const ctl = new AbortController();
		globalThis.fetch = (async () => {
			calls += 1;
			const err = new Error('aborted by user');
			err.name = 'AbortError';
			throw err;
		}) as typeof fetch;
		ctl.abort();
		const events = await collect(
			runToolLoop({
				env: ENV,
				system: 's',
				history: [{ role: 'user', content: 'hi' }],
				tools: [],
				maxIterations: 2,
				signal: ctl.signal,
			}),
		);
		assert.equal(calls, 0);
		assert.doesNotMatch(events.join(''), /error_message/);
	});
});
