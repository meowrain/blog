// 本文件只做 env → 网关参数映射，刻意不引任何第三方包：
// 线上的 agent 运行时对外部依赖做过裁剪（构建日志里 "Dependency sync ... missing=15"），
// 一旦这里有 import 解析不到，整个 agent bundle 会在加载期崩掉、所有 agents/ 路由一起 500。
const DEFAULT_MODEL_NAME = '@makers/deepseek-v4-flash';

/**
 * 网关参数优先读自定义变量（LLM_*），再回落到平台自动注入的 AI_GATEWAY_*。
 *
 * EdgeOne Makers 会给每个 agent 注入 AI_GATEWAY_BASE_URL / AI_GATEWAY_API_KEY，
 * 指向平台内置网关。想让站点走自建聚合网关时，同名变量会被平台值覆盖或与之混淆，
 * 所以自定义地址一律写 LLM_*：只要 LLM_BASE_URL 存在就用它，没配才用平台的。
 */
const BASE_URL_KEYS = ['LLM_BASE_URL', 'AI_GATEWAY_BASE_URL'] as const;
const API_KEY_KEYS = ['LLM_API_KEY', 'AI_GATEWAY_API_KEY'] as const;
const MODEL_KEYS = ['LLM_MODEL', 'AI_GATEWAY_MODEL'] as const;

type EnvSource = Record<string, string | undefined>;

function pickEnv(source: EnvSource, keys: readonly string[]): string | undefined {
	for (const key of keys) {
		const value = source[key]?.trim();
		if (value) return value;
	}
	return undefined;
}

/** 解析后的网关配置。字段名与具体变量名解耦，调用方不用关心用的是哪一组。 */
export interface AgentEnv {
	apiKey: string;
	baseUrl: string;
	model?: string;
}

export function getAgentEnv(contextEnv: EnvSource | undefined): AgentEnv {
	const source = contextEnv ?? {};
	const apiKey = pickEnv(source, API_KEY_KEYS);
	const baseUrl = pickEnv(source, BASE_URL_KEYS);
	const missing: string[] = [];
	if (!apiKey) missing.push(`${API_KEY_KEYS[0]} / ${API_KEY_KEYS[1]}`);
	if (!baseUrl) missing.push(`${BASE_URL_KEYS[0]} / ${BASE_URL_KEYS[1]}`);
	if (missing.length) throw new Error(`Missing environment variables: ${missing.join(', ')}`);
	const model = pickEnv(source, MODEL_KEYS);
	return {
		apiKey: apiKey!,
		baseUrl: baseUrl!,
		...(model ? { model } : {}),
	};
}

export function modelName(env: AgentEnv): string {
	return env.model?.trim() || DEFAULT_MODEL_NAME;
}

// baseURL 通常已经带 /v1，但两种写法都容错
export function chatCompletionsUrl(env: AgentEnv): string {
	return `${env.baseUrl.replace(/\/+$/, '')}/chat/completions`;
}
