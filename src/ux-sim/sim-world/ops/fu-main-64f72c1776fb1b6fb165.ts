// FU-MAIN-64F72C1776FB1B6FB165 — resolve the failure identity against the pinned main commit.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { failures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TARGET = '6D2DE0CF5BD92B220853';
const FIXTURE = 'src/fixture/sample.test.ts > sample > fails';
const FIXTURE_HASH = 'D4A17A15EF98C11A8018'; // computed independently (python hashlib)
const KINDS = ['test', 'main-red'] as const;
const repo = join(dirname(fileURLToPath(import.meta.url)), '../../../..');

// Syntax nodes, unlike parenthesis counting, exclude punctuation in strings and comments.
export function identities(file: string, src: string) {
  const source = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : file.endsWith('.mjs') ? ts.ScriptKind.JS : ts.ScriptKind.TS);
  const out = [file, file + ' > # Unhandled error between tests'];
  function visit(node: ts.Node, suites: string[]) {
    if (ts.isCallExpression(node)) {
      let expr: ts.Expression = node.expression;
      while (ts.isPropertyAccessExpression(expr) || ts.isCallExpression(expr)) expr = expr.expression;
      const name = node.arguments[0];
      if (ts.isIdentifier(expr) && ['describe', 'test', 'it'].includes(expr.text) && name &&
          (ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name))) {
        const text = name.text;
        const full = [...suites, text].join(' > ');
        out.push(full, file + ' > ' + full, text, file + ' > ' + text);
        const next = expr.text === 'describe' ? [...suites, text] : suites;
        for (const arg of node.arguments) visit(arg, next);
        return;
      }
    }
    ts.forEachChild(node, child => visit(child, suites));
  }
  visit(source, []);
  return out;
}

// The batch protocol is byte-framed. Missing, malformed or truncated objects are errors.
export function decodeObjects(data: Buffer, oids: string[]): string[] {
  let offset = 0;
  const sources: string[] = [];
  for (const oid of oids) {
    const end = data.indexOf(10, offset);
    if (end < 0) throw new Error(`missing object header: ${oid}`);
    const header = data.subarray(offset, end).toString('utf8');
    const match = /^([0-9a-f]+) blob (\d+)$/.exec(header);
    if (!match || match[1] !== oid) throw new Error(`cannot read object ${oid}: ${header}`);
    const size = Number(match[2]);
    offset = end + 1;
    if (!Number.isSafeInteger(size) || offset + size >= data.length || data[offset + size] !== 10)
      throw new Error(`truncated object: ${oid}`);
    sources.push(data.subarray(offset, offset + size).toString('utf8'));
    offset += size + 1;
  }
  if (offset !== data.length) throw new Error('unexpected batch output');
  return sources;
}

export function readRevisionTests(cwd: string, revision: string) {
  const sha = execFileSync('git', ['rev-parse', '--verify', `${revision}^{commit}`], { cwd, encoding: 'utf8' }).trim();
  const tree = execFileSync('git', ['ls-tree', '-r', '-z', '--full-tree', sha], { cwd, maxBuffer: 1 << 28 });
  const entries = tree.toString('utf8').split('\0').filter(Boolean).map(line => {
    const match = /^(\d+) (\w+) ([0-9a-f]+)\t([\s\S]+)$/.exec(line);
    if (!match) throw new Error('invalid git tree entry');
    return { mode: match[1]!, type: match[2]!, oid: match[3]!, file: match[4]! };
  }).filter(e => /\.test\.(?:ts|tsx|mjs)$/.test(e.file));
  if (entries.some(e => e.type !== 'blob' || e.mode === '120000')) throw new Error('test entry is not a regular blob');
  const oids = entries.map(e => e.oid);
  const data = oids.length ? execFileSync('git', ['cat-file', '--batch'], { cwd, input: oids.join('\n') + '\n', maxBuffer: 1 << 30 }) : Buffer.alloc(0);
  const sources = decodeObjects(data, oids);
  return { sha, entries: entries.map((e, i) => ({ file: e.file, src: sources[i]! })) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-MAIN-64F72C1776FB1B6FB165',
    title: 'RECOVERY test failure 6D2DE0CF5BD92B220853-234: identity resolution against main tests',
    async run(ctx) {
      const id = recordFailure(FIXTURE, { kind: 'test', ref: FIXTURE, by: 'sim' }, ctx.universeRoot, 1_800_000_000_000);
      ctx.recorder.event('fixture-failure', { id });
      if (id !== FIXTURE_HASH + '-0') return simWorldFailure(`fixture id ${id} != ${FIXTURE_HASH}-0`, 'identity formula drifted');
      if (failures(ctx.universeRoot).length !== 1) return simWorldFailure('fixture row count != 1', 'inbox did not persist one row');

      const { sha, entries } = readRevisionTests(repo, 'origin/main');
      if (entries.length < 1000) return simWorldFailure(`only ${entries.length} test files listed`, 'main scan too small to be evidence');
      const hash = (kind: string, s: string) => createHash('sha256').update(JSON.stringify([kind, s, s])).digest('hex').slice(0, 20).toUpperCase();
      let tried = 0;
      const hits: string[] = [];
      for (const { file, src } of entries) {
        for (const name of identities(file, src)) for (const kind of KINDS) {
          tried++;
          if (hash(kind, name) === TARGET) hits.push(kind + ':' + name);
        }
      }
      ctx.recorder.event('main-scan', { revision: sha, files: entries.length, tried, hits });
      if (hits.length !== 0) return simWorldFailure(`main declares ${hits.join(' | ')}`, 'failing identity exists on main — run it');
      return { ok: true };
    },
  },
];