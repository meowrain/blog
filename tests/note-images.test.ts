import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	createNoteFigure,
	isNotesFilePath,
	transformNoteImages,
} from "../src/plugins/rehype-note-images.mjs";

const img = (properties = {}) => ({
	type: "element",
	tagName: "img",
	properties,
	children: [],
});

const p = (...children) => ({
	type: "element",
	tagName: "p",
	properties: {},
	children,
});

const root = (...children) => ({ type: "root", children });

describe("isNotesFilePath", () => {
	it("识别碎碎念目录", () => {
		assert.equal(
			isNotesFilePath("/repo/src/content/notes/2026-12-27-x.md"),
			true,
		);
		// Windows 风格反斜杠路径也要认
		assert.equal(
			isNotesFilePath("C:\\repo\\src\\content\\notes\\2026-12-27-x.md"),
			true,
		);
	});

	it("文章 / 项目 / 关于页不命中", () => {
		assert.equal(isNotesFilePath("/repo/src/content/posts/foo.md"), false);
		assert.equal(isNotesFilePath("/repo/src/content/projects/foo.md"), false);
		assert.equal(isNotesFilePath("/repo/src/content/about/about.md"), false);
	});

	it("空或非字符串不抛错", () => {
		assert.equal(isNotesFilePath(undefined), false);
		assert.equal(isNotesFilePath(null), false);
		assert.equal(isNotesFilePath(123), false);
	});
});

describe("createNoteFigure", () => {
	it("alt 非空时生成 figcaption", () => {
		const figure = createNoteFigure(
			img({ src: "https://x/a.jpg", alt: "回来路上" }),
		);
		assert.equal(figure.tagName, "figure");
		assert.equal(figure.children.length, 2);
		assert.equal(figure.children[1].tagName, "figcaption");
		assert.equal(figure.children[1].children[0].value, "回来路上");
	});

	it("alt 为空 / 纯空白不生成空 caption", () => {
		for (const alt of [undefined, "", "   "]) {
			const figure = createNoteFigure(img({ src: "a.jpg", alt }));
			assert.equal(figure.children.length, 1);
			assert.equal(figure.children[1], undefined);
		}
	});
});

describe("transformNoteImages", () => {
	it("独占段落的单图包成 figure", () => {
		const tree = root(p(img({ src: "a.jpg", alt: "备注" })));
		transformNoteImages(tree);
		assert.equal(tree.children[0].tagName, "figure");
		assert.equal(tree.children[0].properties.className[0], "note-figure");
		assert.equal(tree.children[0].children[0].tagName, "img");
		assert.equal(tree.children[0].children[1].tagName, "figcaption");
	});

	it("连续两张图各自成 figure，顺序不变", () => {
		const tree = root(
			p(
				img({ src: "1.jpg", alt: "一" }),
				{ type: "text", value: "\n" },
				img({ src: "2.jpg", alt: "二" }),
			),
		);
		transformNoteImages(tree);
		assert.equal(tree.children.length, 2);
		assert.equal(tree.children[0].children[1].children[0].value, "一");
		assert.equal(tree.children[1].children[0].properties.src, "2.jpg");
		assert.equal(tree.children[1].children[1].children[0].value, "二");
	});

	it("替换后继续遍历后面的段落", () => {
		const tree = root(
			p(img({ src: "1.jpg", alt: "一" })),
			p({ type: "text", value: "中间文字" }),
			p(img({ src: "2.jpg", alt: "二" })),
		);
		transformNoteImages(tree);
		assert.equal(tree.children.length, 3);
		assert.equal(tree.children[0].tagName, "figure");
		assert.equal(tree.children[1].tagName, "p");
		assert.equal(tree.children[2].tagName, "figure");
		assert.equal(tree.children[2].children[0].properties.src, "2.jpg");
	});

	it("段落里夹着文字时原样保留，不丢文字", () => {
		const tree = root(
			p({ type: "text", value: "看 " }, img({ src: "a.jpg", alt: "图" }), {
				type: "text",
				value: " 这里",
			}),
		);
		const before = JSON.stringify(tree);
		transformNoteImages(tree);
		assert.equal(JSON.stringify(tree), before);
		assert.equal(tree.children[0].tagName, "p");
	});

	it("段落里还有链接 / br 时也不包", () => {
		const withLink = root(
			p(img({ src: "a.jpg", alt: "图" }), {
				type: "element",
				tagName: "a",
				properties: { href: "/x" },
				children: [{ type: "text", value: "链接" }],
			}),
		);
		transformNoteImages(withLink);
		assert.equal(withLink.children[0].tagName, "p");

		const withBr = root(
			p(img({ src: "a.jpg", alt: "图" }), {
				type: "element",
				tagName: "br",
				properties: {},
				children: [],
			}),
		);
		transformNoteImages(withBr);
		assert.equal(withBr.children[0].tagName, "p");
	});
});
