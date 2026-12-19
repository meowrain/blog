/**
 * 会话历史 → OpenAI messages 的展开 —— 纯逻辑、零 import。
 *
 * 为什么要单独拆一个文件：`agents/` 下的模块互相用无扩展名 import（`./_shared`），
 * Node 的 ESM 解析器不认，`node --test` 里整个 agents 目录都加载不了。
 * 展开规则要能被单测直接覆盖，就不能留在 `_agent-loop.ts` 里。
 *
 * 历史消息可以带上一次回答里调用过的工具轨迹（toolTrace，路由落库时记下的）。
 * 展开成 OpenAI 协议合法的形态：
 *   assistant { content, tool_calls: [...] } + 紧跟其后的 role:'tool' 消息。
 * 没有 toolTrace 的消息原样透传（只保留 role / content，字节级不变）。
 */

export interface HistoryToolTrace {
	name: string;
	args?: string;
	summary?: string;
	ok?: boolean;
	content?: string;
}

export interface HistoryMessage {
	role: 'user' | 'assistant';
	content: string | Record<string, unknown>[];
	toolTrace?: HistoryToolTrace[];
}

export interface ExpandedHistory {
	/** 展开后的消息（不含 system），下标从 0 开始 */
	messages: Record<string, unknown>[];
	/** 展开出的 tool 消息：在 messages 里的下标 + 对应的工具名（调用方按工具名查 cap） */
	toolMessages: { index: number; name: string }[];
}

/** 历史 tool 消息的 id 规则：`hist_<历史消息下标>_<调用下标>` */
export function historyToolCallId(msgIndex: number, callIndex: number): string {
	return `hist_${msgIndex}_${callIndex}`;
}

/**
 * 把 HistoryMessage[] 展开成请求体里的 messages。
 *
 * 只有 assistant 且 toolTrace 非空的消息才展开成「assistant(tool_calls) + 若干 tool」；
 * 其余消息只输出 `{ role, content }`，与改造前完全一致。
 */
export function expandHistory(history: HistoryMessage[]): ExpandedHistory {
	const messages: Record<string, unknown>[] = [];
	const toolMessages: { index: number; name: string }[] = [];

	history.forEach((m, msgIndex) => {
		const traces: { trace: HistoryToolTrace; callIndex: number }[] = [];
		if (m.role === 'assistant' && Array.isArray(m.toolTrace)) {
			m.toolTrace.forEach((trace, callIndex) => {
				if (trace && typeof trace.name === 'string' && trace.name.trim()) {
					traces.push({ trace, callIndex });
				}
			});
		}

		if (!traces.length) {
			messages.push({ role: m.role, content: m.content });
			return;
		}

		const toolCalls = traces.map(({ trace, callIndex }) => ({
			id: historyToolCallId(msgIndex, callIndex),
			type: 'function',
			function: {
				name: trace.name,
				arguments: typeof trace.args === 'string' && trace.args.trim() ? trace.args : '{}',
			},
		}));
		messages.push({ role: m.role, content: m.content, tool_calls: toolCalls });

		for (const { trace, callIndex } of traces) {
			const index = messages.length;
			messages.push({
				role: 'tool',
				tool_call_id: historyToolCallId(msgIndex, callIndex),
				content: JSON.stringify({
					ok: trace.ok ?? true,
					summary: trace.summary ?? '',
					content: trace.content ?? '',
				}),
			});
			toolMessages.push({ index, name: trace.name });
		}
	});

	return { messages, toolMessages };
}
