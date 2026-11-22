import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { chatCompletionsUrl, getAgentEnv, modelName } from "../agents/_model.ts";

describe("getAgentEnv", () => {
	it("优先读自定义 LLM_BASE_URL / LLM_API_KEY，忽略平台注入的 AI_GATEWAY_*", () => {
		const env = getAgentEnv({
			LLM_BASE_URL: "https://my-gateway/v1",
			LLM_API_KEY: "sk-mine",
			LLM_MODEL: "my-model",
			AI_GATEWAY_BASE_URL: "https://ai-gateway.edgeone.link/v1",
			AI_GATEWAY_API_KEY: "makers-key",
			AI_GATEWAY_MODEL: "@makers/deepseek-v4-flash",
		});
		assert.deepEqual(env, {
			baseUrl: "https://my-gateway/v1",
			apiKey: "sk-mine",
			model: "my-model",
		});
		assert.equal(modelName(env), "my-model");
		assert.equal(chatCompletionsUrl(env), "https://my-gateway/v1/chat/completions");
	});

	it("没配 LLM_* 时回落到 AI_GATEWAY_*", () => {
		const env = getAgentEnv({
			AI_GATEWAY_BASE_URL: "https://ai-gateway.edgeone.link/v1",
			AI_GATEWAY_API_KEY: "makers-key",
			AI_GATEWAY_MODEL: "fallback-model",
		});
		assert.equal(env.baseUrl, "https://ai-gateway.edgeone.link/v1");
		assert.equal(env.apiKey, "makers-key");
		assert.equal(modelName(env), "fallback-model");
	});

	it("空白的 LLM_* 视为没配，继续回落", () => {
		const env = getAgentEnv({
			LLM_BASE_URL: "   ",
			AI_GATEWAY_BASE_URL: "https://ai-gateway.edgeone.link/v1",
			AI_GATEWAY_API_KEY: "makers-key",
		});
		assert.equal(env.baseUrl, "https://ai-gateway.edgeone.link/v1");
	});

	it("两组变量都缺时报错，且提示自定义变量名", () => {
		assert.throws(
			() => getAgentEnv({}),
			(err: Error) => err.message.includes("LLM_BASE_URL") && err.message.includes("LLM_API_KEY"),
		);
	});

	it("没配模型时用默认模型名", () => {
		const env = getAgentEnv({
			LLM_BASE_URL: "https://my-gateway/v1",
			LLM_API_KEY: "sk-mine",
		});
		assert.equal(modelName(env), "@makers/deepseek-v4-flash");
	});

	it("base URL 末尾的斜杠不会重复拼", () => {
		const env = getAgentEnv({
			LLM_BASE_URL: "https://my-gateway/v1/",
			LLM_API_KEY: "sk-mine",
		});
		assert.equal(chatCompletionsUrl(env), "https://my-gateway/v1/chat/completions");
	});
});
