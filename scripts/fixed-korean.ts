// Fixed Korean in the page code: file, line and text of every Korean literal that is drawn whatever the screen's language is.
// Text that is already picked by language (korean ? … : …) is left out. Use: bun scripts/fixed-korean.ts <words in the path, e.g. components/terminal>
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

export interface FixedKorean { readonly file: string; readonly line: number; readonly text: string }
const KOREAN = /[가-힣]/u, PICKS = /korean|\bko\b|isKo|lang/iu;

/** The text is one side of a choice by language: on its own line, or in a korean ? … : … (or ko: …) that runs over several lines. */
export function picksLanguage(node: ts.Node, line: string): boolean {
  if (PICKS.test(line)) return true;
  for (let child = node, at = node.parent; at; child = at, at = at.parent) {
    if (ts.isConditionalExpression(at) && child !== at.condition && PICKS.test(at.condition.getText())) return true;
    if (ts.isPropertyAssignment(at) && PICKS.test(at.name.getText())) return true;
  }
  return false;
}

const literal = (node: ts.Node): string =>
  ts.isStringLiteralLike(node) || ts.isJsxText(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node) ? node.text : '';

export function fixedKorean(file: string, source: string): FixedKorean[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX), lines = source.split('\n'), rows: FixedKorean[] = [];
  const visit = (node: ts.Node): void => {
    const text = literal(node);
    if (KOREAN.test(text)) {
      const line = tree.getLineAndCharacterOfPosition(node.getStart()).line;
      if (!picksLanguage(node, lines[line]!)) rows.push({ file, line: line + 1, text: text.trim().replace(/\s+/gu, ' ') });
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return rows;
}

/** The English given to t('…') in a page, so that a missing Korean row is seen. */
export function spokenWords(file: string, source: string): string[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX), words: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && /^(?:t|words)$/u.test(node.expression.text)) {
      const first = node.arguments[0];
      for (const said of first && ts.isConditionalExpression(first) ? [first.whenTrue, first.whenFalse] : [first]) if (said && ts.isStringLiteralLike(said)) words.push(said.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return words;
}

if (import.meta.main) {
  const want = process.argv[2] ?? '', pwa = join(import.meta.dir, '../apps/pwa/src');
  for (const entry of readdirSync(pwa, { recursive: true, encoding: 'utf8' }).sort()) {
    if (!entry.endsWith('.tsx') || entry.includes('.test.') || !entry.includes(want)) continue;
    for (const row of fixedKorean(entry, readFileSync(join(pwa, entry), 'utf8'))) process.stdout.write(`${row.file}\t${row.line}\t${row.text}\n`);
  }
}
