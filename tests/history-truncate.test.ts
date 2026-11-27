import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	TRUNCATE_MAX_PAGES,
	TRUNCATE_PAGE,
	normalizeTurnText,
	pickTruncateTargets,
	runTruncate,
} from "../cloud-functions/_history-truncate.js";

type Row = { id: string; role: "user" | "assistant"; content: string };

/** store 里的一条消息（desc 顺序里最新在前） */
function m(id: string, role: "user" | "assistant", content = ""): Row {
	return { id, role, content };
}

describe("normalizeTurnText", () => {
	it("去空白", () => {
		assert.equal(normalizeTurnText("  你好  \n"), "你好");
	});

	it("图片占位与空串等价（纯图那轮前端传空串、服务端存占位）", () => {
		assert.equal(normalizeTurnText("（图片）"), "");
		assert.equal(normalizeTurnText(""), "");
	});

	it("非字符串当空串", () => {
		assert.equal(normalizeTurnText(undefined), "");
		assert.equal(normalizeTurnText(123), "");
	});
});

describe("pickTruncateTargets", () => {
	it("删到最后一条 user 就收手（含这条 user）", () => {
		// desc：最新的在最前。这一轮 = a2 + u2
		const batch = [
			m("a2", "assistant", "回答2"),
			m("u2", "user", "问题2"),
			m("a1", "assistant", "回答1"),
			m("u1", "user", "问题1"),
		];
		const out = pickTruncateTargets(batch, "问题2");
		assert.deepEqual(out.ids, ["a2", "u2"]);
		assert.equal(out.done, true);
		assert.equal(out.broken, false);
		assert.equal(out.skipped, false);
	});

	it("末尾停在 user（失败那轮没落 assistant）时只删这一条", () => {
		const out = pickTruncateTargets(
			[
				m("u2", "user", "问题2"),
				m("a1", "assistant", "回答1"),
				m("u1", "user", "问题1"),
			],
			"问题2",
		);
		assert.deepEqual(out.ids, ["u2"]);
		assert.equal(out.done, true);
	});

	it("一页里没摸到 user：标成没删完，等翻页", () => {
		const out = pickTruncateTargets(
			[m("a3", "assistant", "回答3"), m("a2", "assistant", "回答2")],
			"问题2",
		);
		assert.deepEqual(out.ids, ["a3", "a2"]);
		assert.equal(out.done, false);
	});

	it("尾巴上那条 user 对不上 expect：一条都不删", () => {
		// 真实场景：上一轮 HTTP 失败，服务端没有那条 user，尾巴上是更早的一轮
		const batch = [m("a1", "assistant", "回答1"), m("u1", "user", "问题1")];
		const out = pickTruncateTargets(batch, "失败的那条问题");
		assert.deepEqual(out.ids, []);
		assert.equal(out.skipped, true);
		assert.equal(out.done, false);
	});

	it("对不上时不误删：ids 必须在核对通过之前不产生", () => {
		// 尾巴上多了一条回答（比如上一轮落了 assistant 但 user 对不上）
		const batch = [m("a9", "assistant", "孤立回答"), m("u1", "user", "问题1")];
		const out = pickTruncateTargets(batch, "不是问题1");
		assert.deepEqual(out.ids, []);
		assert.equal(out.skipped, true);
	});

	it("纯图那轮：expect 传空串也能核对上占位正文", () => {
		const out = pickTruncateTargets(
			[m("a1", "assistant", "描述"), m("u1", "user", "（图片）")],
			"",
		);
		assert.deepEqual(out.ids, ["a1", "u1"]);
		assert.equal(out.done, true);
	});

	it("消息没有 id：停下来报 broken，不猜着删", () => {
		const out = pickTruncateTargets(
			[
				m("a3", "assistant", "回答"),
				{ role: "assistant", content: "x" },
				m("u1", "user", "问题1"),
			],
			"问题1",
		);
		assert.deepEqual(out.ids, ["a3"]);
		assert.equal(out.broken, true);
		assert.equal(out.done, false);
	});

	it("messageId 字段也认", () => {
		const out = pickTruncateTargets(
			[
				{ messageId: "a2", role: "assistant", content: "回答2" },
				{ messageId: "u2", role: "user", content: "问题2" },
			],
			"问题2",
		);
		assert.deepEqual(out.ids, ["a2", "u2"]);
		assert.equal(out.done, true);
	});

	it("空页 = 会话已经空了，正常收尾", () => {
		const out = pickTruncateTargets([], "问题");
		assert.deepEqual(out.ids, []);
		assert.equal(out.done, true);
		assert.equal(out.broken, false);
		assert.equal(out.skipped, false);
	});

	it("非数组按空页处理，不炸", () => {
		assert.equal(
			pickTruncateTargets(undefined as unknown as unknown[], "").done,
			true,
		);
	});
});

/** 造一个会真的「删掉」东西的假 store（desc 顺序返回剩余的） */
function makeStore(initial: Row[]) {
	const remaining = [...initial];
	const deleted: string[] = [];
	return {
		deleted,
		remaining,
		fetchPage: async () => remaining.slice(-TRUNCATE_PAGE).reverse(),
		deleteOne: async (id: string) => {
			const i = remaining.findIndex((x) => x.id === id);
			if (i >= 0) remaining.splice(i, 1);
			deleted.push(id);
		},
	};
}

describe("runTruncate", () => {
	it("删掉最后一轮，前面几轮原样留着", async () => {
		const store = makeStore([
			m("u1", "user", "问1"),
			m("a1", "assistant", "答1"),
			m("u2", "user", "问2"),
			m("a2", "assistant", "答2"),
			m("u3", "user", "问3"),
			m("a3", "assistant", "答3"),
		]);
		const res = await runTruncate({ ...store, expect: "问3" });
		assert.equal(res.ok, true);
		assert.equal(res.deleted, 2); // a3 + u3
		assert.deepEqual(
			store.remaining.map((x) => x.id),
			["u1", "a1", "u2", "a2"],
		);
	});

	it("重答三次只留一条 user（不会越删越多）", async () => {
		// 真实时序：truncate 掉最后一轮 → /assistant 重新 append 一条 user + 一条 assistant
		let seq = 0;
		let current = "问";
		const store = makeStore([
			m("u0", "user", current),
			m("a0", "assistant", "答"),
		]);
		for (let i = 0; i < 3; i++) {
			const res = await runTruncate({ ...store, expect: current });
			assert.equal(res.ok, true);
			assert.equal(res.skipped ?? false, false);
			seq++;
			current = `问-r${seq}`;
			store.remaining.push(m(`u${seq}`, "user", current));
			store.remaining.push(m(`a${seq}`, "assistant", `答-r${seq}`));
		}
		assert.equal(store.remaining.filter((x) => x.role === "user").length, 1);
		assert.equal(store.remaining.length, 2);
		assert.equal(store.remaining[0].content, "问-r3");
	});

	it("会话本来就空：不算错，deleted 为 0", async () => {
		const store = makeStore([]);
		const res = await runTruncate({ ...store, expect: "问" });
		assert.deepEqual(res, { ok: true, deleted: 0 });
	});

	it("会话只有一条 user：删掉它，deleted 为 1", async () => {
		const store = makeStore([m("u1", "user", "问")]);
		const res = await runTruncate({ ...store, expect: "问" });
		assert.equal(res.ok, true);
		assert.equal(res.deleted, 1);
		assert.equal(store.remaining.length, 0);
	});

	it("长会话要翻页：跨页也能摸到那条 user", async () => {
		const many: Row[] = [
			m("u1", "user", "问1"),
			m("a1", "assistant", "答1"),
			m("u2", "user", "问2"),
		];
		for (let i = 0; i < 150; i++)
			many.push(m(`a2-${i}`, "assistant", `答2-${i}`));
		const store = makeStore(many);
		const res = await runTruncate({ ...store, expect: "问2" });
		assert.equal(res.ok, true);
		assert.equal(res.deleted, 151);
		assert.deepEqual(
			store.remaining.map((x) => x.id),
			["u1", "a1"],
		);
	});

	it("撞上翻页上限：如实报错，不假装删完", async () => {
		const many: Row[] = [];
		for (let i = 0; i < 50; i++) many.push(m(`a${i}`, "assistant", `答${i}`));
		const store = makeStore(many);
		const res = await runTruncate({
			fetchPage: async () => store.remaining.slice(-1).reverse(),
			deleteOne: store.deleteOne,
			expect: "问",
			maxPages: 2,
		});
		assert.equal(res.ok, false);
		assert.equal(res.deleted, 2);
		assert.equal(res.error, "truncate hit page cap");
	});

	it("半路遇到没 id 的消息：停下并报错", async () => {
		const res = await runTruncate({
			fetchPage: async () => [
				m("a2", "assistant", "答2"),
				{ role: "assistant", content: "x" } as unknown as Row,
				m("u1", "user", "问1"),
			],
			deleteOne: async () => {},
			expect: "问1",
		});
		assert.equal(res.ok, false);
		assert.equal(res.deleted, 1);
		assert.equal(res.error, "message without id");
	});

	it("对不上 expect：一条都不删，也不报错", async () => {
		const store = makeStore([
			m("u1", "user", "上一轮问题"),
			m("a1", "assistant", "上一轮回答"),
		]);
		const res = await runTruncate({ ...store, expect: "这轮失败的问题" });
		assert.deepEqual(res, { ok: true, deleted: 0, skipped: true });
		assert.equal(store.remaining.length, 2);
	});

	it("删除抛错就往外冒（handler 那边兜成 500）", async () => {
		await assert.rejects(
			runTruncate({
				fetchPage: async () => [
					m("a2", "assistant", "答2"),
					m("u2", "user", "问2"),
				],
				deleteOne: async () => {
					throw new Error("store down");
				},
				expect: "问2",
			}),
			/store down/,
		);
	});
});

describe("常量", () => {
	it("分页大小和读历史的上限一致", () => {
		assert.equal(TRUNCATE_PAGE, 100);
	});

	it("翻页上限有意义（不至于一次把会话全扫了）", () => {
		assert.ok(TRUNCATE_MAX_PAGES >= 1);
	});
});
