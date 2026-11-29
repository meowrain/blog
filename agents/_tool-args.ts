/**
 * 工具调用参数的兜底解析 —— 纯逻辑、零 import。
 *
 * 为什么要单独拆一个文件：`agents/` 下的模块互相用的是无扩展名 import（`./_shared`），
 * Node 的 ESM 解析器不认，`node --test` 里整个 agents 目录都加载不了。
 * 这段逻辑要能被单测覆盖，就不能留在 `_agent-loop.ts` 里（同 _collector.ts）。
 *
 * 线上出过的事故：模型一轮并发四个 radio_tracks，其中几个 args 被上游截断或带了
 * 尾逗号，`JSON.parse` 一抛就判「调用失败」，界面上四张红色「这次没成功」，而模型
 * 完全不知道自己参数写错了，只会一遍遍换关键词重搜。
 * 这里做引擎层能做的兜底：去 BOM、去 `//` 注释、去尾逗号、补没闭合的括号。
 * 修不好就抛原始错误，由调用方把原始 args 回灌给模型自己纠。
 */

/**
 * 把模型吐回来的调用参数解析成对象。
 *
 * 三级兜底：原样解析 → 去 BOM / 注释 / 尾逗号 → 按括号栈补全截断的尾巴。
 * 三级都不成才抛原始错误。
 */
export function parseToolArgs(raw: string): Record<string, unknown> {
	const trimmed = raw.trim();
	if (!trimmed) return {};
	try {
		return JSON.parse(trimmed) as Record<string, unknown>;
	} catch (first) {
		const repaired = trimmed
			.replace(/^﻿/, "")
			.replace(/\/\/[^\n\r]*/g, "")
			.replace(/,\s*([}\]])/g, "$1");
		try {
			return JSON.parse(repaired) as Record<string, unknown>;
		} catch {
			// 补括号：只处理「截断在中间」这一种；引号不补（补了反而更乱）
			const { text, closed } = balanceJson(repaired);
			if (closed) {
				try {
					return JSON.parse(text) as Record<string, unknown>;
				} catch {
					// 落到下面抛原始错误
				}
			}
			throw first;
		}
	}
}

/**
 * 按括号栈把一段可能是半截的 JSON 收口。
 * 尾字符若是 `"key":` / `"key": "val` 这种半截值，先补成 `null` / 闭合引号。
 * 返回 `closed=false` 表示不是「截断」而是「本来就不合法」，别硬补。
 */
function balanceJson(text: string): { text: string; closed: boolean } {
	const stack: string[] = [];
	let inString = false;
	let escaped = false;
	for (const ch of text) {
		if (inString) {
			if (escaped) escaped = false;
			else if (ch === "\\") escaped = true;
			else if (ch === '"') inString = false;
			continue;
		}
		if (ch === '"') inString = true;
		else if (ch === "{" || ch === "[") stack.push(ch);
		else if (ch === "}" || ch === "]") {
			const want = ch === "}" ? "{" : "[";
			if (stack[stack.length - 1] !== want) return { text, closed: false };
			stack.pop();
		}
	}
	if (!inString && !stack.length) return { text, closed: true };
	if (escaped) return { text, closed: false };
	let out = text;
	// 截断落在字符串里：先把引号闭上，再补括号
	if (inString) out += '"';
	// 截断落在 `"key":` 后面：给一个 null 占位，比整段作废强
	if (/:\s*$/.test(out)) out += " null";
	for (let i = stack.length - 1; i >= 0; i--)
		out += stack[i] === "{" ? "}" : "]";
	return { text: out, closed: true };
}
