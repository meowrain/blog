import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { describe, it } from 'node:test';

// _prompt.ts 按 agents/ 的惯例用无扩展名 import 引 src/utils/chat-persona-core，
// Node 的 ESM 解析器默认不认 .ts，这里跟 agent-loop.test.ts 一样补一次解析。
registerHooks({
	resolve(
		specifier: string,
		context: { parentURL?: string },
		nextResolve: (specifier: string, context: unknown) => unknown,
	) {
		if (
			context.parentURL?.includes('/agents/') &&
			specifier.startsWith('.') &&
			!/\.[a-z]+$/i.test(specifier)
		) {
			return nextResolve(`${specifier}.ts`, context);
		}
		return nextResolve(specifier, context);
	},
});

const { buildSystemPrompt, webToolsSection, articleSection } = await import(
	'../agents/assistant/_prompt.ts'
);

const persona = { persona: 'default', customPrompt: '' } as const;
const fixedNow = new Date('2026-12-19T08:00:00.000Z');
const article = { slug: 'Java/JUC/JUC-synchronized', title: 'JUC 锁' };

describe('assistant prompt sections', () => {
	it('联网开启时工具说明包含联网与站内工具', () => {
		const on = webToolsSection(true);
		assert.match(on, /web_search/);
		assert.match(on, /read_page/);
		assert.match(on, /search/);
		assert.match(on, /read_notes/);
		assert.doesNotMatch(on, /没有联网能力/);
	});

	it('联网关闭时明确禁用联网工具，仍允许站内 search', () => {
		const off = webToolsSection(false);
		assert.match(off, /没有联网能力/);
		assert.match(off, /不要调用它们/);
		assert.match(off, /站内找文章仍然可以用 search/);
		assert.doesNotMatch(off, /你可以联网/);
	});

	it('文章上下文按是否在文章页切换', () => {
		const withArticle = articleSection(article);
		assert.match(withArticle, /访客现在正在阅读/);
		assert.match(withArticle, /JUC 锁/);
		assert.match(withArticle, /\/posts\/Java\/JUC\/JUC-synchronized\//);
		const none = articleSection(null);
		assert.match(none, /不在文章页/);
	});
});

describe('buildSystemPrompt', () => {
	it('包含全部原有规则段落且以人格提示收尾', () => {
		const system = buildSystemPrompt(
			'https://blog.example',
			true,
			persona,
			null,
			fixedNow,
		);
		for (const phrase of [
			'你是博主 MeowRain 这个技术博客上的 AI 助手',
			'你可以联网，用这些工具',
			'学习助手',
			'read_article',
			'电台规则',
			'anime_search',
			'工具调用只能走工具通道',
			'当前时间：2026-12-19',
			'站内地址：https://blog.example',
			'访客现在不在文章页',
			'访客人格设置只影响你的表达方式',
		]) {
			assert.ok(system.includes(phrase), `缺少：${phrase}`);
		}
		// 人格段在最后
		const lines = system.split('\n');
		assert.match(lines[lines.length - 1], /与前面的规则冲突/);
	});

	it('联网关闭时替换为禁联网段落，其余结构不变', () => {
		const system = buildSystemPrompt(
			'https://blog.example',
			false,
			persona,
			article,
			fixedNow,
		);
		assert.match(system, /没有联网能力/);
		assert.doesNotMatch(system, /你可以联网，用这些工具/);
		assert.match(system, /访客现在正在阅读/);
		assert.match(system, /JUC 锁/);
	});

	it('自定义人格与提示词原样附在末尾', () => {
		const system = buildSystemPrompt(
			'https://blog.example',
			true,
			{ persona: 'catgirl', customPrompt: '请叫我主人' },
			null,
			fixedNow,
		);
		assert.match(system, /当前人格：猫娘/);
		assert.match(system, /访客自定义提示词/);
		assert.match(system, /请叫我主人/);
	});
});
