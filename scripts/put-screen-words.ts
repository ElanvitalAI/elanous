// Puts t('English') where a whole Korean literal stands in a page, and adds the Korean rows to the group's word file.
// Use: bun scripts/put-screen-words.ts <page, e.g. app/signup/page.tsx> <group, e.g. signup> <table>   (table: Korean, a tab, English on each line)
// It leaves for a person, and names: text inside a template or beside a value, text at module level, and text the table does not have.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { picksLanguage, wordFiles } from './fixed-korean.js';

const quoted = (text: string): string => `'${text.replace(/\\/gu, '\\\\').replace(/'/gu, "\\'").replace(/\n/gu, '\\n')}'`;
const insideFunction = (node: ts.Node): boolean => {
  for (let at = node.parent; at; at = at.parent) if (ts.isFunctionLike(at)) return true;
  return false;
};

export function putWords(file: string, source: string, table: ReadonlyMap<string, string>): { source: string; used: Array<[string, string]>; left: string[] } {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX), lines = source.split('\n');
  const edits: Array<[number, number, string]> = [], used = new Map<string, string>(), left: string[] = [];
  const visit = (node: ts.Node): void => {
    const part = ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node);
    if ((part || ts.isStringLiteralLike(node) || ts.isJsxText(node)) && /[가-힣]/u.test(node.text)) {
      const line = tree.getLineAndCharacterOfPosition(node.getStart()).line, text = node.text.trim().replace(/\s+/gu, ' '), english = table.get(text);
      if (picksLanguage(node, lines[line]!)) return;
      if (!english || part) { left.push(`${file}:${line + 1} ${text}`); return; }
      const inside = insideFunction(node), call = inside ? `t(${quoted(english)})` : quoted(english);
      used.set(english, text);
      if (!inside) left.push(`${file}:${line + 1} module level: call t() where it is drawn: ${english}`);
      if (ts.isJsxText(node)) {
        const raw = node.getFullText();
        edits.push([node.pos + raw.length - raw.trimStart().length, node.end - (raw.length - raw.trimEnd().length), `{${call}}`]);
      } else edits.push([node.getStart(), node.end, ts.isJsxAttribute(node.parent) ? `{${call}}` : call]);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  let out = source;
  for (const [from, to, text] of edits.sort((a, b) => b[0] - a[0])) out = out.slice(0, from) + text + out.slice(to);
  return { source: out, used: [...used], left };
}

if (import.meta.main) {
  const [page, group, tableFile] = process.argv.slice(2);
  if (!page || !group || !tableFile) throw new Error('say the page, the group and the table file');
  const pwa = join(import.meta.dir, '../apps/pwa/src'), wordFile = join(pwa, 'lib/words', `${group}.ts`);
  const table = new Map(readFileSync(tableFile, 'utf8').split('\n').filter((line) => line.includes('\t')).map((line) => line.split('\t') as [string, string]));
  const done = putWords(page, readFileSync(join(pwa, page), 'utf8'), table);
  writeFileSync(join(pwa, page), done.source);
  let words = readFileSync(wordFile, 'utf8');
  const known = wordFiles(join(pwa, 'lib')).map((one) => one.source).join('\n'); // a line another group already has is not written again
  for (const [english, korean] of done.used) {
    const key = `\n  ${quoted(english)}: `;
    if (!known.includes(key) && !words.includes(key)) words = words.replace(/\n\};\n$/u, `${key}${quoted(korean)},\n};\n`);
  }
  writeFileSync(wordFile, words);
  process.stdout.write(`${page}: ${done.used.length} lines put, ${done.left.length} left\n${done.left.map((row) => `  ${row}\n`).join('')}`);
}
