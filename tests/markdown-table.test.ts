import assert from "node:assert/strict";
import { describe, it } from "node:test";
import MarkdownIt from "markdown-it";
import rehypeTableWrap from "../src/plugins/rehype-table-wrap.mjs";
import { wrapMarkdownTables } from "../src/utils/markdown-table.ts";

describe("wrapMarkdownTables（气泡）", () => {
	it("表格外面包一层 .table-wrap", () => {
		const md = new MarkdownIt();
		wrapMarkdownTables(md);
		const html = md.render("| 需求 | 命令 |\n|---|---|\n| 安装 | pnpm i |");
		assert.match(html, /^<div class="table-wrap"><table>/);
		assert.match(html, /<\/table>\s*<\/div>\s*$/);
	});

	it("保留单元格的 align 对齐", () => {
		const md = new MarkdownIt();
		wrapMarkdownTables(md);
		const html = md.render("| a | b |\n|:--:|--:|\n| 1 | 2 |");
		assert.match(html, /text-align:center/);
		assert.match(html, /text-align:right/);
	});

	it("不影响非表格内容", () => {
		const md = new MarkdownIt();
		wrapMarkdownTables(md);
		const html = md.render("一段话\n\n- 列表项");
		assert.doesNotMatch(html, /table-wrap/);
	});
});

describe("rehypeTableWrap（文章页）", () => {
	const run = (tree: unknown) => {
		rehypeTableWrap()(tree);
		return tree as {
			children: Array<{
				tagName?: string;
				properties?: { className?: string[] };
				children?: unknown[];
			}>;
		};
	};

	const table = {
		type: "element",
		tagName: "table",
		properties: {},
		children: [],
	};

	it("把 table 换成 div.table-wrap > table", () => {
		const tree = run({ type: "root", children: [table] });
		const wrapper = tree.children[0];
		assert.equal(wrapper.tagName, "div");
		assert.deepEqual(wrapper.properties?.className, ["table-wrap"]);
		assert.equal(wrapper.children?.[0], table);
	});

	it("重复执行不会套两层", () => {
		const tree = { type: "root", children: [table] };
		run(tree);
		run(tree);
		const wrapper = (tree as { children: Array<{ children?: unknown[] }> })
			.children[0];
		assert.equal(
			(wrapper.children?.[0] as { tagName: string }).tagName,
			"table",
		);
	});
});
