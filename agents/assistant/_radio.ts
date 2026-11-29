import type { ToolDef, ToolResult } from '../_agent-loop';
import { artistMusic, rememberTracks, searchMusic, type MusicHit } from '../_music';
import { collectAmbience, describeAmbience, type Ambience } from '../_ambience';

/**
 * `/assistant` 的电台工具 —— 三条：`radio_tracks` 找歌，`radio_ambience` 看此刻的
 * 位置 / 天气 / 时间，`radio_play` 出播放卡。
 *
 * 为什么分成几步而不是一条：
 * - 找歌可以来回搜（换关键词、换歌手），结果不用呈现给访客；
 * - 环境信息要查外部接口，和找歌是两件独立的事，分开模型可以只查需要的那部分；
 * - 出卡需要模型为**每一首**写一句串词，那是它的活儿，不是搜索接口的活儿。
 * 合成一条的话，模型只能在拿到结果的同一轮里硬塞串词，搜错了也得带着错误答案出卡。
 *
 * ## 串词里的「此刻、你那儿」
 *
 * 串词是照着一首歌临场说的，最像电台的是它知道「现在几点、外面什么天气、你大概在哪个城市」。
 * 这些**只能由服务端查好再交给模型**（见 agents/_ambience.ts）：
 * - 位置来自平台注入的 `context.geo`（EdgeOne 按访客 IP 解析），拿不到才用 ipwho.is 兜底；
 * - 天气来自 wttr.in 的当前天气；
 * - 时间按位置所在时区算。
 * 模型没听过歌、更看不到窗外，让它自己写天气一定是编的。工具结果里会明确写「哪项没查到」，
 * 模型据此决定不提，而不是拿想象补上。
 *
 * ## 曲库
 *
 * 搜索走 `source=all`：网易云 + QQ 各问一遍再合并（见 agents/_music.ts 与
 * cloud-functions/_qqmusic.js）。两家的免费曲库不重合，只问一家会让
 * 「毛不易」「周杰伦」这类歌手里总有一半永远搜不到。结果里的 `source`
 * 只标注来源，出卡时原样带上，前端按它分流取播放地址。
 *
 * ## 这个电台的天花板（写在这里，免得以后有人以为它更聪明）
 *
 * 搜索接口按字面匹配，模型没听过这些歌，也没有音频特征。所以：
 * - 能做的：按歌手、歌名、题材词精确取歌，用搜索结果、歌词开头、此刻的时间和天气写串词；
 * - 不能做的：判断一首歌"是不是适合写代码"，也不能说"这首副歌很抓耳"。
 * 系统提示里对模型有同样的约束（见 index.ts 的 RADIO_RULES）。
 */

/** 串词长度上限：念出来 20–30 秒，等歌开始的耐心差不多就这么多 */
const MAX_INTRO_CHARS = 140;
/** 一次出卡最多几首 */
const MAX_PICKS = 8;
/** 一次搜索最多几首 */
const MAX_LIMIT = 12;
const DEFAULT_LIMIT = 8;

/** 找歌 / 出卡共用的会话状态 —— id 白名单就靠它 */
export interface RadioCtx {
	origin: string;
	/** 本次请求里真实搜到过的曲目（id → 曲目） */
	heard: Map<string, MusicHit>;
	/** 平台注入的地理信息（EdgeOne 的 context.geo），可为空 */
	geo?: unknown;
	/** 访客 IP，平台没给 geo 时兜底定位用 */
	clientIp?: string;
	/** 浏览器上报的时区（Intl 的 IANA 名），位置查不到时用它算当地时间 */
	timezone?: string;
	/** 本次请求里已经查到的环境信息，第二次调用直接复用，不重复打外部接口 */
	ambience?: Ambience;
	signal?: AbortSignal;
}

function toResult(hit: MusicHit): Record<string, unknown> {
	return {
		id: hit.id,
		name: hit.name,
		artists: hit.artists,
		...(hit.album ? { album: hit.album } : {}),
		duration: Math.round(hit.duration / 1000),
		...(hit.source ? { source: hit.source } : {}),
		...(hit.trial ? { trial: true } : {}),
		...(hit.sameName ? { sameName: true } : {}),
		...(hit.lyric ? { lyric: hit.lyric } : {}),
	};
}

const SEARCH_HINT =
	'这些是网易云 / QQ 音乐里真实存在、且确认能播放的曲目（source 标了来自哪家，id 原样带回即可）。' +
	'"适合XX"这类题材词按字面匹配，结果往往跑偏；要按氛围选歌，先用 web_search 查"XX 风格 歌手 推荐"，' +
	'拿到具体的歌手名/歌名再回来搜。挑好后用 radio_play 出播放卡，每首配一句串词；' +
	'写串词前可以先用 radio_ambience 看看此刻的位置、天气和时间。';

async function radioTracks(args: Record<string, unknown>, ctx: unknown): Promise<ToolResult> {
	const state = ctx as RadioCtx;
	const mode = typeof args.mode === 'string' ? args.mode.trim().toLowerCase() : 'search';
	const query = typeof args.query === 'string' ? args.query.trim() : '';

	const limitRaw = Number(args.limit);
	const limit =
		Number.isFinite(limitRaw) && limitRaw > 0
			? Math.min(Math.trunc(limitRaw), MAX_LIMIT)
			: DEFAULT_LIMIT;

	try {
		// 模型经常只传 artist、不传 mode（线上实测：{"artist":"洛天依"} 被当成
		// 关键词搜索，然后报「缺少 query 参数」）。给了歌手名就等于要按歌手找。
		const artistArg = typeof args.artist === 'string' ? args.artist.trim() : '';
		if (mode !== 'artist' && artistArg && !query) {
			return radioTracks({ ...args, mode: 'artist' }, ctx);
		}

		if (mode === 'artist') {
			const name = typeof args.artist === 'string' ? args.artist.trim() : query;
			if (!name) {
				return { summary: '缺少歌手名', content: JSON.stringify({ error: 'mode=artist 需要 artist 或 query' }) };
			}
			const found = await artistMusic({ origin: state.origin, name, limit, signal: state.signal });
			if (!found.results.length) {
				return {
					summary: `没找到歌手「${name}」的歌`,
					content: JSON.stringify({
						query: name,
						count: 0,
						hint:
							'没搜到这个歌手，或者他的歌在这儿都放不了。换成歌手全名再试一次，' +
							'或者改用 mode:"search" 按歌名找。',
					}),
				};
			}
			rememberTracks(state.heard, found.results);
			return {
				summary: `「${found.artist?.name || name}」取了 ${found.results.length} 首`,
				content: JSON.stringify({
					artist: found.artist?.name || name,
					count: found.results.length,
					results: found.results.map(toResult),
					hint: SEARCH_HINT,
				}),
			};
		}

		if (mode !== 'search') {
			return {
				summary: `未知的 mode：${mode}`,
				content: JSON.stringify({ error: 'mode 只能是 search / artist', hint: '按关键词找用 search，按歌手找用 artist。' }),
			};
		}

		if (!query) {
			return { summary: '缺少 query 参数', content: JSON.stringify({ error: 'mode=search 需要 query' }) };
		}

		// 默认带歌词：模型没听过歌，只给歌名写出来的串词全是"希望你喜欢"
		const wantLyric = args.lyric !== false;
		const found = await searchMusic({ origin: state.origin, query, limit, lyric: wantLyric, signal: state.signal });
		if (!found.results.length) {
			return {
				summary: `搜「${query}」没有能放的歌`,
				content: JSON.stringify({
					query,
					count: 0,
					hint:
						'搜出来要么没有结果，要么都不能播放（无版权/下架）。换个说法再搜一次，' +
						'换成歌手名试试（mode:"artist"），或者先用 web_search 查一下这位歌手叫什么。两三次都不行就如实告诉访客。',
				}),
			};
		}

		rememberTracks(state.heard, found.results);
		return {
			summary: `搜「${query}」得到 ${found.results.length} 首能放的`,
			content: JSON.stringify({
				query,
				count: found.results.length,
				...(found.found && found.found > found.results.length
					? { note: `上游共 ${found.found} 条，其余不能播放已滤掉` }
					: {}),
				results: found.results.map(toResult),
				hint: SEARCH_HINT,
			}),
		};
	} catch (e) {
		const message = (e as Error).message || String(e);
		return {
			summary: `音乐搜索失败：${message.slice(0, 60)}`,
			content: JSON.stringify({
				error: message,
				hint: '音乐接口这次没通。换一次关键词可以再试；连续失败就如实告诉访客电台暂时用不了，不要编歌名。',
			}),
		};
	}
}

/** 串词收口：压平换行、砍到 TTS 友好的长度 */
function cleanIntro(raw: unknown): string {
	if (typeof raw !== 'string') return '';
	const text = raw.replace(/\s+/g, ' ').trim();
	// 用 Array.from 按码点截，直接 slice 会把 emoji / 生僻字切成半个
	const chars = Array.from(text);
	return chars.length > MAX_INTRO_CHARS ? `${chars.slice(0, MAX_INTRO_CHARS - 1).join('')}…` : text;
}

async function radioAmbience(_args: Record<string, unknown>, ctx: unknown): Promise<ToolResult> {
	const state = ctx as RadioCtx;
	try {
		// 同一轮请求里只查一次：模型可能每首歌前都来问一句，没必要反复打上游
		if (!state.ambience) {
			const { ambience } = await collectAmbience({
				geo: state.geo,
				ip: state.clientIp,
				timezoneHint: state.timezone,
				signal: state.signal,
			});
			state.ambience = ambience;
		}
		const ambience = state.ambience;
		const hasPlace = Boolean(ambience.place?.city);
		const hasWeather = Boolean(ambience.weather);
		const hasTime = Boolean(ambience.time);

		const missing: string[] = [];
		if (!hasPlace) missing.push('位置');
		if (!hasWeather) missing.push('天气');
		if (!hasTime) missing.push('时间');

		if (!hasPlace && !hasWeather && !hasTime) {
			return {
				summary: '没查到当地环境',
				content: JSON.stringify({
					error: '位置、天气、时间都没拿到',
					hint: '串词就按歌本身写，别提天气和你所在的城市，也不要用"这么晚了"这类假装知道时间的说法。',
				}),
			};
		}

		return {
			summary: describeAmbience(ambience),
			content: JSON.stringify({
				...(ambience.place
					? {
							place: {
								city: ambience.place.city,
								...(ambience.place.region ? { region: ambience.place.region } : {}),
								...(ambience.place.country ? { country: ambience.place.country } : {}),
							},
						}
					: {}),
				...(ambience.weather
					? {
							weather: {
								condition: ambience.weather.label,
								temperature: `${ambience.weather.tempC}°C`,
								feelsLike: `${ambience.weather.feelsC}°C`,
								humidity: `${ambience.weather.humidity}%`,
								wind: `${ambience.weather.windKmph}km/h`,
							},
						}
					: {}),
				...(ambience.time
					? {
							time: {
								local: ambience.time.local,
								weekday: ambience.time.weekday,
								hour: ambience.time.hour,
								part: ambience.time.part,
							},
						}
					: {}),
				...(missing.length ? { missing } : {}),
				hint:
					'这些是服务端此刻查到的真实信息，写串词时可以用。' +
					'city 只到城市级，别说得更具体（不要编街道、地标）；' +
					'missing 里的项没有数据，绝不要编造 —— 不要猜天气，也不要假装知道没告诉你的时刻。' +
					'位置、天气与这一首的气质不搭时可以不提，别硬塞。',
			}),
		};
	} catch (e) {
		const message = (e as Error).message || String(e);
		return {
			summary: '环境信息查询失败',
			content: JSON.stringify({
				error: message,
				hint: '这次没查到位置 / 天气 / 时间，串词按歌本身写，不要编造天气和时刻。',
			}),
		};
	}
}

interface Pick {
	id: string;
	intro: string;
	track: MusicHit;
}

/** 取第一个是数组的参数名：`picks` 是文档里的正名，其余是模型自作主张的别名 */
function readPickList(args: Record<string, unknown>): unknown[] {
	for (const key of ['picks', 'tracks', 'songs', 'items']) {
		const value = args[key];
		if (Array.isArray(value)) return value;
		// 参数被当成字符串塞进来（DSML 的 string="true"，或模型自己 stringify 了一遍）
		if (typeof value === 'string' && value.trim().startsWith('[')) {
			try {
				const parsed = JSON.parse(value);
				if (Array.isArray(parsed)) return parsed;
			} catch {
				// 不是合法 JSON 就当没给
			}
		}
	}
	return [];
}

/**
 * 按 id 之外再按「歌名 + 歌手」兜一层。
 *
 * 模型偶尔会把曲目原样抄成对象（带 name / artist），id 抄错一位也是常事 —— 只认 id
 * 的话整卡就空了。名字匹配只在本轮真的搜到过的曲目里找（state.heard），
 * 所以不会凭空放出一首没出现过的歌。
 */
function resolveTrack(heard: Map<string, MusicHit>, id: string, name: string, artist: string): MusicHit | undefined {
	const byId = id ? heard.get(id) : undefined;
	if (byId) return byId;
	if (!name) return undefined;
	const wanted = name.trim().toLowerCase();
	const who = artist.trim().toLowerCase();
	for (const hit of heard.values()) {
		if (hit.name.trim().toLowerCase() !== wanted) continue;
		if (who && !hit.artists.toLowerCase().includes(who)) continue;
		return hit;
	}
	return undefined;
}

async function radioPlay(args: Record<string, unknown>, ctx: unknown): Promise<ToolResult> {
	const state = ctx as RadioCtx;
	const rawPicks = readPickList(args);

	const picks: Pick[] = [];
	const rejected: string[] = [];
	for (const item of rawPicks) {
		if (picks.length >= MAX_PICKS) break;
		const record = (item ?? {}) as Record<string, unknown>;
		const id = String(record.id ?? record.songId ?? record.songmid ?? '').trim();
		const name = String(record.name ?? record.title ?? '').trim();
		// 串词的正名是 intro；模型用正文格式漏过 DSML 时写的是 note，一起收下
		const intro = cleanIntro(record.intro ?? record.note ?? record.say ?? '');
		const artist = String(record.artists ?? record.artist ?? '').trim();
		const track = resolveTrack(state.heard, id, name, artist);
		if (!track) {
			rejected.push(id || name || '(空 id)');
			continue;
		}
		// 同一首点两次就只留第一次
		if (picks.some((pick) => pick.track.id === track.id)) continue;
		picks.push({ id: track.id, intro, track });
	}

	if (!picks.length) {
		// 本轮一首都没搜到过（不是 id 抄错），这条提示对模型毫无帮助 ——
		// 它会以为换个 id 就行，然后继续盲目重试直到轮次耗尽。
		if (!state.heard.size) {
			return {
				summary: '还没搜过歌，出不了卡',
				content: JSON.stringify({
					error: '这次请求里还没有搜到任何曲目，radio_play 没有东西可放',
					hint: '先调 radio_tracks（mode:"search" 传 query，或 mode:"artist" 传 artist）搜到歌，再用结果里的 id 出卡。',
				}),
			};
		}
		return {
			summary: '没有可播的曲目',
			content: JSON.stringify({
				error: 'picks 里没有一首是本次真的搜到过的歌',
				rejected,
				hint:
					'id 必须来自 radio_tracks 的结果，不能自己拼。先用 radio_tracks 搜，然后把结果里的 id 原样带回来。',
			}),
		};
	}

	const missingIntro = picks.filter((pick) => !pick.intro).length;

	return {
		summary: `生成播放卡：${picks.length} 首${rejected.length ? `（${rejected.length} 个 id 无效已丢弃）` : ''}`,
		content: JSON.stringify({
			card: {
				title: typeof args.title === 'string' && args.title.trim() ? args.title.trim().slice(0, 40) : '电台',
				tracks: picks.map((pick) => ({
					id: pick.id,
					name: pick.track.name,
					artists: pick.track.artists,
					cover: pick.track.cover,
					duration: Math.round(pick.track.duration / 1000),
					...(pick.track.source ? { source: pick.track.source } : {}),
					...(pick.track.trial ? { trial: true } : {}),
					intro: pick.intro,
				})),
			},
			...(rejected.length ? { rejected } : {}),
			...(missingIntro ? { warning: `${missingIntro} 首没有串词，前端会直接放歌` } : {}),
			hint:
				'播放卡已经出现在对话里了。访客点了播放键才会出声，不要写成"正在为你播放"。' +
				'现在用一两句话说明这一批的思路，不要重复卡片里已有的串词。',
		}),
	};
}

export const RADIO_TOOLS: ToolDef[] = [
	{
		name: 'radio_tracks',
		description:
			'在网易云音乐和 QQ 音乐里搜歌（两家曲库互补，默认一起问），返回**确认能播放**的曲目' +
			'（无版权、下架、同名翻唱的废条目已经滤掉）。电台点歌的第一步。\n' +
			'- mode:"search"（默认）：按关键词找。歌名、歌手名很准；"适合写代码""下雨天听的"这类题材词只是字面匹配，' +
			'结果经常跑偏 —— 想要氛围，先用 web_search 查到具体的歌手/歌名，再回来搜。\n' +
			'- mode:"artist"：按歌手取热门歌，能播率比关键词搜索高，适合访客说"放点 XXX 的歌"。\n' +
			'每条结果带 id、歌名、歌手、时长和 source（netease / qq），默认还带开头两三句歌词 —— ' +
			'写串词请用它，不要凭空描述你没听过的旋律。id 原样带回 radio_play 即可，source 不用管。',
		parameters: {
			type: 'object',
			properties: {
				mode: { type: 'string', enum: ['search', 'artist'], description: 'search（默认）按关键词，artist 按歌手' },
				query: { type: 'string', description: 'mode=search 时的关键词：歌名、歌手名、"民谣 深夜"这类短语' },
				artist: { type: 'string', description: 'mode=artist 时的歌手名' },
				limit: { type: 'integer', description: `返回几首，默认 ${DEFAULT_LIMIT}，最多 ${MAX_LIMIT}` },
				lyric: { type: 'boolean', description: '是否带歌词片段，默认 true；只想看看有哪些歌时可以传 false 省上下文' },
			},
		},
		run: radioTracks,
	},
	{
		name: 'radio_ambience',
		description:
			'查访客此刻的环境：所在城市、当地天气和当地时间。生成串词前调用一次 —— ' +
			'串词如果能说出「现在这儿在下雨」「这么晚了」会更像现场，而这些数据你没法自己知道。\n' +
			'返回 place（城市，只到市级）、weather（天气、温度、体感、湿度、风速）、time（当地几点、星期几、时段）。' +
			'拿不到的部分会列在 missing 里，**那些就不要提**，不要编造。位置与氛围不搭时可以不用。',
		parameters: {
			type: 'object',
			properties: {},
		},
		run: radioAmbience,
	},
	{
		name: 'radio_play',
		description:
			'把选好的歌做成一张播放卡，每首配一句串词。访客点播放键后，前端会先念串词、再放歌。\n' +
			'id 必须原样来自 radio_tracks 的结果，否则会被丢掉。\n' +
			'串词 60–120 字最合适（念出来 20–30 秒），写成电台主持人开场的那种语气：' +
			'可以提歌名、歌手、歌词里的句子，也可以自然地带一句 radio_ambience 查到的此刻、当地天气；' +
			'**不要**说你听过、不要说旋律好不好听，也不要编造没查到的天气或时刻。',
		parameters: {
			type: 'object',
			properties: {
				title: { type: 'string', description: '这一期电台的标题，如「深夜代码电台」，最多 20 字' },
				picks: {
					type: 'array',
					description: `按播放顺序，最多 ${MAX_PICKS} 首`,
					items: {
						type: 'object',
						properties: {
							id: { type: 'string', description: 'radio_tracks 结果里的 id，原样复制' },
							intro: { type: 'string', description: `这一首的串词，60–120 字，最多 ${MAX_INTRO_CHARS} 字` },
						},
						required: ['id', 'intro'],
					},
				},
			},
			required: ['picks'],
		},
		run: radioPlay,
	},
];
