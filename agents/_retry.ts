/**
 * 上游网关请求的重试退避 —— 纯逻辑、零 import。
 *
 * 为什么要单独拆一个文件：`agents/` 下的模块互相用无扩展名 import（`./_shared`），
 * Node 的 ESM 解析器不认，`node --test` 里整个 agents 目录都加载不了。
 * 这段逻辑要能被单测覆盖（注入 fetch / sleep），就不能留在 `_agent-loop.ts` 里。
 *
 * 只重试暂时性失败：网络异常（fetch 直接抛错）、429 限流、5xx 网关错误。
 * 其他 4xx 是请求本身的问题（参数 / 余额 / 视觉拒绝），重试也没用，原样交给调用方。
 * AbortError（用户点停止）不重试，等待期间被 abort 也立刻抛 AbortError 中断。
 */

export interface FetchWithRetryOptions {
	/** 默认走全局 fetch；测试可注入假实现 */
	fetchImpl?: typeof fetch;
	/** 默认真实等待；测试可注入记录/瞬间完成的实现 */
	sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
	/** 每次重试前等待的毫秒数；数组长度就是最大重试次数（默认 2 次：400ms、1200ms） */
	retryDelays?: readonly number[];
	signal?: AbortSignal;
	logger?: { log(...args: unknown[]): void };
}

/** 默认 2 次重试的退避间隔 */
export const DEFAULT_RETRY_DELAYS: readonly number[] = [400, 1_200];

/** 429 与 5xx 是暂时性错误，值得重试；其他状态码不重试 */
export function isRetryableStatus(status: number): boolean {
	return status === 429 || status >= 500;
}

function createAbortError(): Error {
	const err = new Error('The operation was aborted');
	err.name = 'AbortError';
	return err;
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
	if (signal?.aborted) return true;
	return (err as { name?: string } | null)?.name === 'AbortError';
}

/** 可被 AbortSignal 打断的定时等待；被打断时以 AbortError 拒绝 */
export function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(createAbortError());
			return;
		}
		const onAbort = () => {
			clearTimeout(timer);
			reject(createAbortError());
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener('abort', onAbort);
			resolve();
		}, ms);
		signal?.addEventListener('abort', onAbort, { once: true });
	});
}

/**
 * 带退避重试的 fetch。
 *
 * - 2xx/3xx/不可重试的 4xx：直接返回 Response，由调用方看 status 决定（视觉拒绝等）；
 * - 429 / 5xx：最多重试 retryDelays.length 次，用尽后返回最后一次的 Response；
 * - 网络异常：同样重试，用尽后抛出最后一次的错误；
 * - AbortError 或 signal 已 aborted：立刻抛 AbortError，不消耗重试次数。
 */
export async function fetchWithRetry(
	url: string,
	init: RequestInit,
	opts: FetchWithRetryOptions = {},
): Promise<Response> {
	const fetchImpl = opts.fetchImpl ?? fetch;
	const sleep = opts.sleep ?? defaultSleep;
	const delays = opts.retryDelays ?? DEFAULT_RETRY_DELAYS;
	const signal = opts.signal ?? init.signal ?? undefined;
	const logger = opts.logger;
	let lastError: unknown;

	for (let attempt = 0; attempt <= delays.length; attempt++) {
		if (signal?.aborted) throw createAbortError();

		let resp: Response;
		try {
			resp = await fetchImpl(url, init);
		} catch (e) {
			if (isAbortError(e, signal)) {
				throw e instanceof Error && e.name === 'AbortError' ? e : createAbortError();
			}
			lastError = e;
			if (attempt === delays.length) throw e;
			const message = (e as Error)?.message ?? String(e);
			logger?.log('gateway request failed (%s), retry %d/%d in %dms', message, attempt + 1, delays.length, delays[attempt]);
			await sleep(delays[attempt], signal);
			continue;
		}

		if (!isRetryableStatus(resp.status) || attempt === delays.length) return resp;

		logger?.log('gateway returned %d, retry %d/%d in %dms', resp.status, attempt + 1, delays.length, delays[attempt]);
		// 旧响应体不要了，尽量放掉连接；失败也无所谓
		try {
			await resp.body?.cancel();
		} catch {
			// ignore
		}
		await sleep(delays[attempt], signal);
	}

	throw lastError ?? new Error('gateway request failed');
}
