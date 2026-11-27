import { visit } from "unist-util-visit";

/**
 * 给每个 <table> 套一层 .table-wrap。
 *
 * 为什么要包：窄屏下表格必须能横向滚动，但 `table { display: block; overflow-x: auto }`
 * 会把表格盒收缩成内容宽度——表头线只画到最后一列就断，thead / tbody 还会各自
 * 独立排版导致列错位。把滚动放到外层 div，表格就还是真实的 table 布局。
 */
export default function rehypeTableWrap() {
	return (tree) => {
		visit(tree, "element", (node, index, parent) => {
			if (node.tagName !== "table") return;
			if (!parent || index === undefined) return;
			// 已经被包过就别套第二层（多个插件 / 重复执行时）
			if (
				parent.type === "element" &&
				parent.tagName === "div" &&
				Array.isArray(parent.properties?.className) &&
				parent.properties.className.includes("table-wrap")
			) {
				return;
			}

			const wrapper = {
				type: "element",
				tagName: "div",
				properties: { className: ["table-wrap"] },
				children: [node],
			};

			parent.children[index] = wrapper;
		});
	};
}
