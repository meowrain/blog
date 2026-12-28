/**
 * 统计路径的前端编码（纯函数，供 src/scripts/stats.ts 与 tests/stats-path.test.ts 使用）。
 *
 * 上报时用的是 location.pathname（浏览器已把中文编成 %XX）；查询时 slug 来自
 * entry.slug（未编码），需要先按 / 分段编码成同样的形态再放进 ?path=。
 * 服务端还会用 cloud-functions/_stats-path.js 的 normalizeStatsPath 做最终归一化，
 * 所以这里只管把未编码 slug 变成不会二次编码的编码态路径。
 */

const PERCENT_RUN = /(?:%[0-9A-Fa-f]{2})+/g;

/** 宽松解码一个路径段：已是 %XX 编码的先还原，非法序列保留原样不抛错。 */
function decodeSegmentLenient(segment: string): string {
	if (!segment.includes("%")) return segment;
	return segment.replace(PERCENT_RUN, (run) => {
		try {
			return decodeURIComponent(run);
		} catch {
			return run;
		}
	});
}

export function encodeStatsPath(path: string): string {
	return path
		.split("/")
		.map((segment) => encodeURIComponent(decodeSegmentLenient(segment)))
		.join("/");
}
