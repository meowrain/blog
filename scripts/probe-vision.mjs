#!/usr/bin/env node
/**
 * 手动探测：当前 gateway 模型到底支不支持读图？
 *
 * 不进 CI —— 要真实打一次上游、要花钱，而且结论取决于你配的那个模型。
 * 用法（在仓库根目录）：
 *
 *   LLM_API_KEY=... LLM_BASE_URL=... node scripts/probe-vision.mjs
 *   # 也可以先 export，或者把这三个写进 .env 再用 dotenv 之外的任意方式注入
 *
 * 变量名与 agents/_model.ts 一致：先读自定义 LLM_*，没配才回落到平台注入的 AI_GATEWAY_*。
 * （平台会自动注入 AI_GATEWAY_BASE_URL 指向内置网关，想测自建网关就写 LLM_*。）
 *
 * 可选：
 *   LLM_MODEL=xxx   测哪个模型，默认 @makers/deepseek-v4-flash
 *
 * 退出码：0 = 模型能读图；1 = 不能（代码仍可用：上游说不支持时压回纯文本 + 链接，
 * 不会白屏）。
 */

const TIMEOUT_MS = 30_000;

// 16×16 的纯红 PNG，够模型「看见」东西，又不浪费 token
const PNG_BASE64 =
	'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAJUlEQVR42mP8z8BQz0AEYBxVSF+FjP9BxH8G4gDjqEL6KwQAgKUJAcRkBzsAAAAASUVORK5CYII=';

function chatUrl(baseUrl) {
	return `${String(baseUrl).replace(/\/+$/, '')}/chat/completions`;
}

async function probe(model, env) {
	const body = {
		model,
		temperature: 0,
		max_tokens: 32,
		messages: [
			{
				role: 'user',
				content: [
					{ type: 'text', text: '这张图是什么颜色？只回答颜色。' },
					{ type: 'image_url', image_url: { url: `data:image/png;base64,${PNG_BASE64}` } },
				],
			},
		],
	};

	const ctl = new AbortController();
	const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
	try {
		const resp = await fetch(chatUrl(env.baseUrl), {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.apiKey}` },
			body: JSON.stringify(body),
			signal: ctl.signal,
		});
		const text = await resp.text();
		if (!resp.ok) {
			return { model, ok: false, detail: `HTTP ${resp.status}: ${text.slice(0, 240)}` };
		}
		let answer = '';
		try {
			const json = JSON.parse(text);
			answer = String(json?.choices?.[0]?.message?.content ?? '').trim();
		} catch {
			answer = text.slice(0, 200);
		}
		return { model, ok: true, detail: answer || '(空回答)' };
	} catch (e) {
		return { model, ok: false, detail: (e && e.message) || String(e) };
	} finally {
		clearTimeout(timer);
	}
}

/** 先读自定义 LLM_*，没配再回落 AI_GATEWAY_*（与 agents/_model.ts 顺序一致） */
function pickEnv(keys) {
	for (const key of keys) {
		const value = process.env[key]?.trim();
		if (value) return value;
	}
	return undefined;
}

async function main() {
	const apiKey = pickEnv(['LLM_API_KEY', 'AI_GATEWAY_API_KEY']);
	const baseUrl = pickEnv(['LLM_BASE_URL', 'AI_GATEWAY_BASE_URL']);
	if (!apiKey || !baseUrl) {
		console.error('缺少 LLM_API_KEY / LLM_BASE_URL（或回落的 AI_GATEWAY_API_KEY / AI_GATEWAY_BASE_URL）。');
		process.exit(1);
	}

	const models = [pickEnv(['LLM_MODEL', 'AI_GATEWAY_MODEL']) || '@makers/deepseek-v4-flash'];

	let anyOk = false;
	for (const model of models) {
		process.stdout.write(`→ ${model} … `);
		const result = await probe(model, { apiKey, baseUrl });
		console.log(result.ok ? '✅ 能读图' : '❌ 不支持');
		console.log(`  ${result.detail}`);
		if (result.ok) anyOk = true;
	}

	if (!anyOk) {
		console.log(
			'\n结论：这个模型没法直接读图。代码仍然可用（纯文本 + 图片链接 + notice 提示），' +
				'换一个支持图片的模型到 LLM_MODEL 即可。',
		);
	}
	process.exit(anyOk ? 0 : 1);
}

main().catch((e) => {
	console.error(e);
	process.exit(1);
});
