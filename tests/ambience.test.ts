import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	dayPart,
	describeAmbience,
	isPrivateIp,
	localTime,
	placeFromEdgeGeo,
	placeFromIpWhois,
	weatherFromWttr,
	weatherLabel,
} from "../agents/_ambience-core.ts";

describe("weatherLabel", () => {
	it("常见天气码翻成中文", () => {
		assert.equal(weatherLabel(113), "晴");
		assert.equal(weatherLabel(116), "多云");
		assert.equal(weatherLabel(296), "小雨");
		assert.equal(weatherLabel(338), "大雪");
	});

	it("未知码按区间兜底，永远有话说", () => {
		assert.equal(weatherLabel(999), "天气不明");
		assert.equal(weatherLabel(201), "雷雨");
		assert.equal(weatherLabel(501), "有雨");
		assert.equal(weatherLabel(701), "雾霾");
		assert.equal(weatherLabel(Number.NaN), "天气不明");
	});
});

describe("dayPart", () => {
	it("按时段给词", () => {
		assert.equal(dayPart(2), "凌晨");
		assert.equal(dayPart(7), "清晨");
		assert.equal(dayPart(9), "上午");
		assert.equal(dayPart(12), "中午");
		assert.equal(dayPart(15), "下午");
		assert.equal(dayPart(18), "傍晚");
		assert.equal(dayPart(21), "晚上");
		assert.equal(dayPart(23), "深夜");
	});

	it("越界的小时也能收敛到 0–23", () => {
		assert.equal(dayPart(26), "凌晨");
		assert.equal(dayPart(-1), "深夜");
	});
});

describe("localTime", () => {
	it("按给定时区算出当地日期、星期和时段", () => {
		// 2026-11-22T13:43Z = 上海 21:43
		const got = localTime(new Date("2026-11-22T13:43:00Z"), "Asia/Shanghai");
		assert.ok(got);
		assert.equal(got.hour, 21);
		assert.equal(got.part, "晚上");
		assert.equal(got.weekday, "星期日");
		assert.match(got.local, /11月22日 21:43/);
	});

	it("时区名无效时返回 undefined，而不是抛异常", () => {
		assert.equal(localTime(new Date(), "Not/AZone"), undefined);
	});
});

describe("placeFromEdgeGeo", () => {
	it("认平台注入的扁平字段", () => {
		const place = placeFromEdgeGeo({
			cityName: "深圳",
			regionName: "广东",
			countryName: "中国",
			latitude: "22.54",
			longitude: "114.06",
			timezone: "Asia/Shanghai",
		});
		assert.ok(place);
		assert.equal(place.city, "深圳");
		assert.equal(place.region, "广东");
		assert.equal(place.lat, "22.54");
		assert.equal(place.source, "edgeone");
	});

	it("外层再包一层 geo 也认", () => {
		const place = placeFromEdgeGeo({
			geo: { city: "杭州", lat: "30.29", lng: "120.16" },
		});
		assert.ok(place);
		assert.equal(place.city, "杭州");
		assert.equal(place.lon, "120.16");
	});

	it("什么都没有时返回 undefined，不造空记录", () => {
		assert.equal(placeFromEdgeGeo(undefined), undefined);
		assert.equal(placeFromEdgeGeo({}), undefined);
		assert.equal(placeFromEdgeGeo({ cityName: "" }), undefined);
	});
});

describe("placeFromIpWhois", () => {
	it("取城市、经纬度与时区对象里的 id", () => {
		const place = placeFromIpWhois({
			success: true,
			city: "南京",
			region: "江苏省",
			country: "中国",
			latitude: 32.06,
			longitude: 118.77,
			timezone: { id: "Asia/Shanghai" },
		});
		assert.ok(place);
		assert.equal(place.city, "南京");
		assert.equal(place.timezone, "Asia/Shanghai");
		assert.equal(String(place.lat), "32.06");
		assert.equal(place.source, "ip");
	});

	it("success:false 当作查不到", () => {
		assert.equal(
			placeFromIpWhois({ success: false, message: "invalid" }),
			undefined,
		);
		assert.equal(placeFromIpWhois(null), undefined);
	});
});

describe("isPrivateIp", () => {
	it("内网 / 本机地址跳过定位", () => {
		assert.equal(isPrivateIp("127.0.0.1"), true);
		assert.equal(isPrivateIp("192.168.1.5"), true);
		assert.equal(isPrivateIp("10.0.0.8"), true);
		assert.equal(isPrivateIp("172.20.1.1"), true);
		assert.equal(isPrivateIp("::1"), true);
		assert.equal(isPrivateIp("fe80::1"), true);
		assert.equal(isPrivateIp(""), true);
	});

	it("公网地址照查", () => {
		assert.equal(isPrivateIp("114.114.114.114"), false);
		assert.equal(isPrivateIp("8.8.8.8"), false);
		assert.equal(isPrivateIp("172.32.0.1"), false);
	});
});

describe("weatherFromWttr", () => {
	it("解析当前天气", () => {
		const weather = weatherFromWttr({
			current_condition: [
				{
					temp_C: "20",
					FeelsLikeC: "18",
					humidity: "65",
					windspeedKmph: "17",
					weatherCode: "116",
				},
			],
		});
		assert.ok(weather);
		assert.equal(weather.tempC, 20);
		assert.equal(weather.feelsC, 18);
		assert.equal(weather.label, "多云");
	});

	it("缺温度就当作查不到", () => {
		assert.equal(weatherFromWttr({ current_condition: [{}] }), undefined);
		assert.equal(weatherFromWttr({}), undefined);
		assert.equal(weatherFromWttr("nope"), undefined);
	});
});

describe("describeAmbience", () => {
	it("把有哪几项就说哪几项", () => {
		const text = describeAmbience({
			place: {
				city: "深圳",
				region: "广东",
				country: "中国",
				lat: "",
				lon: "",
				timezone: "Asia/Shanghai",
				source: "edgeone",
			},
			weather: {
				tempC: 20,
				feelsC: 18,
				humidity: 65,
				windKmph: 17,
				code: 116,
				label: "多云",
			},
			time: {
				local: "11月22日 21:43",
				weekday: "星期日",
				hour: 21,
				part: "晚上",
			},
		});
		assert.match(text, /深圳 · 广东/);
		assert.match(text, /多云 20°C/);
		assert.match(text, /星期日/);
	});

	it("什么都没有时给一句明确的话，方便模型决定不提", () => {
		assert.equal(describeAmbience({}), "没查到当地环境");
	});
});
