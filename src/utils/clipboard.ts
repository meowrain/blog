/**
 * 复制文本到剪贴板：优先用异步 Clipboard API，失败（http 域名 / 权限被拒 /
 * 老浏览器没有 API）就退回 execCommand。
 *
 * 纯 DOM，不依赖任何组件；调用方自己负责按钮上的「已复制 / 失败」反馈。
 * 代码块复制、整条回答复制共用这一份，别再各写一个 legacyCopy。
 */

/** 隐藏 textarea + execCommand 的兜底；返回值就是这次复制成没成 */
export function legacyCopy(text: string): boolean {
	try {
		const area = document.createElement("textarea");
		area.value = text;
		area.setAttribute("readonly", "");
		area.style.position = "fixed";
		area.style.top = "-1000px";
		area.style.opacity = "0";
		document.body.appendChild(area);
		area.select();
		const copied = document.execCommand("copy");
		area.remove();
		return copied;
	} catch {
		return false;
	}
}

export async function copyText(text: string): Promise<boolean> {
	try {
		if (navigator.clipboard?.writeText) {
			await navigator.clipboard.writeText(text);
			return true;
		}
	} catch {
		// 被拒（非用户手势 / 权限）时继续走 execCommand 兜底
	}
	return legacyCopy(text);
}
