/**
 * 电台环境信息里的纯逻辑 —— 零 import，能被 `node --test` 直接加载。
 *
 * `agents/` 下的模块互相用的是无扩展名 import（`./_shared`），Node 的 ESM 解析器
 * 不认，所以整个目录在测试里加载不了。天气码翻译、时段判断、按平台 geo 取位置
 * 这些不碰网络的部分拆到这里，网络那半在 `_ambience.ts`。
 */

export interface GeoPlace {
	/** 城市名，如「深圳」 */
	city: string;
	/** 省 / 州，可空 */
	region: string;
	/** 国家名，如「中国」 */
	country: string;
	/** 纬度，保留上游精度 */
	lat: string;
	/** 经度 */
	lon: string;
	/** IANA 时区，如 Asia/Shanghai；空串表示未知 */
	timezone: string;
	/** 定位来源：edgeone / ip */
	source: 'edgeone' | 'ip';
}

export interface WeatherNow {
	/** 摄氏度 */
	tempC: number;
	/** 体感 */
	feelsC: number;
	/** 湿度百分比 */
	humidity: number;
	/** 风速 km/h */
	windKmph: number;
	/** WMO 天气码 */
	code: number;
	/** 中文天气短语，如「多云」「小雨」 */
	label: string;
}

export interface AmbienceTime {
	/** 「11月22日 21:04」 */
	local: string;
	/** 「星期日」 */
	weekday: string;
	/** 0–23 */
	hour: number;
	/** 凌晨 / 清晨 / 上午 / 中午 / 下午 / 傍晚 / 晚上 / 深夜 */
	part: string;
}

export interface Ambience {
	place?: GeoPlace;
	weather?: WeatherNow;
	time?: AmbienceTime;
}

/**
 * WMO 天气码 → 中文。wttr.in 的 weatherCode 用的就是这套编码
 * （113 晴 / 116 多云 / 296 小雨 …），取最常见的那些。
 */
const WMO_LABELS: Record<number, string> = {
	113: '晴',
	116: '多云',
	119: '阴',
	122: '阴',
	143: '薄雾',
	176: '阵雨',
	182: '雨夹雪',
	185: '冻毛毛雨',
	200: '雷阵雨',
	227: '风吹雪',
	230: '暴风雪',
	248: '雾',
	260: '冻雾',
	263: '毛毛雨',
	266: '毛毛雨',
	281: '冻毛毛雨',
	284: '冻毛毛雨',
	293: '小雨',
	296: '小雨',
	299: '中雨',
	302: '中雨',
	305: '大雨',
	308: '大雨',
	311: '冻雨',
	314: '冻雨',
	317: '雨夹雪',
	320: '雨夹雪',
	323: '小雪',
	326: '小雪',
	329: '中雪',
	332: '中雪',
	335: '大雪',
	338: '大雪',
	350: '冰粒',
	353: '阵雨',
	356: '强阵雨',
	359: '暴雨',
	362: '阵雨夹雪',
	365: '阵雨夹雪',
	368: '小阵雪',
	371: '大阵雪',
	374: '冰粒',
	377: '冰粒',
	386: '雷阵雨',
	389: '强雷阵雨',
	392: '雷阵雪',
	395: '强雷阵雪',
};

/** 天气码 → 中文短语；未知码按区间兜底，保证永远有话说 */
export function weatherLabel(code: number): string {
	if (WMO_LABELS[code]) return WMO_LABELS[code];
	if (!Number.isFinite(code)) return '天气不明';
	if (code >= 200 && code < 300) return '雷雨';
	if (code >= 300 && code < 400) return '雨雪';
	if (code >= 500 && code < 600) return '有雨';
	if (code >= 600 && code < 700) return '有雪';
	if (code >= 700 && code < 800) return '雾霾';
	return '天气不明';
}

/** 「凌晨 / 上午 / 深夜」这类时段词，串词的语气靠它 */
export function dayPart(hour: number): string {
	if (!Number.isFinite(hour)) return '';
	const h = ((Math.floor(hour) % 24) + 24) % 24;
	if (h < 5) return '凌晨';
	if (h < 8) return '清晨';
	if (h < 11) return '上午';
	if (h < 13) return '中午';
	if (h < 17) return '下午';
	if (h < 19) return '傍晚';
	if (h < 23) return '晚上';
	return '深夜';
}

/**
 * 把「现在几点」说成人话。
 *
 * timezone 拿不到就用 Asia/Shanghai（本站访客主体在国内）；时区名无效时 Intl 会抛，
 * 此时返回 undefined，由调用方把「时间」记为缺失 —— 宁可不说，也不说错。
 */
export function localTime(
	now: Date,
	timezone: string,
): AmbienceTime | undefined {
	const zone = timezone || 'Asia/Shanghai';
	try {
		const formatter = new Intl.DateTimeFormat('zh-CN', {
			timeZone: zone,
			hourCycle: 'h23',
			hour: '2-digit',
			minute: '2-digit',
			month: 'long',
			day: 'numeric',
			weekday: 'long',
		});
		const parts = Object.fromEntries(
			formatter.formatToParts(now).map((p) => [p.type, p.value]),
		);
		const hour = Number(parts.hour);
		if (!Number.isFinite(hour)) return undefined;
		const hourText = String(hour).padStart(2, '0');
		// Intl 给的 month/day 零件在不同浏览器里可能是「11月22日」也可能只是数字，
		// 这里自己拼单位，保证串词读到的是一个能直接念的日期
		const monthText = (parts.month ?? '').replace(/月$/, '');
		const dayText = (parts.day ?? '').replace(/日$/, '');
		const dateText = monthText && dayText ? `${monthText}月${dayText}日` : '';
		return {
			local: `${dateText} ${hourText}:${parts.minute ?? '00'}`.trim(),
			weekday: parts.weekday ?? '',
			hour,
			part: dayPart(hour),
		};
	} catch {
		return undefined;
	}
}

/** 上游字段可能是数字也可能是字符串，统一成去掉首尾空白的字符串 */
function pick(value: unknown): string {
	if (typeof value === 'string') return value.trim();
	if (typeof value === 'number' && Number.isFinite(value)) return String(value);
	return '';
}

/**
 * 从 EdgeOne 的 `context.geo` 里取位置。
 *
 * 平台在不同调用方式下字段名略有差别（`geoInfo` 里也是同样的兼容处理，见
 * cloud-functions/_stats-dimensions.js），这里额外取城市和经纬度 —— 天气按坐标查最稳，
 * 也避免国内地名在 wttr.in 里查不到。
 */
export function placeFromEdgeGeo(raw: unknown): GeoPlace | undefined {
	if (!raw || typeof raw !== 'object') return undefined;
	const outer = raw as Record<string, unknown>;
	const geo =
		outer.geo && typeof outer.geo === 'object'
			? (outer.geo as Record<string, unknown>)
			: outer;

	const city =
		pick(geo.cityName) ||
		pick(geo.city) ||
		pick(geo.regionName) ||
		pick(geo.region);
	const region = pick(geo.regionName) || pick(geo.region) || pick(geo.province);
	const country =
		pick(geo.countryName) || pick(geo.country) || pick(geo.countryCodeAlpha2);
	const lat = pick(geo.latitude) || pick(geo.lat);
	const lon = pick(geo.longitude) || pick(geo.lon) || pick(geo.lng);
	const timezone = pick(geo.timezone) || pick(geo.timeZone) || pick(geo.tz);
	// 没有城市也没有坐标 = 什么都没拿到，别造一条空记录
	if (!city && !(lat && lon)) return undefined;
	return { city, region, country, lat, lon, timezone, source: 'edgeone' };
}

/** ipwho.is 的响应 → GeoPlace。字段缺到没法用就返回 undefined */
export function placeFromIpWhois(data: unknown): GeoPlace | undefined {
	if (!data || typeof data !== 'object') return undefined;
	const d = data as Record<string, unknown>;
	if (d.success === false) return undefined;
	const city = pick(d.city);
	const region = pick(d.region);
	const country = pick(d.country);
	const lat = pick(d.latitude);
	const lon = pick(d.longitude);
	const tzRaw = d.timezone;
	const timezone =
		typeof tzRaw === 'string'
			? tzRaw
			: tzRaw && typeof tzRaw === 'object'
				? pick((tzRaw as Record<string, unknown>).id)
				: '';
	if (!city && !(lat && lon)) return undefined;
	return { city, region, country, lat, lon, timezone, source: 'ip' };
}

/**
 * 内网 / 本机 IP 查定位没意义，直接跳过。
 * 平台在本地 dev、反向代理后面时经常给这种地址。
 */
export function isPrivateIp(ip: string): boolean {
	const value = (ip || '').trim();
	if (!value) return true;
	if (/^(10\.|127\.|192\.168\.)/.test(value)) return true;
	if (/^172\.(1[6-9]|2\d|3[01])\./.test(value)) return true;
	if (/^(::1|fe80:|fd[0-9a-f]{2}:|fc[0-9a-f]{2}:)/i.test(value)) return true;
	return false;
}

/** wttr.in 的 current_condition[0] → WeatherNow */
export function weatherFromWttr(data: unknown): WeatherNow | undefined {
	if (!data || typeof data !== 'object') return undefined;
	const current = (data as Record<string, unknown>).current_condition;
	const first = Array.isArray(current) ? current[0] : undefined;
	if (!first || typeof first !== 'object') return undefined;

	const c = first as Record<string, unknown>;
	const num = (value: unknown): number | undefined => {
		const n = Number(value);
		return Number.isFinite(n) ? n : undefined;
	};
	const tempC = num(c.temp_C);
	if (tempC === undefined) return undefined;
	const code = num(c.weatherCode) ?? Number.NaN;
	return {
		tempC,
		feelsC: num(c.FeelsLikeC) ?? tempC,
		humidity: num(c.humidity) ?? 0,
		windKmph: num(c.windspeedKmph) ?? 0,
		code,
		label: weatherLabel(code),
	};
}

/** 给模型读的一段人话（工具结果的 summary 用） */
export function describeAmbience(ambience: Ambience): string {
	const bits: string[] = [];
	if (ambience.place) {
		bits.push(
			[ambience.place.city, ambience.place.region].filter(Boolean).join(' · '),
		);
	}
	if (ambience.weather) {
		bits.push(`${ambience.weather.label} ${ambience.weather.tempC}°C`);
	}
	if (ambience.time) {
		bits.push(
			[ambience.time.weekday, ambience.time.local, ambience.time.part]
				.filter(Boolean)
				.join(' '),
		);
	}
	return bits.filter(Boolean).join('，') || '没查到当地环境';
}
