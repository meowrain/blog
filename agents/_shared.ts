export function createLogger(name: string) {
	return {
		log(...args: unknown[]) { console.log(`[${name}][${new Date().toISOString()}]`, ...args); },
		error(...args: unknown[]) { console.error(`[${name}][${new Date().toISOString()}]`, ...args); },
	};
}

// ── DeepSeek 工具调用标记清洗 ────────────────────────────────────────────
// gateway 默认模型是 DeepSeek 系（见 _model.ts）。它的 tool call 偶尔不以
// tool_call_chunks 出现，而是把 DSML 标记当正文吐出来（review-checklist F：
// Path A 必须对外发文本做 stripDSML）。正则参考 DeepSeek-V3.1/V3.2 的
// ChatML 扩展标记：`<｜tool▁calls▁begin｜>` 一类的全角竖线包裹 token。
//
// 线上实测漏出来的是**双**竖线、带属性的版本：
//   <｜｜DSML｜｜ calls>
//   <｜｜DSML｜｜ invoke name="radio_play">
//   <｜｜DSML｜｜ parameter name="tracks" string="false">
// 原来的 `<｜…｜>` 只认「以竖线结尾」的裸 token，遇到 `｜>` 后面还跟着属性
// 就整行留在正文里。所以拆成两段：竖线对之间是标记名，后面可以跟属性到 `>`。
// 两端各有约束（`<` 后最多 3 个字符、标记名不含尖括号），正常正文几乎撞不上。
//
// ⚠️ 只删标记是不够的：`invoke` 到 `/invoke` 之间的**参数体**（一坨 JSON）不在
// 任何标记里，删完标签它就裸着留在正文中 —— 线上就是访客看到一段曲目 JSON、
// 播放卡却不出。所以这里按**块**处理：进入 invoke 之后整块内容都不外发，
// 同时把块里的 parameter 解析成一条真正的工具调用（见 createDsmlFilter().calls），
// 交回 _agent-loop 去执行。这样既不会漏出参数体，卡片也照样能出。
const DSML_TAG_SOURCE = '<[^<>]{0,3}｜+[^<>]{0,64}｜+[^<>]{0,140}>';
const DSML_TOKEN_RE = new RegExp(DSML_TAG_SOURCE, 'g');
/**
 * 块内一次最多留这么多字符不处理，等下一个标记补齐。
 * 标记本身最长约 220 字符（3 + 64 + 140 + @），留 256 足够覆盖被切成两半的情况。
 */
const HOLD_CHARS = 256;
/**
 * 一个 invoke 块最多吞这么多字符。
 *
 * 真实的调用参数（一次电台最多 8 首）远小于这个数。要是超过，多半不是调用 ——
 * 可能是模型没写闭合标记、把后面的正文一起接在了参数后面。那种情况下继续吞下去
 * 会把整段回答吃掉，所以到上限就收口，剩下的按普通正文处理。
 */
const MAX_BLOCK_CHARS = 8_000;

/** 从正文里捞回来的一条工具调用（模型把调用当正文吐出来的形态） */
export interface DsmlToolCall {
	name: string;
	args: Record<string, unknown>;
}

interface TagInfo {
	/** 小写标记名：calls / invoke / parameter / tool … */
	name: string;
	closing: boolean;
	attrs: Record<string, string>;
}

/** 拆开一个 DSML 标记：`<｜｜DSML｜｜ invoke name="radio_play">` → { name: 'invoke', … } */
function readTag(raw: string): TagInfo {
	const body = raw.slice(1, -1);
	const closing = body.startsWith('/');
	const segments = (closing ? body.slice(1) : body)
		.split('｜')
		.map((part) => part.trim())
		.filter((part) => part && part.toUpperCase() !== 'DSML');
	// 标记名 + 属性都在最后一段：` invoke name="radio_play"`
	const tail = segments.length ? segments[segments.length - 1] : '';
	const name = (tail.match(/[A-Za-z_][A-Za-z0-9_-]*/) ?? [''])[0].toLowerCase();

	const attrs: Record<string, string> = {};
	const attrRe = /([A-Za-z_][\w-]*)\s*=\s*"([^"]*)"/g;
	let m: RegExpExecArray | null;
	while ((m = attrRe.exec(tail))) attrs[m[1].toLowerCase()] = m[2];

	return { name, closing, attrs };
}

/** parameter 的值：string="false" 是 JSON，其余按字面字符串收 */
function coerceArg(raw: string, asString: boolean): unknown {
	const text = raw.trim();
	if (asString) return text;
	if (!text) return '';
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}

/** 把 invoke 块里的 `<parameter …>值</parameter>` 收成参数对象 */
function parseDsmlArgs(raw: string): Record<string, unknown> {
	const args: Record<string, unknown> = {};
	const re = new RegExp(DSML_TAG_SOURCE, 'g');
	let open: { name: string; asString: boolean } | null = null;
	let buffer = '';
	let last = 0;
	let m: RegExpExecArray | null;

	while ((m = re.exec(raw))) {
		if (open) buffer += raw.slice(last, m.index);
		last = m.index + m[0].length;
		const tag = readTag(m[0]);
		if (tag.name !== 'parameter') continue;

		if (tag.closing) {
			if (open) {
				args[open.name] = coerceArg(buffer, open.asString);
				open = null;
				buffer = '';
			}
			continue;
		}
		// 上一个还没闭合就又开一个：按已有内容先收口，别把两段拼一起
		if (open) args[open.name] = coerceArg(buffer, open.asString);
		open = { name: tag.attrs.name ?? '', asString: tag.attrs.string !== 'false' };
		buffer = '';
	}
	// 块被截断（上游断了 / 模型吐一半）：已经拿到的内容照样收
	if (open) {
		buffer += raw.slice(last);
		args[open.name] = coerceArg(buffer, open.asString);
	}

	return args;
}

/** 一次性清洗整段文本（写 store / 非流式返回用）。参数体一起丢掉。 */
export function stripDsml(text: string): string {
	const filter = createDsmlFilter();
	return filter.feed(text) + filter.flush();
}

/**
 * 流式清洗器：feed() 返回此刻可以安全外发的片段，flush() 收尾吐出被扣住的
 * 尾巴。有状态，一次对话一个实例。
 *
 * 除了清洗，它还会把正文里的 DSML 调用**解析**出来放在 `calls` 里 ——
 * 模型用正文格式发起的调用也一样能被执行，访客才不会看到「回答被清空、卡片没出现」。
 */
export function createDsmlFilter() {
	let pending = '';
	/** 非 null 表示正处在一个 invoke 块里，内容不外发、留给解析 */
	let block: string | null = null;
	let blockName = '';
	let stripped = 0;
	const calls: DsmlToolCall[] = [];
	const tagRe = new RegExp(DSML_TAG_SOURCE, 'g');

	/** 收口一个 invoke 块。`truncated` 为真表示它是超长被截断的，参数不可信，不产生调用 */
	function closeBlock(truncated = false): void {
		if (block === null) return;
		const args = parseDsmlArgs(block);
		if (blockName && !truncated) calls.push({ name: blockName, args });
		stripped += 1;
		block = null;
		blockName = '';
	}

	return {
		feed(chunk: string): string {
			pending += chunk;
			let out = '';

			// 逐段消费 pending；每轮至少吃掉一个标记或清空，不会空转
			for (let guard = 0; guard < 10_000; guard++) {
				if (!pending) break;
				tagRe.lastIndex = 0;
				const m = tagRe.exec(pending);

				if (block === null) {
					if (!m) {
						// 只认「像标记开头」的那截（`<` 或 `</` 后面最多 3 个字符，可带竖线），
						// 普通正文里的 `a < b` 下一块一到就照着放出去，不会一直扣着。
						const partial = /<[^<>]*$/.exec(pending);
						if (partial && partial[0].length <= HOLD_CHARS && /^<\/?[^<>]{0,3}(｜.*)?$/.test(partial[0])) {
							out += pending.slice(0, partial.index);
							pending = partial[0];
						} else {
							out += pending;
							pending = '';
						}
						break;
					}
					out += pending.slice(0, m.index);
					pending = pending.slice(m.index + m[0].length);
					const tag = readTag(m[0]);
					stripped += 1;
					if (tag.name === 'invoke' && !tag.closing) {
						block = '';
						blockName = tag.attrs.name ?? '';
					}
					continue;
				}

				// 块内：整块都不外发，只等 `/invoke`
				if (!m) {
					if (pending.length > HOLD_CHARS) {
						block += pending.slice(0, pending.length - HOLD_CHARS);
						pending = pending.slice(pending.length - HOLD_CHARS);
					}
					// 吞太长说明这个 invoke 根本没打算闭合（模型漏了结束标记）：
					// 就此收口，剩下的按普通正文接着处理，别把后面的回答一起吃掉
					if (block.length > MAX_BLOCK_CHARS) {
						closeBlock(true);
						continue;
					}
					break;
				}
				block += pending.slice(0, m.index);
				pending = pending.slice(m.index + m[0].length);
				const tag = readTag(m[0]);
				if (tag.name === 'invoke' && tag.closing) {
					closeBlock();
					continue;
				}
				// parameter 标记要留在块里，parseDsmlArgs 还得靠它切参数
				block += m[0];
				if (block.length > MAX_BLOCK_CHARS) closeBlock(true);
			}

			return out;
		},
		flush(): string {
			// 块没闭合也要收：宁可少一张卡，也不能把参数体漏到屏幕上
			if (block !== null) closeBlock();
			const out = pending.replace(DSML_TOKEN_RE, '');
			pending = '';
			return out;
		},
		/** 正文里捞回来的工具调用（按出现顺序） */
		get calls(): DsmlToolCall[] {
			return calls;
		},
		/** 命中过多少次标记 —— >0 说明模型确实在往正文里漏工具调用 */
		get hits() {
			return stripped;
		},
	};
}

export function sseEvent(data: Record<string, unknown>): string {
	return `data: ${JSON.stringify(data)}\n\n`;
}

export function createSSEResponse(
	generator: (signal?: AbortSignal) => AsyncGenerator<string>,
	signal?: AbortSignal,
): Response {
	const encoder = new TextEncoder();
	const readableStream = new ReadableStream({
		async start(controller) {
			const heartbeat = setInterval(() => {
				try { controller.enqueue(encoder.encode(sseEvent({ type: 'ping', ts: Date.now() }))); }
				catch { /* stream closed */ }
			}, 5_000);
			try {
				for await (const chunk of generator(signal)) {
					if (signal?.aborted) break;
					controller.enqueue(encoder.encode(chunk));
				}
			} catch (e) {
				const error = e as Error;
				if (error.message?.includes('terminated') && signal?.aborted) {
					// graceful — aborted with content already sent
				} else if (error.name !== 'AbortError' && !signal?.aborted) {
					controller.enqueue(encoder.encode(sseEvent({ type: 'error_message', content: error.message })));
				}
			} finally {
				clearInterval(heartbeat);
				controller.close();
			}
		},
		cancel() { /* client disconnected */ },
	});
	return new Response(readableStream, {
		status: 200,
		headers: {
			'Content-Type': 'text/event-stream',
			'Cache-Control': 'no-cache',
			'Connection': 'keep-alive',
			'X-Accel-Buffering': 'no',
		},
	});
}
