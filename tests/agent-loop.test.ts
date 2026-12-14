import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { describe, it } from 'node:test';
import type { ToolDef } from '../agents/_agent-loop.ts';

registerHooks({
	resolve(specifier, context, nextResolve) {
		if (context.parentURL?.includes('/agents/') && specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
			return nextResolve(`${specifier}.ts`, context);
		}
		return nextResolve(specifier, context);
	},
});

const { runToolLoop } = await import('../agents/_agent-loop.ts');

function sseChunk(delta: Record<string, unknown>, finishReason: string | null = null): string {
	return `data: ${JSON.stringify({ choices: [{ delta, finish_reason: finishReason }] })}\n\n`;
}

function toolCall(id: string, name: string, args: Record<string, unknown>): Record<string, unknown> {
	return { index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } };
}

describe('runToolLoop', () => {
	it('工具次数耗尽后仍要求模型基于已有结果给出最终回答', async () => {
		const requests: Record<string, unknown>[] = [];
		const responses = [
			[{ tool_calls: [toolCall('search-1', 'web_search', { query: 'AI 新闻' })] }],
			[{ tool_calls: [toolCall('read-1', 'read_page', { url: 'https://example.com/1' })] }],
			[{ tool_calls: [toolCall('read-2', 'read_page', { url: 'https://example.com/2' })] }],
			[{ content: '根据已经检索到的信息，这里是最终回答。' }],
		];
		globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
			requests.push(JSON.parse(String(init.body)));
			const deltas = responses.shift();
			assert.ok(deltas, '模型请求次数超出预期');
			return new Response(deltas.map((delta, index) => sseChunk(delta, index === deltas.length - 1 ? 'stop' : null)).join('') + 'data: [DONE]\n\n');
		}) as typeof fetch;

		const tools: ToolDef[] = [
			{
				name: 'web_search',
				description: '搜索',
				parameters: { type: 'object', properties: {} },
				run: () => ({ summary: '命中 1 条', content: JSON.stringify({ title: 'AI 新闻', url: 'https://example.com/1' }) }),
			},
			{
				name: 'read_page',
				description: '读网页',
				parameters: { type: 'object', properties: {} },
				run: ({ url }) => ({ summary: '读取成功', content: JSON.stringify({ url, text: '网页正文' }) }),
			},
		];
		const events: string[] = [];
		for await (const event of runToolLoop({
			env: { apiKey: 'test', baseUrl: 'https://gateway.example/v1' },
			system: '你是助手',
			history: [{ role: 'user', content: '最近有什么 AI 新闻？' }],
			tools,
			maxIterations: 2,
		})) {
			events.push(event);
		}
		const output = events.join('');
		assert.match(output, /tool budget exhausted/);
		assert.match(output, /这里是最终回答/);
		assert.equal(requests.length, 4);
		for (const request of requests.slice(2)) {
			assert.equal(request.tools, undefined, '超限后的收尾请求不能再带工具');
		}
	});

	it('收尾请求仍无视工具限制时给出兜底回答而不是静默结束', async () => {
		const requests: Record<string, unknown>[] = [];
		globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
			requests.push(JSON.parse(String(init.body)));
			const id = `read-${requests.length}`;
			const delta = { tool_calls: [toolCall(id, 'read_page', { url: `https://example.com/${requests.length}` })] };
			return new Response(sseChunk(delta, 'stop') + 'data: [DONE]\n\n');
		}) as typeof fetch;

		const events: string[] = [];
		for await (const event of runToolLoop({
			env: { apiKey: 'test', baseUrl: 'https://gateway.example/v1' },
			system: '你是助手',
			history: [{ role: 'user', content: '最近有什么 AI 新闻？' }],
			tools: [],
			maxIterations: 2,
		})) {
			events.push(event);
		}
		const output = events.join('');
		assert.match(output, /没能生成完整回答/);
		assert.equal(requests.length, 4);
		for (const request of requests.slice(2)) {
			assert.equal(request.tools, undefined);
		}
	});
});
