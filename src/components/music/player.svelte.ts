/// <reference types="svelte" />

/**
 * 全站唯一的音乐播放状态。
 *
 * <audio> 由 Layout 里的 MusicPlayerHost 持有（在 Swup 容器之外，换页不销毁），
 * /music/ 页面的 MusicPlayer 只是读取这里的歌单 / 进度并触发动作，
 * 所以从 /music/ 切到任何文章页，音乐都不会停。
 */

import { silentWavDataUri } from "../../utils/silent-audio";
import {
	cancelSpeech,
	configureSpeech,
	speak,
	unlockSpeech,
} from "../../utils/speech";
import type { LyricLine } from "./lrc";
import { parseLrc } from "./lrc";

/** 曲库：id 的通行域。缺省视为网易云。 */
export type MusicSource = "netease" | "qq";

export type PlaylistRef = {
	id: string;
	name?: string;
	/** 缺省 netease。两家的歌单 id 都是纯数字，必须显式带 */
	source?: MusicSource;
};

/**
 * 歌单的身份键：`<source>:<id>`。
 *
 * 网易云歌单 id 和 QQ 的 disstid 都是纯数字，只按 id 认会串源
 * —— localStorage 里存过一次 QQ 的 id，刷新后可能去网易云查同一个数字。
 */
export function playlistKey(ref: { id: string; source?: MusicSource }): string {
	return `${ref.source === "qq" ? "qq" : "netease"}:${ref.id}`;
}

/** 来源对应的显示名与外链；写死"网易云"的地方都该走这里 */
export function sourceMeta(source: MusicSource | undefined): {
	/** 全称，用在「来自…」这类句子里 */
	label: string;
	/** 短名，用在标签、「去…看歌单」这类窄位置 */
	short: string;
	playlistUrl: (id: string) => string;
} {
	return source === "qq"
		? {
				label: "QQ 音乐",
				short: "QQ 音乐",
				playlistUrl: (id) => `https://y.qq.com/n/ryqq/playlist/${id}`,
			}
		: {
				label: "网易云音乐",
				short: "网易云",
				playlistUrl: (id) => `https://music.163.com/#/playlist?id=${id}`,
			};
}

export type Track = {
	id: string;
	/**
	 * 曲库。缺省 netease；QQ 歌单和电台里混着 QQ 曲目时会填 "qq"。
	 * 取播放地址、取歌词都靠它决定要不要带 `&source=qq`。
	 */
	source?: MusicSource;
	name: string;
	artists: string;
	album: string;
	cover: string;
	duration: number;
};

export type PlaylistMeta = {
	id: string;
	name: string;
	cover: string;
	description: string;
	trackCount: number;
	creator: string;
};

export type LoadedPlaylist = {
	ref: PlaylistRef;
	meta: PlaylistMeta;
	/** 曲库：UI 上的文案、外链都按它切 */
	source: MusicSource;
	tracks: Track[];
	trialIds: string[];
	filtered: number;
	filteredApplied: boolean;
	truncated: boolean;
};

export type Mode = "list" | "single" | "shuffle";

/**
 * 电台队列 —— 聊天里生成的一组歌，带着每首的串词。
 *
 * 有它的时候 `tracks()` 优先读它，`advance()` / `prepareTrack()` 一行都不用改
 * 就跟着队列走。它和歌单是两套东西：电台不需要先加载整个歌单，点播放直接取地址。
 */
export type RadioQueue = {
	title: string;
	tracks: Track[];
	/** 与 tracks 一一对应；空串表示这首不念串词 */
	intros: string[];
};

export interface PlayerState {
	apiBase: string;
	playlists: PlaylistRef[];
	library: LoadedPlaylist[];
	/** 当前歌单的身份键，见 playlistKey() */
	activeId: string;
	loading: boolean;
	loadError: string;
	failedNames: string[];
	currentIndex: number;
	playing: boolean;
	pending: boolean;
	currentTime: number;
	liveDuration: number;
	volume: number;
	muted: boolean;
	mode: Mode;
	seeking: boolean;
	seekValue: number;
	showLyrics: boolean;
	lyric: string;
	tlyric: string;
	deadTracks: string[];
	notice: string;
	/** 聊天里生成的电台；null 表示正常放歌单 */
	queue: RadioQueue | null;
	/**
	 * 用户是不是希望它在放。
	 *
	 * 取地址、念串词都要好几秒，这期间用户按一下播放键，元素还没 src、play() 也无从谈起。
	 * 这个标志让那一下点击记在账上：prepareTrack 念完串词后照放，而不是「点空了」。
	 * 手动暂停会把它清掉。
	 */
	wantPlay: boolean;
}

export const STORAGE = {
	volume: "music:volume",
	mode: "music:mode",
	playlist: "music:playlist",
	track: "music:track",
};

export const MODES: Mode[] = ["list", "single", "shuffle"];

export const MODE_META: Record<Mode, { icon: string; label: string }> = {
	list: { icon: "material-symbols:repeat-rounded", label: "列表循环" },
	single: { icon: "material-symbols:repeat-one-rounded", label: "单曲循环" },
	shuffle: { icon: "material-symbols:shuffle-rounded", label: "随机播放" },
};

function storage(): Storage | null {
	return typeof localStorage === "undefined" ? null : localStorage;
}

function readVolume(fallback: number): number {
	// getItem 没存过时返回 null，而 Number(null) === 0 —— 不挡住就会把「没存过」
	// 当成「音量为 0」，于是一进页面就是静音。
	const stored = storage()?.getItem(STORAGE.volume);
	if (stored === null || stored === undefined || stored === "") return fallback;
	const raw = Number(stored);
	return Number.isFinite(raw) && raw >= 0 && raw <= 1 ? raw : fallback;
}

function readMode(): Mode {
	const raw = storage()?.getItem(STORAGE.mode) as Mode | null;
	return raw && MODES.includes(raw) ? raw : "list";
}

export const player: PlayerState = $state({
	apiBase: "/api/music",
	playlists: [],
	library: [],
	activeId: "",
	loading: true,
	loadError: "",
	failedNames: [],
	currentIndex: -1,
	playing: false,
	pending: false,
	currentTime: 0,
	liveDuration: 0,
	volume: readVolume(0.7),
	muted: false,
	mode: readMode(),
	seeking: false,
	seekValue: 0,
	showLyrics: false,
	lyric: "",
	tlyric: "",
	deadTracks: [],
	notice: "",
	queue: null,
	wantPlay: false,
});

let audio: HTMLAudioElement | undefined;
let noticeTimer: ReturnType<typeof setTimeout> | undefined;
let loadStarted = false;
let configReady = false;
let pendingEnsure = false;

/** 电台串词的音色 / 语速，来自 musicConfig.tts；缺省由 speech.ts 自己兜底 */
export type SpeechConfig = {
	/** 音色，须是 cloud-functions/_edge-tts.js 白名单里的一个 */
	voice?: string;
	/** 语速，形如 "-4%" */
	rate?: string;
	/** 音调，形如 "-2Hz" */
	pitch?: string;
	/** 语音合成接口基址，默认同源 /api/tts（后端拼上 /say） */
	apiBase?: string;
	/** false = 跳过云端语音，直接用浏览器自带合成 */
	enable?: boolean;
};

export function configure(
	apiBase: string,
	playlists: PlaylistRef[],
	speech: SpeechConfig = {},
): void {
	player.apiBase = apiBase;
	player.playlists = playlists;
	configureSpeech({
		voice: speech.voice,
		rate: speech.rate,
		pitch: speech.pitch,
		endpoint:
			typeof speech.apiBase === "string" && speech.apiBase.trim()
				? `${speech.apiBase.replace(/\/+$/, "")}/say`
				: undefined,
		useCloud: speech.enable,
	});
	configReady = true;
	if (pendingEnsure) {
		pendingEnsure = false;
		void ensureLibrary();
	}
}

/** 按需加载：只有进过 /music/ 才拉歌单，普通文章页不白跑请求 */
export function ensureLibrary(): Promise<void> {
	if (!configReady) {
		pendingEnsure = true;
		return Promise.resolve();
	}
	if (loadStarted) return Promise.resolve();
	loadStarted = true;
	return loadLibrary();
}

export function attachAudio(element: HTMLAudioElement): void {
	audio = element;
	audio.volume = player.muted ? 0 : player.volume;
}

export function detachAudio(): void {
	// 只解除引用，绝不暂停：组件销毁正是换页的时候，停了就听不成了
	audio = undefined;
}

export function activePlaylist(): LoadedPlaylist | null {
	return (
		player.library.find((item) => playlistKey(item.ref) === player.activeId) ??
		null
	);
}

export function tracks(): Track[] {
	// 电台优先：advance() / prepareTrack() 都从这儿取，因此队列一开就自动接管
	return player.queue?.tracks ?? activePlaylist()?.tracks ?? [];
}

export function radioIntroFor(index: number): string {
	return player.queue?.intros[index] ?? "";
}

export function trialIds(): Set<string> {
	return new Set(activePlaylist()?.trialIds ?? []);
}

export function currentTrack(): Track | null {
	const list = tracks();
	return player.currentIndex >= 0 ? (list[player.currentIndex] ?? null) : null;
}

export function duration(): number {
	return player.liveDuration || (currentTrack()?.duration ?? 0) / 1000;
}

export function lyrics(): LyricLine[] {
	return parseLrc(player.lyric, player.tlyric);
}

export function progressValue(): number {
	return player.seeking ? player.seekValue : player.currentTime;
}

export function progressPercent(): number {
	const total = duration();
	return total > 0 ? (progressValue() / total) * 100 : 0;
}

export function formatTime(seconds: number): string {
	if (!Number.isFinite(seconds) || seconds <= 0) return "00:00";
	const total = Math.floor(seconds);
	const minutes = String(Math.floor(total / 60)).padStart(2, "0");
	return `${minutes}:${String(total % 60).padStart(2, "0")}`;
}

/**
 * 用户手势里的「预取」：先把当前要播的歌的地址弄到元素上。
 *
 * `<audio preload="none">` 在没播过之前完全不会联网，所以「点播放等 3–4 秒才响」。
 * 在页面里任何一次用户手势里调它，地址就会提前落在元素上，之后点播放是瞬发的。
 * 不播放、不改 wantPlay，只是把 src 换好；失败无所谓，真正播放时会再取一遍。
 */
export function prefetchTrack(): void {
	if (!audio || audio.currentSrc || player.pending) return;
	const index = player.currentIndex >= 0 ? player.currentIndex : 0;
	const track = tracks()[index];
	if (!track) return;
	const source = track.source === "qq" ? "&source=qq" : "";
	void fetch(
		`${player.apiBase}/song/?id=${encodeURIComponent(track.id)}${source}`,
	)
		.then((response) => (response.ok ? response.json() : null))
		.then((data) => {
			// 期间用户可能已经点了别的歌 / 退出了页面：只补「还空着」的元素
			if (!audio || audio.currentSrc || player.pending) return;
			if (!data?.playable || !data.url) return;
			if (tracks()[player.currentIndex]?.id !== track.id) return;
			audio.src = data.url;
			audio.preload = "auto";
		})
		.catch(() => {
			/* 预取失败不算事，点播放时会再取 */
		});
}

export function showNotice(message: string): void {
	player.notice = message;
	clearTimeout(noticeTimer);
	noticeTimer = setTimeout(() => {
		player.notice = "";
	}, 4000);
}

export async function loadLibrary(): Promise<void> {
	player.loading = true;
	player.loadError = "";

	const results = await Promise.allSettled(
		player.playlists.map(async (ref): Promise<LoadedPlaylist> => {
			const source: MusicSource = ref.source === "qq" ? "qq" : "netease";
			// 歌单 id 两家同形，来源只能靠显式参数；netease 也带上，省得服务端缺省逻辑以后变化时踩坑
			const response = await fetch(
				`${player.apiBase}/playlist/?id=${encodeURIComponent(ref.id)}&source=${source}`,
			);
			const data = await response.json().catch(() => null);
			if (!response.ok)
				throw new Error(data?.error ?? `HTTP ${response.status}`);
			return {
				ref: {
					id: String(data.playlist.id),
					name: ref.name || data.playlist.name,
					source,
				},
				source,
				meta: data.playlist as PlaylistMeta,
				tracks: (data.tracks ?? []) as Track[],
				trialIds: (data.trialIds ?? []) as string[],
				filtered: Number(data.filtered ?? 0),
				filteredApplied: Boolean(data.filteredApplied),
				truncated: Boolean(data.truncated),
			};
		}),
	);

	player.library = results.flatMap((result) =>
		result.status === "fulfilled" ? [result.value] : [],
	);
	player.failedNames = player.playlists.flatMap((ref, index) => {
		if (results[index].status !== "rejected") return [];
		// 两家的 id 都是纯数字，加载失败时只报 id 分不清是谁，带上来源
		const name = ref.name || ref.id;
		return [ref.source === "qq" ? `${name}（QQ 音乐）` : name];
	});
	player.loading = false;

	if (player.library.length === 0) {
		player.loadError = "歌单没能加载出来，多半是上游接口抽风了。";
		return;
	}
	restoreSession();
}

function restoreSession(): void {
	// 电台开着的时候进 /music/，不该被上次听的那首歌顶掉
	if (player.queue) return;

	// 存的是 playlistKey()（`netease:` / `qq:` 前缀）。老版本只存裸 id，
	// 认不出来就当没存过，回落到第一个歌单。
	const saved = storage()?.getItem(STORAGE.playlist);
	const target =
		player.library.find((item) => playlistKey(item.ref) === saved) ??
		player.library[0];
	player.activeId = playlistKey(target.ref);

	// 恢复上次听的歌，但绝不自作主张播放：浏览器会拦带声音的自动播放，
	// 而且刚进页面就被塞一耳朵也不是什么好体验。
	const savedTrack = storage()?.getItem(STORAGE.track);
	const index = target.tracks.findIndex((track) => track.id === savedTrack);
	player.currentIndex = index >= 0 ? index : target.tracks.length > 0 ? 0 : -1;
	if (player.currentIndex >= 0) void prepareTrack(player.currentIndex, false);
	// 恢复完立刻预取一次：如果这次进页面本身已经在用户手势里（比如从聊天里的链接点进来），
	// 地址就能提前落到元素上。不在手势里也没关系，它只是换 src、不播放。
	prefetchTrack();
}

/** 每次 prepareTrack 自增：用户中途切歌时，还在念的旧串词要能被认出来丢掉 */
let prepareGeneration = 0;
/** 已经念过串词的曲目 —— 队列循环回第一首时不重复念 */
const spokenIntros = new Set<string>();

export async function prepareTrack(
	index: number,
	autoplay: boolean,
	depth = 0,
): Promise<void> {
	const track = tracks()[index];
	if (!track) return;

	const generation = ++prepareGeneration;
	player.currentIndex = index;
	player.pending = true;
	storage()?.setItem(STORAGE.track, track.id);
	if (autoplay) {
		player.currentTime = 0;
		player.liveDuration = 0;
		player.wantPlay = true;
	}

	// 电台：先念串词再放歌。取地址（上游 3–4s）和念串词并行，
	// 串行的话「等 4 秒 → 再等 25 秒才听到歌」，没人受得了。
	// 浏览器要求出声必须在用户手势里发起，所以这一步只在点播放卡那一轮成立
	// （autoplay=true）；队列自动接下一首时用的是同一个用户手势的授权。
	const intro = autoplay && player.queue ? radioIntroFor(index) : "";
	// 队列循环回第一首时不再念一遍：同一段话听第二次很烦
	const shouldSpeak = Boolean(intro) && !spokenIntros.has(track.id);
	// 云端语音要等 1–2 秒合成，等到 mp3 回来时手势早没了，<audio> 会被拦。
	// 所以在点击那一轮先把（歌与语音共用的）静音授权铺好。
	// 只在 autoplay 这一轮做：队列自动接下一首时没有新的用户手势，云语音会被
	// 浏览器拦下，正好回落到浏览器合成（它按同一手势的授权还能出声）。
	let introDone: Promise<void> = Promise.resolve();
	if (autoplay) {
		unlockSpeech();
		// 元素上还没有地址：铺一遍静音占位，把「播过」的身份续上，等地址回来再顶替。
		// 已经有地址（比如从暂停恢复）就别换 src —— 换了会把当前这首歌掐掉重来。
		if (!audio?.currentSrc) unlockAudio();
	}
	if (shouldSpeak) {
		spokenIntros.add(track.id);
		// 切歌时前面的 prepareTrack 可能还在等地址，先把旧串词掐掉再念新的
		cancelSpeech();
		introDone = speak(intro);
	}

	try {
		// source 只在 QQ 曲目时才带：老歌单的 track 没有这个字段，
		// 多传一个 source=netease 也没坏处，但不传更贴近原来的请求
		const source = track.source === "qq" ? "&source=qq" : "";
		const response = await fetch(
			`${player.apiBase}/song/?id=${encodeURIComponent(track.id)}${source}`,
		);
		const data = await response.json().catch(() => null);
		if (!response.ok) throw new Error(data?.error ?? `HTTP ${response.status}`);

		if (!data?.playable || !data.url) {
			markDead(track, depth);
			return;
		}

		if (audio) {
			// 预取已经把这个地址放上去了就别再赋一次：重复赋值会触发 emptied + 重新加载，
			// 用户点播放那一下的起播反而被推迟
			if (audio.currentSrc !== data.url) audio.src = data.url;
			audio.volume = player.muted ? 0 : player.volume;
		}
		void loadLyric(track);

		// 免费账号下的会员曲目只有 30 秒试听，不说明白会以为播放器坏了
		if (data.trial) {
			showNotice(`《${track.name}》是会员曲目，只能试听 30 秒`);
		}
		updateMediaSession(track);

		// 只是恢复 / 预取地址（没要求播放）：到这儿就结束，地址留着等用户点
		if (!player.wantPlay || !audio) {
			player.playing = false;
			return;
		}

		// 等串词念完再起歌。地址已经先取到了，所以这里的等待只影响出声，
		// 不会把「点了没反应」放大成十几秒。
		if (shouldSpeak) {
			await introDone;
			// 念串词期间用户切了歌：这一首别硬塞给人家
			if (generation !== prepareGeneration) return;
			// 念串词期间用户按了暂停：不想听了，别自顾自起歌
			if (!player.wantPlay) return;
		}

		try {
			await audio.play();
		} catch {
			player.playing = false;
			showNotice("浏览器拦住了自动播放，点一下播放键继续");
		}
	} catch (error) {
		showNotice(
			`这首歌没取到播放地址：${error instanceof Error ? error.message : "未知错误"}`,
		);
	} finally {
		player.pending = false;
	}
}

// 歌单可用性在拉取时已经探过一轮，但播放地址会过期、会员状态也会变，
// 真播不出来就把这首标记掉并顺着往下跳；depth 保证最多跳完一整圈就停手。
function markDead(track: Track, depth: number): void {
	if (!player.deadTracks.includes(track.id)) {
		player.deadTracks = [...player.deadTracks, track.id];
	}
	showNotice(`《${track.name}》暂时放不了，已跳过`);
	player.pending = false;
	player.wantPlay = false;
	// 整队都放不了时 advance 会原地打转，电台要能退出来而不是死循环
	if (onlyDead()) {
		if (player.queue) stopRadio();
		return;
	}
	if (depth + 1 < tracks().length) advance(1, depth + 1);
}

function onlyDead(): boolean {
	const list = tracks();
	return (
		list.length > 0 &&
		list.every((track) => player.deadTracks.includes(track.id))
	);
}

/**
 * 开一个电台队列 —— 聊天里的播放卡点下来的时候调用。
 *
 * 必须是**用户手势里同步调用**才有效：浏览器不允许没有手势的出声，
 * 而这里紧跟着的 prepareTrack(autoplay=true) 会念串词、放歌。
 */

/**
 * 用一段静音把 <audio> 元素「解锁」。
 *
 * 必须在用户手势里同步执行。电台的流程是「等地址（3–4s）→ 念串词（20–30s）→ 放歌」，
 * 一路 await 下去早就丢了手势，浏览器会把 play() 拦掉。先在手势里真放一次静音，
 * 之后同一个元素换 src 再 play() 就不会被当成自动播放。
 *
 * 静音要够长（见 silent-audio.ts）：几字节的那种会立刻 ended，等地址那几秒里
 * 元素就回到了「没播过」，移动端尤其容易因此又把授权收回。
 */
const SILENT_WAV = silentWavDataUri(30);

function unlockAudio(): void {
	if (!audio) return;
	try {
		audio.src = SILENT_WAV;
		void audio.play().catch(() => {
			/* 解锁失败就等用户自己点播放键，不该影响后续流程 */
		});
	} catch {
		/* 忽略 */
	}
}

export function playRadio(queue: RadioQueue, startIndex = 0): void {
	const list = queue.tracks;
	if (!list.length) return;

	unlockAudio();
	player.queue = queue;
	spokenIntros.clear();
	player.deadTracks = [];
	// 这里**不能** removeAttribute("src")：静音解锁的 src 要留着占住「播过」的身份，
	// 等 prepareTrack 把真地址写上来再换。先摘掉 src 会触发一次 emptied，
	// 有的浏览器随即把授权状态收回去，后面 play() 又被拦。
	audio?.pause();
	player.currentIndex = -1;
	void prepareTrack(Math.max(0, Math.min(startIndex, list.length - 1)), true);
}

/** 退出电台，回到上次的歌单 */
export function stopRadio(): void {
	if (!player.queue) return;
	cancelSpeech();
	player.queue = null;
	player.currentIndex = -1;
	player.currentTime = 0;
	player.liveDuration = 0;
	player.deadTracks = [];
	spokenIntros.clear();
	audio?.pause();
	audio?.removeAttribute("src");
	player.playing = false;
	const target =
		player.library.find((item) => playlistKey(item.ref) === player.activeId) ??
		player.library[0];
	if (target) {
		player.activeId = playlistKey(target.ref);
		player.currentIndex = target.tracks.length > 0 ? 0 : -1;
		if (player.currentIndex >= 0) void prepareTrack(player.currentIndex, false);
	}
}

export function advance(step: 1 | -1, depth = 0): void {
	const list = tracks();
	if (list.length === 0) return;

	// 电台必须按顺序走：每首的串词是照着上一首写的，打乱了会前后不接
	if (player.queue) {
		let index = player.currentIndex;
		for (let i = 0; i < list.length; i++) {
			index = (index + step + list.length) % list.length;
			if (!player.deadTracks.includes(list[index]?.id ?? "")) break;
		}
		void prepareTrack(index, true, depth);
		return;
	}

	if (player.mode === "shuffle" && list.length > 1) {
		let index = player.currentIndex;
		for (let i = 0; i < 12 && index === player.currentIndex; i++) {
			index = Math.floor(Math.random() * list.length);
		}
		void prepareTrack(index, true, depth);
		return;
	}

	let index = player.currentIndex;
	for (let i = 0; i < list.length; i++) {
		index = (index + step + list.length) % list.length;
		if (!player.deadTracks.includes(list[index]?.id ?? "")) break;
	}
	void prepareTrack(index, true, depth);
}

export function togglePlay(): void {
	if (player.currentIndex < 0 && tracks().length > 0) {
		void prepareTrack(0, true);
		return;
	}
	// 按暂停 = 全都静下来，串词也一起掐掉（不然会出现「歌停了嘴还在说」）
	if (!audio?.paused) cancelSpeech();

	// 还在取地址 / 等串词：用户这一下点击被他当成了「开始播放」。
	// 光对元素 play() 没用（src 还是空的，或者地址马上会被换掉），记一个待播放，
	// 让正在跑的 prepareTrack 念完串词后接着放 —— 否则这一下点空了，要再点一次。
	if (player.pending) {
		if (player.wantPlay) {
			// 还没开唱就想停：账上的「待播放」划掉，串词也一起掐掉，
			// prepareTrack 念完时会看到 wantPlay=false 而不再起歌
			player.wantPlay = false;
			player.pending = false;
			cancelSpeech();
			audio?.pause();
		} else {
			player.wantPlay = true;
		}
		return;
	}

	if (!audio) return;
	if (audio.paused) {
		player.wantPlay = true;
		// 元素上还没有地址（刚刷新、歌单还没回来）：走正常取地址流程，别在这里空 play()。
		// 取地址期间的重入由 player.pending 挡住（见上面的分支）。
		if (!audio.currentSrc) {
			const index = player.currentIndex >= 0 ? player.currentIndex : 0;
			if (tracks().length > 0) void prepareTrack(index, true);
			return;
		}
		// 地址已经在元素上了，同一轮手势里直接 play() 就行。
		// 注意不能用 unlockAudio() —— 它会把 src 换成静音，把当前这首歌顶掉。
		void audio.play().catch(() => showNotice("播放失败，稍后再试"));
	} else {
		// 手动暂停：清掉待播放，免得正在等的那一轮又自己响起来
		player.wantPlay = false;
		audio.pause();
	}
}

export function handleEnded(): void {
	if (player.mode === "single") {
		// 单曲循环直接回到开头，不走 seekTo —— 那个函数带「拖完就播」的副作用
		player.seekValue = 0;
		player.seeking = false;
		player.currentTime = 0;
		if (audio && Number.isFinite(audio.duration)) audio.currentTime = 0;
		void audio?.play();
		return;
	}
	advance(1);
}

export function seekTo(time: number): void {
	player.seekValue = time;
	player.seeking = false;
	player.currentTime = time;
	if (audio && Number.isFinite(audio.duration)) audio.currentTime = time;
	// 拖进度条时元素可能还没播过（刷新后）或正暂停：用户这一下就是「放这里」，
	// 别让他拖完还得再点一次播放
	if (player.currentIndex >= 0 && audio) {
		player.wantPlay = true;
		if (audio.paused) void audio.play().catch(() => {});
	}
}

export function seekBy(delta: number): void {
	const base = audio?.currentTime ?? player.currentTime;
	seekTo(Math.max(0, Math.min(duration() || 0, base + delta)));
}

export function cycleMode(): void {
	player.mode = MODES[(MODES.indexOf(player.mode) + 1) % MODES.length];
	storage()?.setItem(STORAGE.mode, player.mode);
}

export function setVolume(value: number): void {
	player.volume = value;
	player.muted = false;
	storage()?.setItem(STORAGE.volume, String(value));
}

export function toggleMute(): void {
	player.muted = !player.muted;
}

export function toggleLyrics(): void {
	player.showLyrics = !player.showLyrics;
}

/** 参数是 playlistKey()：`<source>:<id>` */
export function switchPlaylist(id: string): void {
	// 手动换歌单 = 退出电台
	if (player.queue) {
		player.queue = null;
		spokenIntros.clear();
		cancelSpeech();
	}
	if (id === player.activeId) return;
	const target = player.library.find((item) => playlistKey(item.ref) === id);
	if (!target) return;

	audio?.pause();
	player.activeId = id;
	storage()?.setItem(STORAGE.playlist, id);
	player.lyric = "";
	player.tlyric = "";
	// 换歌单先把上一首松开，免得它还挂在 audio 上
	audio?.removeAttribute("src");
	player.currentIndex = target.tracks.length > 0 ? 0 : -1;
	player.currentTime = 0;
	player.liveDuration = 0;
	if (player.currentIndex >= 0) void prepareTrack(player.currentIndex, false);
}

async function loadLyric(track: Track): Promise<void> {
	const id = track.id;
	player.lyric = "";
	player.tlyric = "";
	try {
		const source = track.source === "qq" ? "&source=qq" : "";
		const response = await fetch(
			`${player.apiBase}/lyric/?id=${encodeURIComponent(id)}${source}`,
		);
		if (!response.ok) return;
		const data = await response.json();
		// 切歌够快时晚到的响应不能盖掉新歌的歌词
		if (tracks()[player.currentIndex]?.id !== id) return;
		player.lyric = data.lyric ?? "";
		player.tlyric = data.tlyric ?? "";
	} catch {
		// 歌词拿不到就不显示，别因此打扰正在播的歌
	}
}

function updateMediaSession(track: Track): void {
	if (typeof navigator === "undefined" || !("mediaSession" in navigator))
		return;
	navigator.mediaSession.metadata = new MediaMetadata({
		title: track.name,
		artist: track.artists,
		album: track.album || activePlaylist()?.meta.name || "",
		artwork: track.cover ? [{ src: track.cover, sizes: "500x500" }] : [],
	});
}
