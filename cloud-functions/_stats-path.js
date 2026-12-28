/**
 * 访问统计的路径归一化（纯函数，采集 / 查询 / 单测共用）。
 *
 * 存储 key 的规范形态（canonical path）：
 *   - 以 "/" 开头的 URL pathname，已去掉 ?query 与 #hash；
 *   - 保留原有尾斜杠（/posts/x/ 与 /gallery 各自保持原样，不增删斜杠）；
 *   - 每个路径段先 decodeURIComponent（非法百分号编码则该段按原样处理），
 *     再按 WHATWG URL pathname 规则做百分号编码：中文等非 ASCII 编成大写 UTF-8
 *     %XX（如 生活 → %E7%94%9F%E6%B4%BB），保留 a-z A-Z 0-9 - _ . ~ ! ' ( ) *
 *     以及 $ & + , : ; = @ [ ] | 这些 pathname 允许的字符。
 *
 * 这个形态与浏览器里的 location.pathname 完全一致（线上旧数据正是直接存
 * location.pathname 得到的），所以：
 *   - 未编码的中文 slug /posts/生活/x/ 与已编码的 /posts/%E7%94%9F%E6%B4%BB/x/
 *     归一化后是同一个 key；
 *   - 线上已存在的 pages/<sha1(path)>.json 仍能直接命中，无需迁移；
 *   - 逗号、括号等字符保留原样（如 MySQLbinlog,redolog），不与历史 key 错位。
 *
 * 注意：云函数独立打包，本文件只能放在 cloud-functions 根目录被相对引用。
 * 测试见 tests/stats-path.test.ts。
 */

// 静态资源后缀：这些请求不计入访问（图片/CSS/JS 等）。
export const STATIC_EXT =
	/\.(?:js|mjs|css|map|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|eot|mp4|webm|mp3|json|xml|txt|webmanifest)$/i;

// encodeURIComponent 会编码、但 URL pathname 允许原样保留的 ASCII 字符。
// 把它们的 %XX 还原，保证与浏览器 location.pathname 的编码结果逐字符一致。
const PATHNAME_SAFE_ESCAPE = /%(?:24|26|2B|2C|3A|3B|3D|40|5B|5D|7C)/g;

// 连续的 %XX 序列：整段一起解码才能还原 UTF-8 多字节字符（如 %E7%94%9F → 生）。
const PERCENT_RUN = /(?:%[0-9A-Fa-f]{2})+/g;

/**
 * 宽松解码：逐段尝试 decodeURIComponent。某段百分号编码非法（如 100%、截断的
 * %E7、%FF 这种非法 UTF-8 字节）时保留原样，由后面的 encodeURIComponent 把
 * 孤立的 % 编成 %25，结果仍幂等且不会抛错。
 */
function decodeSegmentLenient(segment) {
	if (!segment.includes("%")) return segment;
	return segment.replace(PERCENT_RUN, (run) => {
		try {
			return decodeURIComponent(run);
		} catch {
			return run;
		}
	});
}

/**
 * 编码单个路径段：先解码（已是编码态则不二次编码），再按 pathname 规则编码。
 * 已编码与未编码混用（如 %E7%94%9F活）也会归一。
 */
export function encodeStatsPathSegment(segment) {
	const decoded = decodeSegmentLenient(segment);
	return encodeURIComponent(decoded).replace(PATHNAME_SAFE_ESCAPE, (token) =>
		decodeURIComponent(token),
	);
}

/**
 * 把任意来源的页面路径归一化成统计存储用的规范形态。
 * 返回 null 表示该路径不统计（空值、接口路径、_astro 静态资源、带静态后缀）。
 */
export function normalizeStatsPath(raw) {
	if (typeof raw !== "string" || raw.length === 0) return null;
	let p = raw.split("?")[0].split("#")[0];
	if (!p.startsWith("/")) {
		try {
			p = new URL(p).pathname;
		} catch {
			p = `/${p}`;
		}
	}
	if (p.startsWith("/api/") || p === "/api") return null;
	if (p.startsWith("/_astro/")) return null;
	// 按段解码再编码：段内的 %2F 不会变成路径分隔符，且保留原有路径结构。
	const canonical = p
		.split("/")
		.map((segment) => encodeStatsPathSegment(segment))
		.join("/");
	if (STATIC_EXT.test(canonical)) return null;
	return canonical;
}
