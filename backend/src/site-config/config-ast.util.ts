import ts from 'typescript';

/**
 * Static evaluator and comment-preserving patcher for `src/config.ts`.
 *
 * The config module is hand-written TypeScript with imports, type annotations
 * and a lot of Chinese comments. Rewriting it via a generic serializer would
 * drop the comments and drift from the file's style, so edits are applied as
 * minimal text replacements located with the TypeScript parser: only the
 * value span of the property that actually changed is touched.
 */

export class UnsupportedConfigNodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedConfigNodeError';
  }
}

/** `LinkPreset` enum values from src/types/config.ts. */
const LINK_PRESETS: Record<string, number> = {
  Home: 0,
  Archive: 1,
};

export interface ExportedObjectInfo {
  name: string;
  /** Start/end offsets of the object literal initializer in the source. */
  start: number;
  end: number;
  /** The export is a value or primitive (like ogImageBase), not an object literal. */
  isObjectLiteral: boolean;
}

export function createSourceFile(
  source: string,
  fileName = 'config.ts',
): ts.SourceFile {
  return ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
}

/** Syntax errors from parsing the file (empty when the text is valid). */
export function getSyntaxErrors(source: string): string[] {
  const sf = createSourceFile(source);
  const diagnostics =
    (sf as unknown as { parseDiagnostics?: ts.Diagnostic[] })
      .parseDiagnostics ?? [];
  return diagnostics.map((diag) => {
    const start = diag.start ?? 0;
    return `${ts.flattenDiagnosticMessageText(diag.messageText, '\n')} at offset ${start}`;
  });
}

/** Find every `export const <name> = <initializer>`. */
export function findExports(sf: ts.SourceFile): Map<string, ts.Expression> {
  const out = new Map<string, ts.Expression>();
  for (const statement of sf.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    const exported = statement.modifiers?.some(
      (m) => m.kind === ts.SyntaxKind.ExportKeyword,
    );
    if (!exported) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (declaration.initializer && ts.isIdentifier(declaration.name)) {
        out.set(declaration.name.text, declaration.initializer);
      }
    }
  }
  return out;
}

export function describeExports(source: string): ExportedObjectInfo[] {
  const sf = createSourceFile(source);
  const out: ExportedObjectInfo[] = [];
  for (const [name, init] of findExports(sf)) {
    out.push({
      name,
      start: init.getStart(sf),
      end: init.getEnd(),
      isObjectLiteral: ts.isObjectLiteralExpression(init),
    });
  }
  return out;
}

/** Evaluate a scalar / array / object literal expression into plain JS values. */
export function evaluateExpression(
  node: ts.Expression,
  sf: ts.SourceFile,
): unknown {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  if (ts.isNumericLiteral(node)) {
    return Number(node.text);
  }
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (node.kind === ts.SyntaxKind.NullKeyword) return null;
  if (
    ts.isPrefixUnaryExpression(node) &&
    node.operator === ts.SyntaxKind.MinusToken
  ) {
    const inner = evaluateExpression(node.operand, sf);
    if (typeof inner === 'number') return -inner;
  }
  if (ts.isBinaryExpression(node)) {
    // Plain numeric arithmetic such as `7 * 24 * 60 * 60 * 1000`.
    const left = evaluateExpression(node.left, sf);
    const right = evaluateExpression(node.right, sf);
    if (typeof left === 'number' && typeof right === 'number') {
      switch (node.operatorToken.kind) {
        case ts.SyntaxKind.PlusToken:
          return left + right;
        case ts.SyntaxKind.MinusToken:
          return left - right;
        case ts.SyntaxKind.AsteriskToken:
          return left * right;
        case ts.SyntaxKind.SlashToken:
          return left / right;
      }
    }
    throw new UnsupportedConfigNodeError('Unsupported binary expression');
  }
  if (ts.isParenthesizedExpression(node)) {
    return evaluateExpression(node.expression, sf);
  }
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
    if (node.expression.text === 'LinkPreset') {
      const preset = LINK_PRESETS[node.name.text];
      if (preset !== undefined) return preset;
    }
    throw new UnsupportedConfigNodeError(
      `Unsupported reference ${node.expression.text}.${node.name.text}`,
    );
  }
  if (ts.isIdentifier(node)) {
    throw new UnsupportedConfigNodeError(
      `Unsupported identifier: ${node.text}`,
    );
  }
  if (ts.isArrayLiteralExpression(node)) {
    return node.elements.map((element) => {
      if (ts.isSpreadElement(element)) {
        throw new UnsupportedConfigNodeError(
          'Spread elements are not editable',
        );
      }
      return evaluateExpression(element, sf);
    });
  }
  if (ts.isObjectLiteralExpression(node)) {
    return evaluateObjectLiteral(node);
  }
  throw new UnsupportedConfigNodeError(
    `Unsupported expression kind: ${ts.SyntaxKind[node.kind]}`,
  );
}

export function evaluateObjectLiteral(
  node: ts.ObjectLiteralExpression,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const prop of node.properties) {
    if (ts.isSpreadAssignment(prop)) {
      throw new UnsupportedConfigNodeError(
        'Spread properties are not editable',
      );
    }
    if (ts.isShorthandPropertyAssignment(prop)) {
      throw new UnsupportedConfigNodeError(
        'Shorthand properties are not editable',
      );
    }
    if (!ts.isPropertyAssignment(prop)) {
      throw new UnsupportedConfigNodeError('Unsupported property kind');
    }
    const key = propertyName(prop.name);
    out[key] = evaluateExpression(prop.initializer, node.getSourceFile());
  }
  return out;
}

function propertyName(name: ts.PropertyName): string {
  if (
    ts.isIdentifier(name) ||
    ts.isStringLiteral(name) ||
    ts.isNumericLiteral(name)
  ) {
    return name.text;
  }
  throw new UnsupportedConfigNodeError(
    'Computed property names are not editable',
  );
}

/** Evaluate every exported section; sections that use unsupported syntax are skipped. */
export function evaluateConfig(source: string): {
  values: Record<string, unknown>;
  errors: Record<string, string>;
} {
  const sf = createSourceFile(source);
  const values: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  for (const [name, init] of findExports(sf)) {
    try {
      values[name] = evaluateExpression(init, sf);
    } catch (error) {
      errors[name] = error instanceof Error ? error.message : String(error);
    }
  }
  return { values, errors };
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') {
    return Number.isNaN(a) && Number.isNaN(b);
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return (
      a.length === b.length &&
      a.every((item, index) => deepEqual(item, b[index]))
    );
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keysA = Object.keys(a as Record<string, unknown>);
    const keysB = Object.keys(b as Record<string, unknown>);
    if (keysA.length !== keysB.length) return false;
    return keysA.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(b, key) &&
        deepEqual(
          (a as Record<string, unknown>)[key],
          (b as Record<string, unknown>)[key],
        ),
    );
  }
  return false;
}

const IDENTIFIER_RE = /^[A-Za-z_$][\w$]*$/;

function formatKey(key: string): string {
  return IDENTIFIER_RE.test(key) ? key : JSON.stringify(key);
}

/** Render a plain JS value as TypeScript source using the project's style. */
export function renderValue(value: unknown, indentLevel = 0): string {
  const indent = '  '.repeat(indentLevel);
  const childIndent = '  '.repeat(indentLevel + 1);
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' || typeof value === 'boolean')
    return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    const isScalar = value.every(
      (item) => item === null || typeof item !== 'object',
    );
    if (isScalar) {
      return `[${value.map((item) => renderValue(item, indentLevel)).join(', ')}]`;
    }
    const items = value
      .map((item) => `${childIndent}${renderValue(item, indentLevel + 1)}`)
      .join(',\n');
    return `[\n${items},\n${indent}]`;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(
      ([, v]) => v !== undefined,
    );
    if (entries.length === 0) return '{}';
    const body = entries
      .map(
        ([key, v]) =>
          `${childIndent}${formatKey(key)}: ${renderValue(v, indentLevel + 1)}`,
      )
      .join(',\n');
    return `{\n${body},\n${indent}}`;
  }
  throw new UnsupportedConfigNodeError(
    `Cannot render value of type ${typeof value}`,
  );
}

interface TextEdit {
  start: number;
  end: number;
  text: string;
}

interface PatchContext {
  sf: ts.SourceFile;
  source: string;
  edits: TextEdit[];
}

/**
 * Apply key-path patches (e.g. `siteConfig.themeColor.hue`) to the source text.
 *
 * Returns the updated source. Unknown top-level exports or paths through
 * non-object values raise a BadRequest-style error. Every new value is
 * type-checked by callers against the previous shape before calling this.
 */
export function patchConfigSource(
  source: string,
  patch: Record<string, unknown>,
): string {
  const sf = createSourceFile(source);
  const exportsMap = findExports(sf);
  const ctx: PatchContext = { sf, source, edits: [] };

  for (const [keyPath, value] of Object.entries(patch)) {
    const segments = keyPath.split('.');
    const [exportName, ...rest] = segments;
    const init = exportsMap.get(exportName);
    if (!init) {
      throw new Error(`Unknown config export: ${exportName}`);
    }
    if (!ts.isObjectLiteralExpression(init)) {
      // Primitive exports (ogImageBase): only whole-value replacement is supported.
      if (rest.length !== 0) {
        throw new Error(
          `${exportName} is not an object and has no field ${rest.join('.')}`,
        );
      }
      const current = evaluateExpression(init, sf);
      if (!deepEqual(current, value)) {
        ctx.edits.push({
          start: init.getStart(sf),
          end: init.getEnd(),
          text: renderValue(value),
        });
      }
      continue;
    }
    if (rest.length === 0) {
      throw new Error(`Cannot replace the whole ${exportName} object`);
    }
    patchObject(ctx, init, rest, value);
  }

  if (ctx.edits.length === 0) {
    return source;
  }
  return applyEdits(source, ctx.edits);
}

function patchObject(
  ctx: PatchContext,
  node: ts.ObjectLiteralExpression,
  pathSegments: string[],
  value: unknown,
): void {
  const [head, ...tail] = pathSegments;
  const prop = findProperty(node, head);

  if (tail.length === 0) {
    // Final segment: set or delete the property.
    if (value === null || value === undefined) {
      // The initializer object itself keeps its shape; only its property is removed.
      if (prop) {
        removeProperty(ctx, prop);
      }
      return;
    }

    if (prop && ts.isPropertyAssignment(prop)) {
      const current = tryEvaluate(prop.initializer, ctx.sf);
      if (current.supported && deepEqual(current.value, value)) {
        return;
      }
      patchValue(ctx, prop.initializer, value, indentOf(ctx, prop));
      return;
    }

    if (!prop) {
      insertProperty(ctx, node, head, value);
      return;
    }
    throw new Error(`Cannot patch computed property ${head}`);
  }

  // Intermediate segment.
  if (prop && ts.isPropertyAssignment(prop)) {
    if (ts.isObjectLiteralExpression(prop.initializer)) {
      patchObject(ctx, prop.initializer, tail, value);
      return;
    }
    if (value === null || value === undefined) {
      // Clearing a nested field never deletes its parent object.
      return;
    }
    throw new Error(
      `Config path ${head}.${tail.join('.')} does not point to an object`,
    );
  }

  if (!prop) {
    if (value === null || value === undefined) return;
    const nested = buildNestedObject(tail, value);
    insertProperty(ctx, node, head, nested);
    return;
  }
  throw new Error(`Cannot patch computed property ${head}`);
}

function buildNestedObject(
  pathTail: string[],
  value: unknown,
): Record<string, unknown> {
  if (pathTail.length === 0) {
    return value as Record<string, unknown>;
  }
  const [head, ...rest] = pathTail;
  return { [head]: buildNestedObject(rest, value) };
}

function findProperty(
  node: ts.ObjectLiteralExpression,
  name: string,
): ts.PropertyAssignment | undefined {
  for (const prop of node.properties) {
    if (ts.isPropertyAssignment(prop)) {
      if (
        ts.isIdentifier(prop.name) ||
        ts.isStringLiteral(prop.name) ||
        ts.isNumericLiteral(prop.name)
      ) {
        if (prop.name.text === name) return prop;
      }
    }
  }
  return undefined;
}

function tryEvaluate(
  node: ts.Expression,
  sf: ts.SourceFile,
): { supported: boolean; value?: unknown } {
  try {
    return { supported: true, value: evaluateExpression(node, sf) };
  } catch {
    return { supported: false };
  }
}

function indentOf(ctx: PatchContext, node: ts.Node): number {
  const lineStart = ctx.source.lastIndexOf('\n', node.getStart(ctx.sf)) + 1;
  const leading = ctx.source.slice(lineStart, node.getStart(ctx.sf));
  const match = leading.match(/^\s*/);
  return match ? Math.floor(match[0].length / 2) : 0;
}

/** Replace or element-wise patch the initializer of an existing property. */
function patchValue(
  ctx: PatchContext,
  initializer: ts.Expression,
  value: unknown,
  indentLevel: number,
): void {
  if (Array.isArray(value) && ts.isArrayLiteralExpression(initializer)) {
    patchArray(ctx, initializer, value, indentLevel);
    return;
  }
  if (
    value !== null &&
    typeof value === 'object' &&
    ts.isObjectLiteralExpression(initializer) &&
    !Array.isArray(value)
  ) {
    patchWholeObject(ctx, initializer, value as Record<string, unknown>);
    return;
  }
  ctx.edits.push({
    start: initializer.getStart(ctx.sf),
    end: initializer.getEnd(),
    text: renderValue(value, indentLevel),
  });
}

/**
 * Patch an object literal in place: keep existing property lines (and their
 * comments) for unchanged keys, update changed ones recursively, drop removed
 * keys and append new ones before the closing brace.
 */
function patchWholeObject(
  ctx: PatchContext,
  node: ts.ObjectLiteralExpression,
  value: Record<string, unknown>,
): void {
  const existingKeys = new Set<string>();
  for (const key of Object.keys(value)) {
    existingKeys.add(key);
    patchObject(ctx, node, [key], value[key]);
  }
  for (const prop of node.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    const name =
      ts.isIdentifier(prop.name) ||
      ts.isStringLiteral(prop.name) ||
      ts.isNumericLiteral(prop.name)
        ? prop.name.text
        : null;
    if (name && !existingKeys.has(name)) {
      removeProperty(ctx, prop);
    }
  }
}

/**
 * Patch an array literal: unchanged elements keep their original text (which
 * preserves `LinkPreset.Home` style entries and inline comments); changed
 * elements are replaced; added/removed elements rewrite only the deltas.
 */
function patchArray(
  ctx: PatchContext,
  node: ts.ArrayLiteralExpression,
  value: unknown[],
  indentLevel: number,
): void {
  const elements = node.elements;
  const sameLength = elements.length === value.length;
  if (sameLength) {
    const allChanged = elements.map((el, i) => {
      const current = tryEvaluate(el, ctx.sf);
      return !(current.supported && deepEqual(current.value, value[i]));
    });
    if (!allChanged.some(Boolean)) return;
    elements.forEach((el, i) => {
      if (!allChanged[i]) return;
      if (
        value[i] !== null &&
        typeof value[i] === 'object' &&
        !Array.isArray(value[i]) &&
        ts.isObjectLiteralExpression(el)
      ) {
        const before = ctx.edits.length;
        patchWholeObject(ctx, el, value[i] as Record<string, unknown>);
        if (ctx.edits.length === before) {
          // patchWholeObject may not have recorded anything if formatting differs;
          // compare evaluated values once more before rewriting.
          const now = tryEvaluate(el, ctx.sf);
          if (!(now.supported && deepEqual(now.value, value[i]))) {
            ctx.edits.push({
              start: el.getStart(ctx.sf),
              end: el.getEnd(),
              text: renderValue(value[i], indentOf(ctx, el)),
            });
          }
        }
        return;
      }
      ctx.edits.push({
        start: el.getStart(ctx.sf),
        end: el.getEnd(),
        text: renderValue(value[i], indentOf(ctx, el)),
      });
    });
    return;
  }

  // Different length: rebuild element list but keep raw text for unchanged prefix items.
  const items: string[] = [];
  const childIndent = '  '.repeat(indentLevel + 1);
  for (let i = 0; i < value.length; i += 1) {
    const oldEl = elements[i];
    if (oldEl) {
      const current = tryEvaluate(oldEl, ctx.sf);
      if (current.supported && deepEqual(current.value, value[i])) {
        items.push(ctx.source.slice(oldEl.getStart(ctx.sf), oldEl.getEnd()));
        continue;
      }
    }
    items.push(renderValue(value[i], indentLevel + 1));
  }
  const closingIndent = '  '.repeat(indentLevel);
  const text =
    items.length === 0
      ? '[]'
      : `[\n${items.map((item) => `${childIndent}${item},`).join('\n')}\n${closingIndent}]`;
  ctx.edits.push({
    start: node.getStart(ctx.sf),
    end: node.getEnd(),
    text,
  });
}

/** Delete a property including its leading comment-free position and trailing newline. */
function removeProperty(ctx: PatchContext, prop: ts.PropertyAssignment): void {
  const sf = ctx.sf;
  const source = ctx.source;
  let start = prop.getFullStart();
  let end = prop.getEnd();
  // Extend to swallow trailing comma and the rest of the line.
  const after = source.slice(end);
  const comma = after.match(/^\s*,?/);
  if (comma) end += comma[0].length;
  const untilNewline = source.slice(end).match(/^[ \t]*\r?\n/);
  if (untilNewline) {
    end += untilNewline[0].length;
  }
  // Full start includes leading trivia (comments); keep comments belonging to
  // the next property by only starting at the preceding newline.
  const priorNewline = source.lastIndexOf('\n', prop.getStart(sf) - 1);
  const between = source.slice(priorNewline + 1, prop.getStart(sf));
  if (/^[ \t]*$/.test(between)) {
    start = priorNewline + 1;
  }
  // Drop the provisional edit added by the caller for final-segment deletion.
  ctx.edits = ctx.edits.filter(
    (edit) => !(edit.start >= prop.getStart(sf) && edit.start < prop.getEnd()),
  );
  ctx.edits.push({ start, end, text: '' });
}

function insertProperty(
  ctx: PatchContext,
  node: ts.ObjectLiteralExpression,
  key: string,
  value: unknown,
): void {
  const sf = ctx.sf;
  const source = ctx.source;
  const closeBrace = node.getEnd() - 1; // position of `}`
  const baseIndent = detectPropertyIndent(ctx, node);
  const rendered = `${formatKey(key)}: ${renderValue(value, baseIndent + 1)}`;
  const propertyLine = `${'  '.repeat(baseIndent)}${rendered},`;

  if (node.properties.length === 0) {
    const openBrace = node.getStart(sf);
    ctx.edits.push({
      start: openBrace,
      end: node.getEnd(),
      text: `{\n${propertyLine}\n${'  '.repeat(Math.max(0, baseIndent - 1))}}`,
    });
    return;
  }

  // Insert right before the closing brace's line, adding a comma to the last
  // property only when it does not already carry one.
  const lastProp = node.properties[node.properties.length - 1];
  const between = source.slice(lastProp.getEnd(), closeBrace);
  if (!between.includes(',')) {
    ctx.edits.push({
      start: lastProp.getEnd(),
      end: lastProp.getEnd(),
      text: ',',
    });
  }
  const lineStart = source.lastIndexOf('\n', closeBrace) + 1;
  const closingIndent = source.slice(lineStart, closeBrace);
  if (/^[ \t]*$/.test(closingIndent)) {
    ctx.edits.push({
      start: lineStart,
      end: lineStart,
      text: `${propertyLine}\n`,
    });
  } else {
    ctx.edits.push({
      start: closeBrace,
      end: closeBrace,
      text: `\n${propertyLine}\n`,
    });
  }
}

function detectPropertyIndent(
  ctx: PatchContext,
  node: ts.ObjectLiteralExpression,
): number {
  const props = node.properties;
  if (props.length > 0) {
    const first = props[0];
    const lineStart = ctx.source.lastIndexOf('\n', first.getStart(ctx.sf)) + 1;
    const leading = ctx.source.slice(lineStart, first.getStart(ctx.sf));
    const match = leading.match(/^[ \t]*/);
    if (match) return Math.floor(match[0].length / 2);
  }
  return indentOf(ctx, node) + 1;
}

function applyEdits(source: string, edits: TextEdit[]): string {
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end);
  let output = source;
  let lastStart = Number.POSITIVE_INFINITY;
  for (const edit of sorted) {
    if (edit.end > lastStart) {
      // Overlapping edits should never happen; guard against corrupting the file.
      throw new Error('Overlapping config edits detected');
    }
    output = output.slice(0, edit.start) + edit.text + output.slice(edit.end);
    lastStart = edit.start;
  }
  return output;
}
