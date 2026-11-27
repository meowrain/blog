import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import {
	type FetchLike,
	MAX_RESPONSE_BYTES,
	READ_PAGE_TIMEOUT_MS,
	type ReadPageDeps,
	checkPageUrl,
	htmlToText,
	markdownToText,
	readPage,
} from "../agents/_read-page.ts";

/** 假计时器：不真的起定时器，只记下传给 setTimeout 的毫秒数 */
function fakeTimers(): Pick<
	ReadPageDeps,
	"setTimeoutImpl" | "clearTimeoutImpl"
> & { delays: number[] } {
	const delays: number[] = [];
	return {
		delays,
		setTimeoutImpl(fn, ms) {
			delays.push(ms);
			return {};
		},
		clearTimeoutImpl() {},
	};
}

function fauxResponse(
	text: string,
	contentType = "text/html",
): {
	ok: boolean;
	status: number;
	headers: Record<string, string>;
	text(): Promise<string>;
} {
	return {
		ok: true,
		status: 200,
		headers: { "content-type": contentType },
		text: async () => text,
	};
}

/** 真实 Response 的 ok 是 status in 200..299；假 3xx 必须照这个语义造。 */
function fauxRedirect(status: number, location: string): Response {
	return new Response("", {
		status,
		headers: { location },
	});
}

/** 起一个本机 301 服务，把真实 fetch 返回的 Response 喂给 readPage。 */
async function withRedirectServer(
	targetBody: string,
	run: (base: string) => Promise<void>,
): Promise<void> {
	const server = createServer((req, res) => {
		if (req.url === "/from") {
			res.writeHead(301, { location: "/to" });
			res.end();
		} else {
			res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
			res.end(`<html><body><p>${targetBody}</p></body></html>`);
		}
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as AddressInfo;
	try {
		await run(`http://127.0.0.1:${port}`);
	} finally {
		await new Promise<void>((resolve, reject) =>
			server.close((err) => (err ? reject(err) : resolve())),
		);
	}
}

describe("checkPageUrl", () => {
	it("http/https 的外网链接通过", () => {
		assert.equal(checkPageUrl("https://example.com/a?b=1").error, undefined);
		assert.equal(
			checkPageUrl("http://sub.example.org:8080/x").error,
			undefined,
		);
	});

	it("只认 http/https", () => {
		assert.match(checkPageUrl("javascript:alert(1)").error ?? "", /http/);
		assert.match(checkPageUrl("data:text/html,x").error ?? "", /http/);
		assert.match(checkPageUrl("ftp://example.com").error ?? "", /http/);
	});

	it("本机与内网地址被拒绝", () => {
		for (const url of [
			"http://localhost",
			"http://localhost:3000/a",
			"http://foo.localhost",
			"http://127.0.0.1",
			"http://127.20.3.4",
			"http://10.1.2.3",
			"http://192.168.1.1",
			"http://172.16.0.1",
			"http://172.31.255.255",
			"http://169.254.169.254",
			"http://[::1]",
			"http://[fd00::1]",
			// 整数写法会被 URL 规范化成 127.0.0.1
			"http://2130706433",
		]) {
			assert.ok(checkPageUrl(url).error, `应拒绝：${url}`);
		}
	});

	it("公网 IP 不被误伤", () => {
		assert.equal(checkPageUrl("http://8.8.8.8").error, undefined);
		assert.equal(checkPageUrl("https://172.32.0.1").error, undefined);
	});

	it("空串和坏 URL 返回错误而不是抛异常", () => {
		assert.match(checkPageUrl("   ").error ?? "", /不能为空/);
		assert.match(checkPageUrl("https://").error ?? "", /不合法/);
		assert.match(checkPageUrl(undefined).error ?? "", /不能为空/);
	});
});

describe("htmlToText", () => {
	it("剥掉脚本、样式、导航、页脚，保留正文与标题", () => {
		const html = `<html><head><title>Hi &amp; Bye</title><style>.a{color:red}</style></head>
<body><nav>menu</nav><h1>Heading</h1><p>First&nbsp;line</p>
<script>alert(1)</script><footer>copyright</footer><p>Second &#x4e2d;&#25991;</p></body></html>`;
		const parsed = htmlToText(html);
		assert.equal(parsed.title, "Hi & Bye");
		assert.equal(parsed.text, "Heading\nFirst line\nSecond 中文");
		assert.equal(parsed.truncated, false);
		assert.equal(parsed.source, "direct");
	});

	it("换行标签会被还原成换行，标签间的空格被压平", () => {
		const parsed = htmlToText(
			"<article><p>A</p><br><p>B</p><ul><li>C</li><li>D</li></ul></article>",
		);
		assert.equal(parsed.text, "A\nB\nC\nD");
	});

	it("超长正文按字符截断并打标", () => {
		const long = `<body>${"x".repeat(500)}</body>`;
		const parsed = htmlToText(long, 100);
		assert.equal(parsed.text.length, 100);
		assert.equal(parsed.truncated, true);
	});

	it("纯文本片段（无 body 标签）也能读", () => {
		assert.equal(htmlToText("<p>just text</p>").text, "just text");
	});
});

describe("markdownToText", () => {
	it("去掉 Jina 的 title 头，保留 Markdown 正文", () => {
		const parsed = markdownToText("Title: Example\n\n# Heading\n\ncontent");
		assert.equal(parsed.title, "");
		assert.equal(parsed.text, "# Heading\n\ncontent");
		assert.equal(parsed.source, "jina");
	});

	it("真实 Jina 三段头只留 Markdown Content 之后的正文", () => {
		const parsed = markdownToText(
			"Title: Example Domain\n\nURL Source: https://example.com/\n\nMarkdown Content:\n正文从这里开始\n\n第二段",
		);
		assert.equal(parsed.text, "正文从这里开始\n\n第二段");
		assert.ok(!parsed.text.includes("URL Source:"));
		assert.ok(!parsed.text.includes("Markdown Content:"));
		assert.equal(parsed.source, "jina");
	});

	it("超长正文截断并打标", () => {
		const parsed = markdownToText("y".repeat(300), 50);
		assert.equal(parsed.text.length, 50);
		assert.equal(parsed.truncated, true);
	});
});

describe("readPage 降级链", () => {
	it("Jina 成功时走 jina，不再请求直连", async () => {
		const calls: string[] = [];
		const fetchImpl: FetchLike = async (url) => {
			calls.push(String(url));
			return fauxResponse("Title: Hi\n\nhello from jina", "text/markdown");
		};
		const result = await readPage("https://example.com/a", {
			fetchImpl,
			...fakeTimers(),
		});
		assert.equal(result.source, "jina");
		assert.equal(result.text, "hello from jina");
		assert.equal(calls.length, 1);
		assert.match(calls[0], /^https:\/\/r\.jina\.ai\//);
	});

	it("Jina 失败时直连兜底，解析 HTML", async () => {
		let n = 0;
		const fetchImpl: FetchLike = async () => {
			n += 1;
			if (n === 1)
				return {
					ok: false,
					status: 502,
					headers: {},
					text: async () => "bad gateway",
				};
			return fauxResponse(
				"<html><head><title>Direct</title></head><body><p>direct body</p></body></html>",
			);
		};
		const result = await readPage("https://example.com/a", {
			fetchImpl,
			...fakeTimers(),
		});
		assert.equal(result.source, "direct");
		assert.equal(result.title, "Direct");
		assert.equal(result.text, "direct body");
		assert.equal(n, 2);
	});

	it("两路都失败时返回结构化错误，不抛异常", async () => {
		const fetchImpl: FetchLike = async () => {
			throw new Error("offline");
		};
		const result = await readPage("https://example.com/a", {
			fetchImpl,
			...fakeTimers(),
		});
		assert.equal(result.source, "fallback");
		assert.ok("error" in result && result.error);
		assert.ok("hint" in result && /摘要/.test(result.hint));
	});

	it("超时计时器按 15s 设置，fetch 抛错也能收尾", async () => {
		const timers = fakeTimers();
		const fetchImpl: FetchLike = async () => {
			throw new Error("timeout");
		};
		await readPage("https://example.com/a", { fetchImpl, ...timers });
		assert.deepEqual(timers.delays, [
			READ_PAGE_TIMEOUT_MS,
			READ_PAGE_TIMEOUT_MS,
		]);
	});

	it("超过 2MB 的响应被拒，走降级说明", async () => {
		const fetchImpl: FetchLike = async () =>
			fauxResponse("x".repeat(MAX_RESPONSE_BYTES + 1));
		const result = await readPage("https://example.com/a", {
			fetchImpl,
			...fakeTimers(),
		});
		assert.equal(result.source, "fallback");
	});

	it("域名解析到内网地址时直接拒绝，不发请求", async () => {
		let called = false;
		const fetchImpl: FetchLike = async () => {
			called = true;
			return fauxResponse("hello");
		};
		const result = await readPage("http://127.0.0.1.example.com", {
			fetchImpl,
			resolve: async () => ["127.0.0.1"],
			...fakeTimers(),
		});
		assert.equal(called, false);
		assert.equal(result.source, "fallback");
	});

	it("解析不到 IP 时不阻断抓取", async () => {
		const fetchImpl: FetchLike = async () => fauxResponse("Title: ok\n\nbody");
		const result = await readPage("https://example.com", {
			fetchImpl,
			resolve: async () => {
				throw new Error("dns fail");
			},
			...fakeTimers(),
		});
		assert.equal(result.source, "jina");
	});

	it("外层 signal 未 abort 时，15s 超时仍能取消挂住的 fetch", async () => {
		const pendingTimers: Array<() => void> = [];
		const outer = new AbortController();
		const seen: AbortSignal[] = [];
		let aborts = 0;
		const fetchImpl: FetchLike = (_url, init) => {
			const signal = init?.signal as AbortSignal;
			seen.push(signal);
			// 假 fetch 只有收到自己那份 signal 的 abort 才 reject（不是立刻抛）
			return new Promise((_resolve, reject) => {
				let settled = false;
				const onAbort = () => {
					if (settled) return;
					settled = true;
					aborts += 1;
					reject(new Error("aborted"));
				};
				signal.addEventListener("abort", onAbort, { once: true });
			});
		};
		const page = readPage("https://example.com/a", {
			fetchImpl: async (url, init) => {
				// 第一路走超时；第二路保持挂住，只有它收到的 signal 被 abort 才退出
				return Promise.resolve().then(() => fetchImpl(url, init));
			},
			signal: outer.signal,
			setTimeoutImpl(fn) {
				pendingTimers.push(fn);
				return {};
			},
		});
		await new Promise((resolve) => setTimeout(resolve, 10));
		assert.equal(seen.length, 1, "Jina 这一路应先带着自己的 signal 发出请求");
		pendingTimers.shift()?.(); // 手动触发 Jina 那一路的 15s 定时器
		await new Promise((resolve) => setTimeout(resolve, 10));
		assert.equal(seen.length, 2, "超时取消 Jina 后应进直连");
		assert.equal(
			outer.signal.aborted,
			false,
			"触发超时时外层 signal 还没 abort",
		);
		// 模拟请求被用户取消：外层 signal abort 必须传给第二路的 fetch
		outer.abort();
		const result = await Promise.race([
			page.then(() => "settled"),
			new Promise<string>((resolve) => setTimeout(() => resolve("hung"), 400)),
		]);
		assert.equal(
			result,
			"settled",
			"外层 signal abort 后 readPage 应落定，而不是挂住",
		);
		assert.equal(aborts, 2, "两路 fetch 收到的 signal 都应被 abort");
		assert.equal(seen[0]?.aborted, true, "第一路的超时 signal 应 abort");
		assert.equal(
			seen[1]?.aborted,
			true,
			"第二路的外层 signal 应合并到 controller",
		);
	});

	it("302 到内网地址时不再发第二次请求，直接降级", async () => {
		const targets: string[] = [];
		let secretRead = false;
		const fetchImpl: FetchLike = async (url, init) => {
			const target = String(url);
			targets.push(target);
			if (target.includes("127.0.0.1")) {
				secretRead = true;
				return fauxResponse("INTERNAL-SECRET-DATA");
			}
			const redirected = fauxRedirect(302, "http://127.0.0.1:9/secret");
			// 模拟真实 fetch：只有 redirect: follow 才会自己跟 Location。
			// 旧代码传 follow，会跟到内网；新代码传 manual，自己校验后截断。
			return (init?.redirect ?? "follow") === "follow"
				? fetchImpl("http://127.0.0.1:9/secret", {
						...init,
						redirect: "follow",
					})
				: redirected;
		};
		const result = await readPage("https://example.com/a", {
			fetchImpl,
			...fakeTimers(),
		});
		assert.equal(result.source, "fallback");
		assert.equal(
			secretRead,
			false,
			"不能请求到内网 Location，也不能把 secret 读进正文",
		);
		assert.ok(
			targets.every((url) => !url.includes("127.0.0.1")),
			`不应向内网地址发请求，实际请求：${targets.join(", ")}`,
		);
	});

	it("公网 302 到公网目标时正常跟随并读到正文", async () => {
		const targets: string[] = [];
		const fetchImpl: FetchLike = async (url) => {
			targets.push(String(url));
			if (targets.length === 1) return fauxRedirect(302, "/final");
			return fauxResponse("Title: Final\n\nfinal body", "text/markdown");
		};
		const result = await readPage("https://example.com/a", {
			fetchImpl,
			...fakeTimers(),
		});
		assert.equal(result.source, "jina");
		assert.equal(result.text, "final body");
		assert.deepEqual(targets, [
			"https://r.jina.ai/https://example.com/a",
			"https://r.jina.ai/final",
		]);
	});
});

describe("readPage 真实重定向（真实 Response / 真实 fetch）", () => {
	it("假 3xx 的 ok 语义与真实 Response 一致（302 的 ok 是 false）", () => {
		const resp = fauxRedirect(302, "/final");
		assert.equal(resp.ok, false);
		assert.equal(resp.status, 302);
		assert.equal(resp.headers.get("location"), "/final");
	});

	it("真实 301 服务：readPage 跟随后拿到目标页正文，不降级", async () => {
		await withRedirectServer("REAL-REDIRECT-TARGET-BODY", async (base) => {
			const urls: string[] = [];
			const localBase = new URL(base).host;
			// readPage 会拒绝字面量 127.0.0.1，所以对外用公网域名，fetchImpl 再改写到本机服务
			const publicUrl = "http://public.example.test/from";
			const fetchImpl: FetchLike = async (url, init) => {
				urls.push(String(url));
				// 第一路 Jina 先失败，逼出直连；直连走真实 fetch + redirect: manual
				if (String(url).startsWith("https://r.jina.ai/"))
					throw new Error("jina offline");
				const local = String(url).replace("public.example.test", localBase);
				return (await fetch(local, init as RequestInit)) as unknown as Awaited<
					ReturnType<FetchLike>
				>;
			};
			const result = await readPage(publicUrl, {
				fetchImpl,
				resolve: async () => ["8.8.8.8"],
				...fakeTimers(),
			});
			assert.equal(result.source, "direct");
			assert.match(result.text, /REAL-REDIRECT-TARGET-BODY/);
			assert.deepEqual(urls, [
				"https://r.jina.ai/http://public.example.test/from",
				publicUrl,
				"http://public.example.test/to",
			]);
		});
	});

	it("真实 Response 的 302 到 127.0.0.1：不会向内网发请求，直接降级", async () => {
		let secretHit = false;
		const urls: string[] = [];
		const fetchImpl: FetchLike = async (url, init) => {
			urls.push(String(url));
			const target = String(url);
			// 第一路 Jina 先失败，直连遇到的才是 302 到内网
			if (target.startsWith("https://r.jina.ai/")) throw new Error("jina offline");
			if (target.includes("secret")) {
				secretHit = true;
				return fauxResponse("INTERNAL-SECRET-DATA");
			}
			// 真实 Response：status=302 时 ok=false
			return new Response("", {
				status: 302,
				headers: { location: "http://127.0.0.1:9/secret" },
			}) as unknown as Awaited<ReturnType<FetchLike>>;
		};
		const result = await readPage("http://public.example.test/from", {
			fetchImpl,
			resolve: async () => ["8.8.8.8"],
			...fakeTimers(),
		});
		assert.equal(result.source, "fallback");
		assert.equal(secretHit, false);
		assert.ok(
			urls.every((url) => !url.includes("secret")),
			`不应请求内网 Location，实际：${urls.join(", ")}`,
		);
	});

	it("headers 到达后 body 慢流：15s 定时器到点能取消并落定", async () => {
		const pendingTimers: Array<() => void> = [];
		const outer = new AbortController();
		const fetchImpl: FetchLike = (_url, init) => {
			const signal = init?.signal as AbortSignal;
			return Promise.resolve({
				ok: true,
				status: 200,
				headers: { "content-type": "text/html" },
				text: () =>
					new Promise<string>((_resolve, reject) => {
						if (signal.aborted) {
							reject(new Error("aborted"));
							return;
						}
						signal.addEventListener(
							"abort",
							() => reject(new Error("aborted")),
							{ once: true },
						);
					}),
			});
		};
		const page = readPage("https://example.com/a", {
			fetchImpl,
			signal: outer.signal,
			setTimeoutImpl(fn) {
				pendingTimers.push(fn);
				return {};
			},
		});
		await new Promise((resolve) => setTimeout(resolve, 10));
		assert.equal(pendingTimers.length, 1);
		pendingTimers.shift()?.(); // 触发第一路（Jina）的 15s 定时器
		await new Promise((resolve) => setTimeout(resolve, 10));
		assert.equal(pendingTimers.length, 1, "直连这一路也要带着自己的 body 阶段定时器");
		pendingTimers.shift()?.(); // 触发第二路（直连）的 15s 定时器
		const settled = await Promise.race([
			page.then(() => true),
			new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 400)),
		]);
		assert.equal(settled, true, "body 慢流时超时也应收尾，不应挂住");
		assert.equal(outer.signal.aborted, false);
	});
});
