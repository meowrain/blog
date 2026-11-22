/**
 * `radio_play` 的工具结果 → 播放卡数据。
 *
 * 返回体（见 agents/assistant/_radio.ts）：
 * {
 *   card: {
 *     title: "深夜代码电台",
 *     tracks: [{ id, name, artists, cover, duration, source?, trial?, intro }]
 *   },
 *   rejected?: string[],
 *   warning?: string
 * }
 *
 * 解析失败就返回 null，不出卡片 —— 原始内容还在「查看返回内容」里。
 */

/**
 * 曲库：网易云的 id 是纯数字，QQ 音乐是 base62 的 songmid。
 * 播放 / 歌词接口靠它分流 —— 也正因为两种 id 形状不重叠，不带它时上游也能按形状认出来。
 */
export type RadioSource = "netease" | "qq";

export interface RadioTrack {
	id: string;
	name: string;
	artists: string;
	cover: string;
	/** 秒 */
	duration: number;
	source: RadioSource;
	trial: boolean;
	intro: string;
}

export interface RadioCard {
	title: string;
	tracks: RadioTrack[];
}

function str(value: unknown): string {
	return typeof value === "string" ? value.trim() : "";
}

/**
 * 缺 source 时按 id 形状兜底：纯数字是网易云，其余（base62 的 songmid）是 QQ。
 * 老对话里存下的播放卡没有这个字段，重新渲染时也不能因此放不出歌。
 */
function readSource(value: unknown, id: string): RadioSource {
	if (value === "qq" || value === "netease") return value;
	return /^\d+$/.test(id) ? "netease" : "qq";
}

/** 秒 → m:ss，播放卡上显示时长用 */
export function formatDuration(seconds: number): string {
	if (!Number.isFinite(seconds) || seconds <= 0) return "";
	const total = Math.floor(seconds);
	return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

export function toolRadioCard(content?: string): RadioCard | null {
	if (!content) return null;
	try {
		const parsed = JSON.parse(content);
		const rawTracks = parsed?.card?.tracks;
		if (!Array.isArray(rawTracks)) return null;

		const seen = new Set<string>();
		const tracks: RadioTrack[] = [];
		for (const item of rawTracks) {
			const id = str(item?.id);
			const name = str(item?.name);
			// 没有 id 或歌名的条目播不了，直接丢掉
			if (!id || !name || seen.has(id)) continue;
			seen.add(id);
			tracks.push({
				id,
				name,
				artists: str(item?.artists),
				cover: str(item?.cover),
				duration: Number(item?.duration) || 0,
				source: readSource(item?.source, id),
				trial: Boolean(item?.trial),
				intro: str(item?.intro),
			});
		}
		if (!tracks.length) return null;

		return { title: str(parsed?.card?.title) || "电台", tracks };
	} catch {
		return null;
	}
}

/** 播放卡 → 播放器队列。duration 是秒，Track 里要毫秒。 */
export function toRadioQueue(card: RadioCard) {
	return {
		title: card.title,
		tracks: card.tracks.map((track) => ({
			id: track.id,
			source: track.source,
			name: track.name,
			artists: track.artists || "未知歌手",
			album: "",
			cover: track.cover,
			duration: track.duration * 1000,
		})),
		intros: card.tracks.map((track) => track.intro),
	};
}

/**
 * 从**正文**里捞回一张播放卡。
 *
 * 出过一次事故：模型把 radio_play 的调用写成了正文里的 DSML 参数体，
 * 服务端只删了标记、没吞参数值，于是一整段 `[{"id":…,"name":…,"artist":…,"note":…}]`
 * 落进正文里 —— 歌单变成一坨 JSON，播放卡也不出。服务端已经改成整块吞掉
 * （见 agents/_shared.ts），但**已经存进会话历史**的旧消息还在。
 *
 * 所以正文看起来是「一整段曲目 JSON」时，就地还原成播放卡。判定刻意保守：
 * 必须是整段只有一个数组、每项都有 id 与歌名，并且至少带上歌手 / 来源 / 串词之一，
 * 普通的技术回答永远不会撞上。
 */
export function strayRadioCard(content?: string): RadioCard | null {
	const text = (content ?? "").trim();
	if (!text.startsWith("[") || !text.endsWith("]")) return null;

	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return null;
	}
	if (!Array.isArray(parsed) || !parsed.length) return null;

	const tracks: RadioTrack[] = [];
	const seen = new Set<string>();
	let musical = 0;
	for (const item of parsed) {
		if (!item || typeof item !== "object") return null;
		const record = item as Record<string, unknown>;
		const id = str(record.id);
		const name = str(record.name);
		if (!id || !name) return null;
		const artists = str(record.artists) || str(record.artist);
		const intro = str(record.intro) || str(record.note);
		if (artists || intro || record.source) musical += 1;
		if (seen.has(id)) continue;
		seen.add(id);
		tracks.push({
			id,
			name,
			artists,
			cover: str(record.cover),
			duration: Number(record.duration) || 0,
			source: readSource(record.source, id),
			trial: Boolean(record.trial),
			intro,
		});
	}
	// 一首歌的样子都没有：那是别的 JSON 数组（检索结果之类），别硬画成电台
	if (!tracks.length || musical * 2 < tracks.length) return null;

	return { title: "电台", tracks };
}
