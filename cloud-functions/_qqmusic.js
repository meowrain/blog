/**
 * QQ 音乐数据客户端 —— 电台的第二个曲库
 *
 * 站点本来只有网易云那套（_netease.js），这里补的是版权缺口：两家的免费曲库
 * 不是同一批歌。实测（未登录、不带 Cookie）：
 *
 *   网易云搜「毛不易 / 梁博 / 郭顶」→ 0 首可播；QQ 能捞出「无问」这类
 *   反过来「周杰伦 / 许嵩 / 陈奕迅 / 林俊杰」在 QQ 整页都要会员，一首也拿不到
 *   两边都行的（花粥、房东的猫）语种和曲目也不完全重合
 *
 * 所以两个源是互补，谁都不能替谁：电台先搜网易云，空了再问 QQ。
 *
 * ## 只用网页端接口，不碰登录态
 *
 * - 搜索：首选 `c.y.qq.com/soso/fcgi-bin/search_for_qq_cp`，回落
 *   `c.y.qq.com/soso/fcgi-bin/client_search_cp`（`new_json=1` 才带专辑封面和
 *   `file.media_mid`）。两个端点的字段名不是一套，`normalizeSong()` 两种都认。
 * - 歌单：`c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg`（必须带
 *   `Referer: https://y.qq.com/`，一次返回整单，字段名和搜索接口不是一套）
 * - 播放地址：`u.y.qq.com/cgi-bin/musicu.fcg` 的 `vkey.GetVkeyServer`
 * - 歌词：`c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg`
 *
 * ## 为什么搜索先走 search_for_qq_cp
 *
 * 2026-11 线上排查：`source=qq` 的搜索恒为 0 条（`found:0`），而本机能搜到
 * 几十条。逐项对照云端与本机：
 *
 *   云端 lyric / qzone（同一台 c.y.qq.com）   3–4s，正常
 *   云端 song（u.y.qq.com vkey）逐首         全部正常拿到地址
 *   云端 search（soso/client_search_cp）     稳定撞上 8s 超时
 *
 * 所以不是 IP 被整体风控，也不是 vkey —— 是 soso 这条搜索路径在云端特别慢。
 * 注意这只能说明「慢」，不能一口咬定是哪一种限速；拿不到云函数的实时日志。
 *
 * `search_for_qq_cp` 是同站点更轻的搜索：本机 200–500ms（快 2–4 倍）、
 * 响应体积约一半、单页上限 30 条，字段（songmid / songname / singer /
 * albumname / albummid / interval）够用。先问它，挂了或回空再回落旧的；
 * 两次都超时才会失败（4s + 8s，仍在云函数 30 秒预算内）。
 *
 * 不登录、不读 Cookie。`midurlinfo` 里 `purl` 为空就是放不了（会员曲、下架、
 * 版权受限），直接当作不可播 —— 这和用户不开会员在网页版能听到的范围一致。
 * 这样 QQ 这边不存在「试听 30 秒」的中间态，也就没有 trial 标记。
 *
 * ## 播放地址的形态
 *
 * vkey 返回 `sip`（`http://aqqmusic.tc.qq.com/`）+ `purl`（相对路径，带 vkey 参数）。
 * 必须自己拼成 https 直链：站点是 https，http 地址会被浏览器当混合内容拦掉。
 * 地址和 IP 绑定、有时效（约 2 小时），随用随取，绝不缓存。
 *
 * 上游返回的 `Content-Type` 是 `application/x-www-form-urlencoded`（COS 的默认值），
 * 但内容是正常的 MP4/MP3。浏览器 <audio> 按魔数嗅探，实测能播；不要为此去代理音频流，
 * 云函数扛不住那点带宽。
 */

const SEARCH_ORIGIN = "https://c.y.qq.com";
const API_ORIGIN = "https://u.y.qq.com";

/** 单次请求上游的超时。QQ 接口偶发半开连接，宁可报错也不让调用方一直挂着。 */
const TIMEOUT_MS = 8000;
/**
 * 轻量搜索（search_for_qq_cp）的超时。实测 200–500ms，给 4 秒已经三倍余量；
 * 只给 8 秒的话，这条慢路径挂掉时回落还得再花 8 秒，云函数 30 秒的预算
 * 被搜歌吃掉一大半（后面还有 vkey 探测和歌词）。
 */
const LIGHT_SEARCH_TIMEOUT_MS = 4000;

/** 搜索接口一次最多 50 条；再多的靠换关键词，不翻页 */
const SEARCH_PAGE_SIZE = 50;
/** search_for_qq_cp 单页上限 30 条，给再多也只回 30 条（实测） */
const LIGHT_SEARCH_PAGE_SIZE = 30;

/** vkey 一次最多查多少首。实测 50 没问题，再长上游会嫌请求体大 */
const VKEY_BATCH_SIZE = 50;

/** vkey 要求一个数字 guid，随便给一个固定值即可 */
const GUID = "10000";

const USER_AGENT =
	"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

/**
 * 歌曲 mid 的形态：14 位左右的 base62（如 `0039MnYb0qxYhV`）。
 * 刻意不按「纯数字」校验 —— 那是网易云 id 的形状，和这里会互相挡。
 */
const SONG_MID_RE = /^[0-9A-Za-z]{8,20}$/;

/**
 * 歌单一次最多取多少首。
 *
 * 歌单接口一次就把整单吐回来（实测 1254 首约 941 KB），所以截断只为两件事：
 * 云函数响应体别太大、可播性探测别打太多轮 vkey。探测是 50 首一批串行，
 * 1000 首约 20 批、实测 3.5 秒左右，还在云函数超时之内。
 *
 * QQ 的免费曲库小，热门歌单实测只有一成多能放，再往后截反而更不划算，
 * 所以这个数和网易云的 2000 首不是一个量级。
 */
export const MAX_PLAYLIST_TRACKS = 1000;

export function isSongMid(value) {
	return typeof value === "string" && SONG_MID_RE.test(value);
}

/**
 * 歌单 id（上游叫 `disstid`）是纯数字，而且**和网易云歌单 id 同形**，
 * 没法像歌曲 mid 那样按形状分流 —— 调用方必须显式传 `source`。
 *
 * 注意要分享链接里的**长数字**：`/playlist/9808976613` 是 9808976613，
 * 网页旧版界面里那个短 dissid（9808976）打歌单接口会回 80120。
 */
const PLAYLIST_ID_RE = /^\d{1,20}$/;

export function isPlaylistId(value) {
	return typeof value === "string" && PLAYLIST_ID_RE.test(value);
}

function text(value, max = 200) {
	return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/** 专辑封面：T002 是专辑图，300x300 足够播放卡和播放器用 */
export function coverUrl(albumMid) {
	const mid = text(albumMid, 20);
	return mid
		? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${mid}.jpg`
		: "";
}

function buildHeaders() {
	return {
		"User-Agent": USER_AGENT,
		Referer: "https://y.qq.com/",
		Accept: "application/json, text/plain, */*",
		"Accept-Language": "zh-CN,zh;q=0.9",
	};
}

/**
 * 请求上游并解析 JSON，超时统一抛 `timeout`。
 *
 * 只看 HTTP 状态：QQ 各接口在 HTTP 200 里还有自己的 `code` / `retcode`，
 * 但它们的语义**不一致** —— 搜索正常时 `code:0`，歌词「这首歌没有歌词」
 * 回 `code:1101`，私密歌单回 `code:-1` 却仍带 `cdlist`。统一在这里判非 0
 * 会把「没有歌词」变成 502，所以各调用点按自己的语义处理，这里不插手。
 */
async function requestJson(url, init = {}, timeoutMs = TIMEOUT_MS) {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const response = await fetch(url, {
			...init,
			headers: { ...buildHeaders(), ...(init.headers ?? {}) },
			signal: controller.signal,
		});
		if (!response.ok) {
			throw new Error(`qq upstream ${url.pathname} -> HTTP ${response.status}`);
		}
		return await response.json();
	} catch (error) {
		if (error?.name === "AbortError") {
			throw new Error(`qq upstream ${url.pathname} -> timeout ${timeoutMs}ms`);
		}
		throw error;
	} finally {
		clearTimeout(timer);
	}
}

function getJson(path, params, { timeoutMs } = {}) {
	const url = new URL(path, SEARCH_ORIGIN);
	for (const [key, value] of Object.entries(params)) {
		if (value === undefined || value === null || value === "") continue;
		url.searchParams.set(key, String(value));
	}
	return requestJson(url, {}, timeoutMs);
}

/** musicu.fcg 的统一调用形状：所有模块都塞在一个 req_0 里 */
function callMusicu(module, method, param) {
	return requestJson(new URL("/cgi-bin/musicu.fcg", API_ORIGIN), {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			req_0: { module, method, param },
			comm: { ct: 24, cv: 0, format: "json", uin: "0" },
		}),
	});
}

/**
 * 搜索结果的归一化。
 *
 * 两个搜索端点的字段名不是一套，这里一次认全：
 * - `client_search_cp`（new_json=1）：`mid` / `name` / `album.mid` / `file.media_mid`
 * - `search_for_qq_cp`：`songmid` / `songname` / `albummid`
 *
 * `singers` 与 `mediaMid` 是给内部用的：前者做「按歌手取歌」的精确过滤，
 * 后者留着以后拉 mp3 版本。对外输出时由调用方裁掉。
 */
function normalizeSong(song) {
	const singers = Array.isArray(song?.singer) ? song.singer : [];
	const names = singers.map((singer) => text(singer?.name, 60)).filter(Boolean);
	return {
		id: text(song?.mid ?? song?.songmid, 20),
		name: text(song?.name ?? song?.songname, 120),
		artists: names.join(" / ") || "未知歌手",
		album: text(song?.album?.name ?? song?.albumname, 120),
		cover: coverUrl(song?.album?.mid ?? song?.albummid),
		/** 上游给的是秒，站内统一用毫秒 */
		duration: (Number(song?.interval) || 0) * 1000,
		source: "qq",
		singers: names,
		mediaMid: text(song?.file?.media_mid, 20),
	};
}

/** 一次搜索要向上游要多少条：付费曲过滤掉之后常常剩不到 limit 首 */
function searchPageSize(limit) {
	return Math.min(Math.max(limit * 2, limit), SEARCH_PAGE_SIZE);
}

/**
 * 关键词搜歌。
 *
 * 和网易云一样，只在「实体」上可靠：歌名、歌手名准，题材词（"适合写代码"）
 * 基本是字面匹配。语义那一步仍然交给模型先用 web_search 查具体歌手/歌名。
 *
 * 先走轻量的 `search_for_qq_cp`（线上实测这条 200–500ms，而 client_search_cp
 * 在云端稳定 8 秒超时，见文件头）。轻量端点挂了 / 回空列表才回落旧的：
 * 它慢是慢，但只要没超时还是能出结果，总比整条搜索失败强。
 *
 * 返回的曲目**没有探过可播性** —— 探测是单独一批 vkey，调用方按需做。
 */
export async function searchSongs(query, { limit = 12 } = {}) {
	const n = searchPageSize(limit);

	let light = [];
	try {
		const data = await getJson(
			"/soso/fcgi-bin/search_for_qq_cp",
			{
				w: query,
				format: "json",
				p: 1,
				// 这个端点单页最多 30 条，给多了也只回 30 条
				n: Math.min(n, LIGHT_SEARCH_PAGE_SIZE),
				new_json: 1,
			},
			{ timeoutMs: LIGHT_SEARCH_TIMEOUT_MS },
		);
		light = Array.isArray(data?.data?.song?.list) ? data.data.song.list : [];
	} catch (error) {
		console.error("[music] qq light search failed:", query, error?.message ?? error);
	}
	if (light.length) return light.map(normalizeSong).filter((track) => track.id && track.name);

	const data = await getJson("/soso/fcgi-bin/client_search_cp", {
		w: query,
		format: "json",
		p: 1,
		n,
		cr: 1,
		new_json: 1,
	});
	const list = data?.data?.song?.list;
	if (!Array.isArray(list)) return [];
	return list.map(normalizeSong).filter((track) => track.id && track.name);
}

/**
 * 按歌手取歌。
 *
 * 不用 `GetSingerSongList`：那个接口按 singerMid 返回，实测和关键词搜索的曲目
 * 大量重复，还多一跳。直接搜歌手名，再按 `singers` 精确过滤 ——
 * 「周杰伦」的搜索结果里会混进合唱、翻唱和名字带「周杰伦」的别的歌，
 * 不过滤的话电台会放出一堆不是他的东西。
 */
export async function artistSongs(name, { limit = 10 } = {}) {
	const songs = await searchSongs(name, { limit: SEARCH_PAGE_SIZE });
	const target = name.trim().toLowerCase();
	const mine = songs.filter((track) =>
		track.singers.some((singer) => singer.toLowerCase() === target),
	);
	return mine.slice(0, limit);
}

/**
 * 批量探「哪些歌能放」。
 *
 * 返回 Set<mid>。整批失败时抛出 —— 调用方应当放弃过滤（宁多勿漏），
 * 而不是把搜索结果一起藏起来。
 *
 * 线上排查过一轮「云端整批 purl 为空」的怀疑：拿同一批 mid 逐首请求云端
 * `/api/music/song/`，全部正常拿到地址。空集只出现在**会员曲**上（周杰伦、
 * 陈奕迅整页都是），本机拿同一批 mid 也是空的 —— 这就是「没登录只能听免费曲」，
 * 不是出口 IP 被风控。空集仍然照实当作不可播返回，调用方不要放行。
 * 注意云端和本机都只有 8 成左右免费曲拿得到地址，剩下的那些本来就不能放。
 */
export async function probePlayable(ids) {
	const playable = new Set();
	const mids = ids.filter(isSongMid);
	for (let i = 0; i < mids.length; i += VKEY_BATCH_SIZE) {
		const batch = mids.slice(i, i + VKEY_BATCH_SIZE);
		const data = await callMusicu("vkey.GetVkeyServer", "CgiGetVkey", {
			guid: GUID,
			songmid: batch,
			songtype: batch.map(() => 0),
			uin: "0",
			loginflag: 1,
			platform: "20",
		});
		for (const info of data?.req_0?.data?.midurlinfo ?? []) {
			if (info?.songmid && info.purl) playable.add(info.songmid);
		}
	}
	return playable;
}

/**
 * 取一首歌的播放地址（随用随取，有时效）。
 *
 * 默认不传 filename，上游回 128k AAC（`C400*.m4a`）。会员曲、下架曲的
 * purl 为空，返回空 url，由调用方按「不可播」处理。
 */
export async function fetchSongUrl(mid) {
	const data = await callMusicu("vkey.GetVkeyServer", "CgiGetVkey", {
		guid: GUID,
		songmid: [mid],
		songtype: [0],
		uin: "0",
		loginflag: 1,
		platform: "20",
	});
	const info = (data?.req_0?.data?.midurlinfo ?? []).find((item) => item?.purl);
	if (!info) return { url: "" };

	const sip =
		text(data?.req_0?.data?.sip?.[0], 80) || "https://aqqmusic.tc.qq.com/";
	const base = sip.replace(/^http:\/\//, "https://");
	return {
		url: new URL(info.purl, base).toString(),
		br: brFromFilename(info.filename),
		type: text(info.filename, 80).split(".").pop() || "",
		level: levelFromFilename(info.filename),
	};
}

/** 文件名前缀就是音质档：C400 / M500 是 128k，C600 是 320k，F000 是 flac */
function brFromFilename(filename) {
	const name = text(filename, 80);
	if (name.startsWith("F000")) return 999000;
	if (name.startsWith("C600") || name.startsWith("M800")) return 320000;
	if (name.startsWith("C400") || name.startsWith("M500")) return 128000;
	return 0;
}

function levelFromFilename(filename) {
	const name = text(filename, 80);
	if (name.startsWith("F000")) return "lossless";
	if (name.startsWith("C600") || name.startsWith("M800")) return "exhigh";
	return "standard";
}

/**
 * 歌单歌曲的归一化 —— 字段名和搜索接口**完全不是一套**。
 *
 * 搜索接口给的是 `song.name` / `song.album.mid` / `song.file.media_mid`，
 * 歌单接口给的是 `songname` / `albummid` / `strMediaMid`。抄错一个就是一片空白，
 * 所以单独写一个，不往 `normalizeSong()` 里塞分支。
 */
function normalizePlaylistSong(song) {
	const singers = Array.isArray(song?.singer) ? song.singer : [];
	const names = singers.map((singer) => text(singer?.name, 60)).filter(Boolean);
	return {
		id: text(song?.songmid, 20),
		name: text(song?.songname, 120),
		artists: names.join(" / ") || "未知歌手",
		album: text(song?.albumname, 120),
		cover: coverUrl(song?.albummid),
		duration: (Number(song?.interval) || 0) * 1000,
		// 曲目自己身上带 source：前端取播放地址 / 歌词时靠它决定要不要 `&source=qq`，
		// 只靠「歌单属于谁」在切歌单和电台混播时都推不出来
		source: "qq",
	};
}

/**
 * 拉一个 QQ 音乐歌单（元信息 + 全部曲目）。
 *
 * 走 `fcg_ucc_getcdinfo_byids_cp`，**必须带 `Referer: https://y.qq.com/`**
 * （`buildHeaders()` 已经有了），不带会回 `invalid referer` —— 实测，不是猜的。
 *
 * 不登录、不带 Cookie：**公开歌单能拿全量，私密歌单必然失败**（`code:10`、
 * 空 `cdlist`）。QQ 这边没有网易云 `NETEASE_COOKIE` 那种对等方案，
 * 私密歌单要么改成公开，要么就别指望这条路。
 *
 * 上游忽略 `begin` / `end`，一次返回整单；截断是调用方按需做的，
 * 这里先切到 `MAX_PLAYLIST_TRACKS`，剩下的靠 `trackCount` 让前端提示。
 */
export async function fetchPlaylist(disstid) {
	const data = await getJson("/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg", {
		type: 1,
		json: 1,
		utf8: 1,
		disstid,
		format: "json",
		// 0 = 连歌单里已下架、拿不到详情的曲目也要留在列表里，交给下面的可播性探测去筛
		onlysong: 0,
	});

	const cd = Array.isArray(data?.cdlist) ? data.cdlist[0] : null;
	if (!cd) throw new Error("上游没有返回歌单内容");

	const total = Number(cd.total_song_num ?? cd.songnum ?? 0) || 0;
	const list = Array.isArray(cd.songlist) ? cd.songlist : [];
	const tracks = list
		.map(normalizePlaylistSong)
		.filter((track) => track.id && track.name)
		.slice(0, MAX_PLAYLIST_TRACKS);

	return {
		meta: {
			id: text(String(cd.disstid ?? disstid), 20),
			name: text(cd.dissname, 80) || "未命名歌单",
			// 封面是 http 的，https 页面里直接引用会被当混合内容拦掉
			cover: text(cd.logo, 200).replace(/^http:\/\//, "https://"),
			description: text(cd.desc, 200),
			trackCount: total || tracks.length,
			creator: text(cd.nick, 40),
		},
		tracks,
	};
}

/** 歌词。QQ 没有翻译曲库给普通用户，tlyric 恒为空，结构上和网易云那边保持一致 */
export async function fetchLyric(mid) {
	const data = await getJson("/lyric/fcgi-bin/fcg_query_lyric_new.fcg", {
		songmid: mid,
		format: "json",
		nobase64: 1,
	});
	return {
		lyric: typeof data?.lyric === "string" ? data.lyric : "",
		tlyric: "",
	};
}
