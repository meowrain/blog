/**
 * 电台串词的「环境信息」—— 访客的位置、当地天气、当地时间。
 *
 * 串词要能说出「此刻、在你那儿」才像电台。这份数据由**服务端**查好，作为事实塞进
 * 模型的上下文（见 assistant/_radio.ts 的 radio_ambience 工具）；模型只负责把它写进
 * 话里，不许自己编天气和温度。
 *
 * 纯逻辑（天气码翻译、时段、按平台 geo 取位置）在 `_ambience-core.ts`，
 * 那边零 import、能被单测直接加载；这里只做网络与缓存。
 *
 * ## 位置怎么来
 *
 * 1. EdgeOne 云函数 / agent 运行时的 `context.geo`（平台按访客 IP 解析）；
 * 2. 拿不到就用 `ipwho.is` 查访客 IP —— 实测国内能通、返回中文地区名。
 *    没有用 open-meteo 的 geocoding：这台机器上它连不上。
 *
 * 位置只到城市级。拿不到就返回空，串词里不提位置，**不猜** ——
 * 「你在深圳吧」猜错比不说更糟。
 *
 * ## 天气怎么来
 *
 * wttr.in 的 `format=j1`（WorldWeatherOnline 数据）：免费、不用 key、实测可达。
 * 用 IP 定位拿到的经纬度去查，比用中文地名可靠。
 *
 * ## 强度：这是加分项
 *
 * 任何一步失败都返回「有哪几项就哪几项」，全部失败就是一个空对象。
 * radio_ambience 会如实告诉模型「哪项没查到」，串词就正常写 —— 不允许因为
 * 天气服务抽风让整个电台出不来。
 */

import {
	type Ambience,
	type GeoPlace,
	type WeatherNow,
	isPrivateIp,
	localTime,
	placeFromEdgeGeo,
	placeFromIpWhois,
	weatherFromWttr,
} from './_ambience-core';
import { createLogger } from './_shared';

export type {
	Ambience,
	AmbienceTime,
	GeoPlace,
	WeatherNow,
} from './_ambience-core';
export {
	describeAmbience,
	localTime,
	placeFromEdgeGeo,
} from './_ambience-core';

const logger = createLogger('ambience');

/** 外部接口的超时：串词生成在用户点播放之后，卡太久不如没有 */
const TIMEOUT_MS = 6_000;
/** 天气结果缓存 10 分钟：同一轮电台里每首都查一次没意义 */
const WEATHER_TTL_MS = 10 * 60 * 1000;

/** fetch + 超时；任何异常都返回 null，由调用方决定「少一项就少一项」 */
async function getJson(url: string, signal?: AbortSignal): Promise<unknown> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
	const onAbort = () => controller.abort();
	// 客户端已经断开了就不必再发请求；已经断掉的 signal 不会再触发事件，得先看一眼
	if (signal?.aborted) return null;
	signal?.addEventListener('abort', onAbort, { once: true });
	try {
		const response = await fetch(url, {
			headers: { 'user-agent': 'Mozilla/5.0 (compatible; blog-radio/1.0)' },
			signal: controller.signal,
		});
		if (!response.ok) return null;
		return await response.json();
	} catch {
		return null;
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener('abort', onAbort);
	}
}

/** 按 IP 兜底定位。IP 可能是平台内网地址，那就查不到，返回 undefined */
export async function placeFromIp(
	ip: string,
	signal?: AbortSignal,
): Promise<GeoPlace | undefined> {
	if (isPrivateIp(ip)) return undefined;
	const data = await getJson(
		`https://ipwho.is/${encodeURIComponent(ip)}?lang=zh-CN`,
		signal,
	);
	return placeFromIpWhois(data);
}

/** wttr.in 当前天气。坐标优先，没有坐标再用城市名 */
export async function fetchWeather(
	place: GeoPlace,
	signal?: AbortSignal,
): Promise<WeatherNow | undefined> {
	const query =
		place.lat && place.lon ? `${place.lat},${place.lon}` : place.city;
	if (!query) return undefined;
	const data = await getJson(
		`https://wttr.in/${encodeURIComponent(query)}?format=j1`,
		signal,
	);
	return weatherFromWttr(data);
}

const weatherCache = new Map<string, { at: number; value: WeatherNow }>();

/**
 * 查天气（带 10 分钟缓存）。
 * 缓存键用坐标 / 城市名 —— 同一轮电台里每首都会调，没必要反复打上游。
 */
export async function weatherFor(
	place: GeoPlace,
	signal?: AbortSignal,
): Promise<WeatherNow | undefined> {
	const key = place.lat && place.lon ? `${place.lat},${place.lon}` : place.city;
	if (!key) return undefined;
	const hit = weatherCache.get(key);
	if (hit && Date.now() - hit.at < WEATHER_TTL_MS) return hit.value;

	const value = await fetchWeather(place, signal);
	if (value) {
		weatherCache.set(key, { at: Date.now(), value });
		// 进程活得很久时别让 Map 无限长：清掉过期的就够了
		if (weatherCache.size > 32) {
			for (const [k, v] of weatherCache) {
				if (Date.now() - v.at >= WEATHER_TTL_MS) weatherCache.delete(k);
			}
		}
	}
	return value;
}

/**
 * 汇总：能拿到什么就给什么。
 *
 * `missing` 交给模型看：明确写了哪些没查到，防止它拿想象补天气。
 */
export async function collectAmbience(input: {
	geo?: unknown;
	ip?: string;
	timezoneHint?: string;
	signal?: AbortSignal;
}): Promise<{ ambience: Ambience; missing: string[] }> {
	const missing: string[] = [];
	let place = placeFromEdgeGeo(input.geo);
	if (!place && input.ip) {
		place = await placeFromIp(input.ip, input.signal);
	}

	// 有位置就用位置的时区；没有就退回浏览器上报的时区（客户端 Intl 拿得到）
	const timezone = place?.timezone || input.timezoneHint || 'Asia/Shanghai';
	const time = localTime(new Date(), timezone);
	if (!time) missing.push('时间');

	let weather: WeatherNow | undefined;
	if (place) {
		weather = await weatherFor(place, input.signal);
		if (!weather) missing.push('天气');
	} else {
		missing.push('位置', '天气');
	}
	if (!place) logger.log('ambience: no place for ip=%s', input.ip ?? '(none)');

	return {
		ambience: {
			...(place ? { place } : {}),
			...(weather ? { weather } : {}),
			...(time ? { time } : {}),
		},
		missing,
	};
}
