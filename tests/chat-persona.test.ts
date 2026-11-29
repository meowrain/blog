import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	CHAT_PERSONAS,
	MAX_CUSTOM_PROMPT_CHARS,
	buildChatPersonaPrompt,
	limitCustomPrompt,
	normalizeChatPersona,
	normalizeChatPersonaSettings,
	normalizeCustomPrompt,
} from "../src/utils/chat-persona-core.ts";

describe("chat personas", () => {
	it("提供默认助手、猫娘和技术搭档", () => {
		assert.deepEqual(
			CHAT_PERSONAS.map((preset) => preset.id),
			["default", "catgirl", "tech"],
		);
	});

	it("非法人格回落到默认助手", () => {
		assert.equal(normalizeChatPersona("catgirl"), "catgirl");
		assert.equal(normalizeChatPersona("tech"), "tech");
		assert.equal(normalizeChatPersona("unknown"), "default");
		assert.equal(normalizeChatPersona(null), "default");
	});

	it("自定义提示词统一换行并按码点限长", () => {
		assert.equal(
			normalizeCustomPrompt("  第一行\r\n第二行  "),
			"第一行\n第二行",
		);
		assert.equal(normalizeCustomPrompt(123), "");
		const text = "喵".repeat(MAX_CUSTOM_PROMPT_CHARS + 10);
		assert.equal(
			Array.from(limitCustomPrompt(text)).length,
			MAX_CUSTOM_PROMPT_CHARS,
		);
	});

	it("归一化不合法设置", () => {
		assert.deepEqual(normalizeChatPersonaSettings(null), {
			persona: "default",
			customPrompt: "",
		});
		assert.deepEqual(
			normalizeChatPersonaSettings({
				persona: "bad",
				customPrompt: " 简短点 ",
			}),
			{
				persona: "default",
				customPrompt: "简短点",
			},
		);
	});

	it("猫娘提示词要求技术问题恢复可靠回答", () => {
		const prompt = buildChatPersonaPrompt({
			persona: "catgirl",
			customPrompt: "",
		});
		assert.match(prompt, /猫娘/);
		assert.match(prompt, /技术问题/);
		assert.match(prompt, /不得覆盖/);
	});

	it("自定义提示词拼在人格之后，并明确不能覆盖基础规则", () => {
		const prompt = buildChatPersonaPrompt({
			persona: "tech",
			customPrompt: "回答简短一点",
		});
		assert.ok(prompt.indexOf("技术搭档") < prompt.indexOf("回答简短一点"));
		assert.match(prompt, /以前面的规则为准/);
	});

	it("默认助手不带额外人格语气", () => {
		const prompt = buildChatPersonaPrompt({
			persona: "default",
			customPrompt: "",
		});
		assert.doesNotMatch(prompt, /猫娘|技术搭档/);
	});
});
