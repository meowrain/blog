import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	MAX_TRACE_ENTRIES,
	TRACE_ARGS_MAX,
	TRACE_CONTENT_MAX,
	TRACE_SUMMARY_MAX,
	TRACE_TOTAL_MAX,
	TURN_OVERHEAD_TOKENS,
	type HistoryToolTrace,
	type RoundLike,
	estimateHistoryTurnTokens,
	groupHistoryRounds,
	resolveTokenBudget,
	sanitizeToolTrace,
	selectHistoryRounds,
	selectHistoryWithinBudget,
	traceChars,
} from '../agents/assistant/_history.ts';

const chars = (n: number, pad = 'x') => pad.repeat(n);

type Turn = RoundLike & { id: string };

function turn(id: string, role: 'user' | 'assistant'): Turn {
	return { id, role };
}

const cost10 = (t: Turn) => (t.id.startsWith('big') ? 100 : 10);

describe('sanitizeToolTrace', () => {
	it('非数组一律当没有', () => {
		assert.deepEqual(sanitizeToolTrace(undefined), []);
		assert.deepEqual(sanitizeToolTrace(null), []);
		assert.deepEqual(sanitizeToolTrace('tool'), []);
		assert.deepEqual(sanitizeToolTrace({ name: 'web_search' }), []);
	});

	it('保序保留合法项，丢弃非法项', () => {
		const out = sanitizeToolTrace([
			null,
			'string',
			[],
			{ name: 123 },
			{ name: '   ' },
			{ args: 'no name' },
			{
				name: ' web_search ',
				args: '{"query":"x"}',
				summary: '命中 2 条',
				ok: true,
				content: '{"results":[]}',
			},
			{ name: 'read_page', ok: 'yes' },
		]);
		assert.deepEqual(out, [
			{
				name: 'web_search',
				args: '{"query":"x"}',
				summary: '命中 2 条',
				ok: true,
				content: '{"results":[]}',
			},
			{ name: 'read_page' },
		]);
	});

	it('字段长度受限，截断后不超过上限', () => {
		const [trace] = sanitizeToolTrace([
			{
				name: 'web_search',
				args: chars(TRACE_ARGS_MAX + 500),
				summary: chars(TRACE_SUMMARY_MAX + 100),
				content: chars(TRACE_CONTENT_MAX + 2000),
			},
		]);
		assert.equal(trace.args?.length, TRACE_ARGS_MAX);
		assert.equal(trace.summary?.length, TRACE_SUMMARY_MAX);
		assert.equal(trace.content?.length, TRACE_CONTENT_MAX);
		assert.ok(trace.args?.endsWith('（已截断）'));
	});

	it('数字 / 布尔转为字符串，对象 / 数组忽略该字段', () => {
		const [trace] = sanitizeToolTrace([
			{
				name: 'radio_tracks',
				args: { query: 'x' },
				summary: 42,
				content: ['a'],
				ok: false,
			},
		]);
		assert.deepEqual(trace, { name: 'radio_tracks', summary: '42', ok: false });
	});

	it(`超过 ${MAX_TRACE_ENTRIES} 条时保留最新的`, () => {
		const raw = Array.from({ length: MAX_TRACE_ENTRIES + 3 }, (_, i) => ({
			name: `t${i}`,
		}));
		const out = sanitizeToolTrace(raw);
		assert.equal(out.length, MAX_TRACE_ENTRIES);
		assert.equal(out[0].name, 't3');
		assert.equal(out[out.length - 1].name, `t${MAX_TRACE_ENTRIES + 2}`);
	});

	it(`整轮超过 ${TRACE_TOTAL_MAX} 字符时从最旧的开始丢`, () => {
		const entry = (name: string) => ({
			name,
			content: chars(TRACE_CONTENT_MAX, 'a'),
		});
		const out = sanitizeToolTrace([
			entry('old1'),
			entry('old2'),
			entry('new1'),
			entry('new2'),
			entry('new3'),
		]);
		const total = out.reduce((sum, t) => sum + traceChars(t), 0);
		assert.ok(total <= TRACE_TOTAL_MAX);
		// 5 条每条 ≈1500 字符：丢 1 条还剩 4 条仍超 6000，必须丢到最新 3 条才进预算
		assert.equal(out.length, 3);
		assert.equal(out[0].name, 'new1');
		assert.equal(out[out.length - 1].name, 'new3');
	});

	it('清洗后仍满足单条与整轮的双重上限', () => {
		const raw = Array.from({ length: 12 }, (_, i) => ({
			name: `tool_${i}`,
			args: chars(TRACE_ARGS_MAX),
			summary: chars(TRACE_SUMMARY_MAX),
			content: chars(TRACE_CONTENT_MAX),
		}));
		const out = sanitizeToolTrace(raw);
		assert.ok(out.length >= 1 && out.length <= MAX_TRACE_ENTRIES);
		assert.ok(
			out.reduce((sum, t) => sum + traceChars(t), 0) <= TRACE_TOTAL_MAX,
		);
		// 保留的一定是最新那条
		assert.equal(out[out.length - 1].name, 'tool_11');
	});
});

describe('estimateHistoryTurnTokens', () => {
	const lengthEstimate = (text: string) => text.length;

	it('无 trace 时只算正文加固定开销', () => {
		assert.equal(
			estimateHistoryTurnTokens('你好', undefined, lengthEstimate),
			2 + TURN_OVERHEAD_TOKENS,
		);
		assert.equal(
			estimateHistoryTurnTokens('你好', [], lengthEstimate),
			2 + TURN_OVERHEAD_TOKENS,
		);
	});

	it('toolTrace 成本计入估算', () => {
		const trace: HistoryToolTrace[] = [
			{ name: 'web_search', args: '{}', content: 'ok' },
		];
		const base = estimateHistoryTurnTokens('答', undefined, lengthEstimate);
		const withTrace = estimateHistoryTurnTokens('答', trace, lengthEstimate);
		assert.ok(withTrace > base);
		assert.equal(withTrace, base + JSON.stringify(trace).length);
	});
});

describe('groupHistoryRounds', () => {
	it('按 user 开轮，紧随的 assistant 并入该轮', () => {
		const rounds = groupHistoryRounds([
			turn('u1', 'user'),
			turn('a1', 'assistant'),
			turn('u2', 'user'),
			turn('a2', 'assistant'),
		]);
		assert.deepEqual(
			rounds.map((r) => r.map((t) => t.id)),
			[
				['u1', 'a1'],
				['u2', 'a2'],
			],
		);
	});

	it('开头的孤立 assistant 不进任何轮次', () => {
		const rounds = groupHistoryRounds([
			turn('orphan1', 'assistant'),
			turn('orphan2', 'assistant'),
			turn('u1', 'user'),
			turn('a1', 'assistant'),
		]);
		assert.deepEqual(
			rounds.map((r) => r.map((t) => t.id)),
			[['u1', 'a1']],
		);
	});

	it('末尾只有 user 的轮次也成轮', () => {
		const rounds = groupHistoryRounds([
			turn('u1', 'user'),
			turn('a1', 'assistant'),
			turn('u2', 'user'),
		]);
		assert.deepEqual(
			rounds.map((r) => r.map((t) => t.id)),
			[['u1', 'a1'], ['u2']],
		);
	});
});

describe('selectHistoryWithinBudget', () => {
	// 预算 100，历史预算 20 → 可用 80；system 已用 10 → 剩 70，每轮 20
	const opts = { contextTokens: 100, maxHistoryTokens: 20, systemTokens: 10 };

	it('整轮为原子：放不下的轮次整轮丢，不拆成半个', () => {
		const rounds = [
			[turn('u1', 'user'), turn('a1', 'assistant')],
			[turn('u2', 'user'), turn('a2', 'assistant')],
			[turn('u3', 'user'), turn('a3', 'assistant')],
		];
		// limit = 80 - 20 = 60；system 已用 10；每轮 20 → 只放得下最新两轮
		const kept = selectHistoryWithinBudget(rounds, cost10, {
			contextTokens: 80,
			maxHistoryTokens: 20,
			systemTokens: 10,
		});
		assert.deepEqual(
			kept.map((t) => t.id),
			['u2', 'a2', 'u3', 'a3'],
		);
	});

	it('预算只够 user 不够 assistant 时整轮丢弃，不留孤立 user / assistant', () => {
		// 中间轮 user 便宜（10）但 assistant 很贵（100）：只留 user 会变成半轮，所以整轮丢；
		// 最新一轮永远保留，前面那轮在中间轮放不下时也不再往前捞。
		const rounds = [
			[turn('u1', 'user'), turn('a1', 'assistant')],
			[turn('u2', 'user'), turn('bigA2', 'assistant')],
			[turn('u3', 'user'), turn('a3', 'assistant')],
		];
		const kept = selectHistoryWithinBudget(rounds, cost10, opts);
		assert.deepEqual(
			kept.map((t) => t.id),
			['u3', 'a3'],
		);
	});

	it('至少保留最新一轮，即使它单独就超出预算', () => {
		const rounds = [
			[turn('u1', 'user'), turn('a1', 'assistant')],
			[turn('bigU2', 'user'), turn('bigA2', 'assistant')],
		];
		const kept = selectHistoryWithinBudget(rounds, cost10, opts);
		assert.deepEqual(
			kept.map((t) => t.id),
			['bigU2', 'bigA2'],
		);
	});

	it('空轮次列表返回空', () => {
		assert.deepEqual(selectHistoryWithinBudget([], cost10, opts), []);
	});
});

describe('selectHistoryRounds', () => {
	it('开头的孤立 assistant 被丢弃，完整轮次按预算保留', () => {
		const kept = selectHistoryRounds(
			[
				turn('orphan', 'assistant'),
				turn('bigU1', 'user'),
				turn('a1', 'assistant'),
				turn('u2', 'user'),
				turn('a2', 'assistant'),
			],
			cost10,
			{ contextTokens: 100, maxHistoryTokens: 20, systemTokens: 10 },
		);
		assert.deepEqual(
			kept.map((t) => t.id),
			['u2', 'a2'],
		);
	});

	it('预算充足时完整保留（含末尾单独 user）', () => {
		const kept = selectHistoryRounds(
			[turn('u1', 'user'), turn('a1', 'assistant'), turn('u2', 'user')],
			cost10,
			{ contextTokens: 1000, maxHistoryTokens: 20, systemTokens: 10 },
		);
		assert.deepEqual(
			kept.map((t) => t.id),
			['u1', 'a1', 'u2'],
		);
	});
});

describe('resolveTokenBudget', () => {
	it('未配置或非法值回落默认值', () => {
		assert.equal(
			resolveTokenBudget(undefined, 64_000, { min: 8_000, max: 1_000_000 }),
			64_000,
		);
		assert.equal(
			resolveTokenBudget('', 64_000, { min: 8_000, max: 1_000_000 }),
			64_000,
		);
		assert.equal(
			resolveTokenBudget('abc', 64_000, { min: 8_000, max: 1_000_000 }),
			64_000,
		);
		assert.equal(
			resolveTokenBudget(Number.NaN, 64_000, { min: 8_000, max: 1_000_000 }),
			64_000,
		);
		assert.equal(
			resolveTokenBudget(Number.POSITIVE_INFINITY, 64_000, {
				min: 8_000,
				max: 1_000_000,
			}),
			64_000,
		);
	});

	it('合法数字向下取整并夹到范围内', () => {
		assert.equal(
			resolveTokenBudget('128000', 64_000, { min: 8_000, max: 1_000_000 }),
			128_000,
		);
		assert.equal(
			resolveTokenBudget(128_000.9, 64_000, { min: 8_000, max: 1_000_000 }),
			128_000,
		);
		assert.equal(
			resolveTokenBudget(1, 64_000, { min: 8_000, max: 1_000_000 }),
			8_000,
		);
		assert.equal(
			resolveTokenBudget(9_999_999, 64_000, { min: 8_000, max: 1_000_000 }),
			1_000_000,
		);
		assert.equal(
			resolveTokenBudget(0, 8_000, { min: 1_000, max: 32_000 }),
			1_000,
		);
	});
});
