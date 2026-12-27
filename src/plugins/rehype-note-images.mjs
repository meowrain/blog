import { visit } from "unist-util-visit";

/**
 * 碎碎念（src/content/notes/）正文里独占段落的图片 → figure + figcaption。
 *
 * 只按文件路径作用于碎碎念，文章页 / 项目详情 / 关于页的 Markdown 图片保持原样。
 * 返回的 figure 里仍保留原来的 <img>（src / alt / onerror 等属性都不动），
 * 所以全站 Fancybox 的 `.custom-md img` 选择器仍能正常绑定到它。
 *
 * 规则：
 * - 段落里只有图片（和空白文本）才包 figure；
 * - 一张图一个 figure，多张连排就逐个往下排；
 * - alt 去掉首尾空白后非空才生成 <figcaption>，为空不占空间；
 * - 段落里夹着文字、链接、<br> 等其它内容时整段保持原样，不丢文字。
 */

const NOTES_DIR_PATTERN = /(^|\/)src\/content\/notes\//;

/** 判断当前正在渲染的文件是否属于碎碎念集合。 */
export function isNotesFilePath(filePath) {
	if (typeof filePath !== "string") return false;
	// Windows 下 VFile 可能给反斜杠路径，统一成正斜杠再判断
	return NOTES_DIR_PATTERN.test(filePath.replace(/\\/g, "/"));
}

function isImgNode(node) {
	return node?.type === "element" && node.tagName === "img";
}

function isIgnorableNode(node) {
	if (node?.type === "comment") return true;
	return node?.type === "text" && node.value.trim() === "";
}

function imgAltText(img) {
	const alt = img.properties?.alt;
	if (alt == null) return "";
	// hast 的 alt 正常是字符串；万一上游给了数组也拼起来，别让图注变成 [object Object]
	const text = Array.isArray(alt) ? alt.join("") : String(alt);
	return text.trim();
}

/** 把一张图片包成 <figure>，alt 非空时补上 <figcaption>。 */
export function createNoteFigure(img) {
	const figure = {
		type: "element",
		tagName: "figure",
		properties: { className: ["note-figure"] },
		children: [img],
	};

	const alt = imgAltText(img);
	if (alt) {
		figure.children.push({
			type: "element",
			tagName: "figcaption",
			properties: {},
			children: [{ type: "text", value: alt }],
		});
	}

	return figure;
}

/**
 * 直接改写 hast 树：把「只包含图片」的 <p> 替换成若干 <figure>。
 * 导出出来方便单测，不依赖 Astro / unified。
 */
export function transformNoteImages(tree) {
	visit(tree, "element", (node, index, parent) => {
		if (node.tagName !== "p" || !parent || index === undefined) return;
		const children = node.children ?? [];
		const meaningful = children.filter((child) => !isIgnorableNode(child));
		if (meaningful.length === 0 || !meaningful.every(isImgNode)) return;

		const figures = meaningful.map(createNoteFigure);
		parent.children.splice(index, 1, ...figures);
		// 跳过刚插进去的 figure 子节点，避免 visit 继续往里走（返回下一个兄弟的下标）
		return index + figures.length;
	});
	return tree;
}

export default function rehypeNoteImages() {
	return (tree, file) => {
		if (!isNotesFilePath(file?.path)) return;
		transformNoteImages(tree);
	};
}
