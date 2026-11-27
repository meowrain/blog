import type MarkdownIt from "markdown-it";

/**
 * 给 markdown-it 渲染的表格套一层 `.table-wrap`。
 *
 * 文章走 rehype（见 src/plugins/rehype-table-wrap.mjs），聊天和 FindAgent 气泡
 * 是运行时用 markdown-it 渲染的，两边要保持同一套表格排版，所以包装方式也得一致：
 * 滚动容器放在 table 外，表格本身仍是真实 table 布局。
 */
export function wrapMarkdownTables(md: MarkdownIt): void {
	const rules = md.renderer.rules;
	const open =
		rules.table_open ??
		((tokens, idx, options, _env, self) =>
			self.renderToken(tokens, idx, options));
	const close =
		rules.table_close ??
		((tokens, idx, options, _env, self) =>
			self.renderToken(tokens, idx, options));

	rules.table_open = (tokens, idx, options, env, self) =>
		`<div class="table-wrap">${open(tokens, idx, options, env, self)}`;
	rules.table_close = (tokens, idx, options, env, self) =>
		`${close(tokens, idx, options, env, self)}</div>`;
}
