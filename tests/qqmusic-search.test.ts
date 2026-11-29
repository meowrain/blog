import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { searchSongs } from "../cloud-functions/_qqmusic.js";

/**
 * 线上事故：`source=qq` 的搜索恒为 0 条，同一台机器的本地测试却能搜到几十条。
 * 定位下来是 `client_search_cp` 这条慢路径在云端被限速到超时（见 _qqmusic.js
 * 文件头）。现在主路径换成 `search_for_qq_cp`，字段名和旧端点不是一套 ——
 * 归一化抄错一个字段，界面上就是一片空白，所以这两种形状都要有测试盯着。
 */

const realFetch = globalThis.fetch;

/** 用一份固定的上游响应替掉网络：按 URL 里的路径分派 */
function stubFetch(routes: Record<string, unknown>): void {
	globalThis.fetch = (async (input: string | URL | Request) => {
		const url = new URL(String(input));
		const hit = routes[url.pathname];
		if (hit === undefined) {
			throw new Error(`unexpected fetch ${url.pathname}`);
		}
		if (hit instanceof Error) throw hit;
		return new Response(JSON.stringify(hit), {
			status: 200,
			headers: { "content-type": "application/json" },
		});
	}) as typeof fetch;
}

/** search_for_qq_cp（轻量端点）的一首 */
const LIGHT_SONG = {
	songmid: "0043rdVx0XMSbt",
	songname: "出山",
	singer: [{ name: "花粥" }, { name: "王胜娚" }],
	albumname: "粥请客 (四)",
	albummid: "001Rjg911VJxSN",
	interval: 200,
};

/** client_search_cp（回落端点，new_json=1）的一首 */
const CLASSIC_SONG = {
	mid: "0037IT3a4SDhjQ",
	name: "遗憾是必修课",
	singer: [{ name: "洛天依" }],
	album: { name: "遗憾是必修课", mid: "003iCexE46dagV" },
	interval: 212,
	file: { media_mid: "0044zcZg0fWv0C" },
};

describe("QQ 搜索归一化", () => {
	beforeEach(() => {
		globalThis.fetch = realFetch;
	});
	afterEach(() => {
		globalThis.fetch = realFetch;
	});

	it("轻量端点的字段形状（songmid / songname / albummid）", async () => {
		stubFetch({ "/soso/fcgi-bin/search_for_qq_cp": { code: 0, data: { song: { list: [LIGHT_SONG] } } } });
		const [track] = await searchSongs("花粥", { limit: 4 });
		assert.equal(track.id, "0043rdVx0XMSbt");
		assert.equal(track.name, "出山");
		assert.equal(track.artists, "花粥 / 王胜娚");
		assert.equal(track.album, "粥请客 (四)");
		assert.equal(track.cover, "https://y.gtimg.cn/music/photo_new/T002R300x300M000001Rjg911VJxSN.jpg");
		assert.equal(track.duration, 200_000);
		assert.equal(track.source, "qq");
		assert.deepEqual(track.singers, ["花粥", "王胜娚"]);
	});

	it("轻量端点挂了就回落 client_search_cp，字段照样认", async () => {
		stubFetch({
			"/soso/fcgi-bin/search_for_qq_cp": new Error("timeout"),
			"/soso/fcgi-bin/client_search_cp": { code: 0, data: { song: { list: [CLASSIC_SONG] } } },
		});
		const [track] = await searchSongs("洛天依", { limit: 4 });
		assert.equal(track.id, "0037IT3a4SDhjQ");
		assert.equal(track.name, "遗憾是必修课");
		assert.equal(track.artists, "洛天依");
		assert.equal(track.album, "遗憾是必修课");
		assert.equal(track.cover, "https://y.gtimg.cn/music/photo_new/T002R300x300M000003iCexE46dagV.jpg");
		assert.equal(track.duration, 212_000);
		assert.equal(track.mediaMid, "0044zcZg0fWv0C");
	});

	it("轻量端点回空列表也回落（线上只见过它回空，不能当成「没这首歌」）", async () => {
		stubFetch({
			"/soso/fcgi-bin/search_for_qq_cp": { code: 0, data: { song: { list: [] } } },
			"/soso/fcgi-bin/client_search_cp": { code: 0, data: { song: { list: [CLASSIC_SONG] } } },
		});
		const tracks = await searchSongs("洛天依", { limit: 4 });
		assert.equal(tracks.length, 1);
	});

	it("两个端点都没结果才算没搜到", async () => {
		stubFetch({
			"/soso/fcgi-bin/search_for_qq_cp": { code: 0, data: { song: { list: [] } } },
			"/soso/fcgi-bin/client_search_cp": { code: 0, data: { song: { list: [] } } },
		});
		assert.deepEqual(await searchSongs("不存在的歌", { limit: 4 }), []);
	});
});
