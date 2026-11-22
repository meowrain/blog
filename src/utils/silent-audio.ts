/**
 * 静音音频 data URI —— 给「用户手势里解锁 <audio>」用。
 *
 * 浏览器只允许带声音的播放从用户手势里发起。电台的流程是「点播放卡 → 等地址
 * （3–4s）→ 念串词（20–30s）→ 放歌」，一路 await 下来手势早就没了，直接 play()
 * 会被拦。惯用的解法是先在点击事件里同步播一段静音，之后同一个元素换 src 再
 * play() 就不算自动播放了。
 *
 * 静音要**够长**：几字节的那种会立刻 ended，等地址那几秒里元素就回到「没播过」，
 * 部分浏览器（尤其移动端）随即又把授权收回去。这里给 30 秒 —— 真人不会在
 * 半分钟里才点第一下，而 30 秒的 8kHz 单声道也才 480KB，浏览器解起来无压力。
 *
 * 不写成字面量 base64 是因为 30 秒的字符串有 64 万字符，人会读不了也改不动；
 * 生成一次后缓存。
 */

let cached = "";

export function silentWavDataUri(seconds = 30): string {
	if (cached) return cached;
	if (typeof btoa !== "function") return "";

	const rate = 8000;
	const samples = Math.max(1, Math.round(rate * seconds));
	const buffer = new ArrayBuffer(44 + samples * 2);
	const view = new DataView(buffer);
	const write = (offset: number, text: string) => {
		for (let i = 0; i < text.length; i++) {
			view.setUint8(offset + i, text.charCodeAt(i));
		}
	};

	write(0, "RIFF");
	view.setUint32(4, 36 + samples * 2, true);
	write(8, "WAVEfmt ");
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true); // PCM
	view.setUint16(22, 1, true); // 单声道
	view.setUint32(24, rate, true);
	view.setUint32(28, rate * 2, true);
	view.setUint16(32, 2, true);
	view.setUint16(34, 16, true);
	write(36, "data");
	view.setUint32(40, samples * 2, true);

	let binary = "";
	const bytes = new Uint8Array(buffer);
	// 一次 spread 太多参数会爆栈，分块拼
	const CHUNK = 0x8000;
	for (let i = 0; i < bytes.length; i += CHUNK) {
		binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
	}
	cached = `data:audio/wav;base64,${btoa(binary)}`;
	return cached;
}
