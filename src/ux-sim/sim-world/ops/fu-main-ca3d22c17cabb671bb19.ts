// FU-MAIN-CA3D22C17CABB671BB19 — RECOVERY test failure A70CC5E37C0D6FB27422-239: identity resolution against main tests
// Reproduce-first evidence. The failure row id is sha256(['test', testId, testId]) (failure-inbox recordFailure, fed by
// known-test-repair). The scene proves that formula through the REAL recordFailure in a fake state root, then hashes
// statically declared test identities in this checkout. A zero-match scan cannot prove absence: dynamic declarations
// and identity formats may be missed, so the failure remains unresolved.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { failures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TARGET = 'A70CC5E37C0D6FB27422';
const FIXTURE = 'src/fixture/sample.test.ts > sample > fails';
const FIXTURE_HASH = 'D4A17A15EF98C11A8018'; // computed independently (python hashlib, JSON separators with no spaces)
const repo = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
export function identities(file: string, src: string) {
  const out = [file + ' > # Unhandled error between tests'];
  const source = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const visit = (node: ts.Node, parents: string[]) => {
    if (ts.isCallExpression(node)) {
      let callee: ts.Expression = node.expression;
      while (ts.isPropertyAccessExpression(callee) || ts.isCallExpression(callee)) callee = callee.expression;
      const kind = ts.isIdentifier(callee) ? callee.text : '';
      const arg = node.arguments[0];
      if ((kind === 'describe' || kind === 'test' || kind === 'it') && arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))) {
        const name = [...parents, arg.text].join(' > ');
        out.push(name, file + ' > ' + name, arg.text, file + ' > ' + arg.text);
        const nested = kind === 'describe' ? [...parents, arg.text] : parents;
        node.arguments.forEach(child => ts.forEachChild(child, n => visit(n, nested)));
        return;
      }
    }
    ts.forEachChild(node, n => visit(n, parents));
  };
  visit(source, []);
  return out;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-MAIN-CA3D22C17CABB671BB19',
    title: "RECOVERY test failure A70CC5E37C0D6FB27422-239: identity resolution against main tests",
    async run(ctx) {
      // 1) The real failure inbox mints a test failure id as sha256(['test', id, id]) prefix + '-' + row index.
      const id = recordFailure(FIXTURE, { kind: 'test', ref: FIXTURE, by: 'sim' }, ctx.universeRoot, 1_800_000_000_000);
      ctx.recorder.event('fixture-failure', { id });
      if (id !== FIXTURE_HASH + '-0') return simWorldFailure(`fixture id ${id} != ${FIXTURE_HASH}-0`, 'identity formula drifted');
      if (failures(ctx.universeRoot).length !== 1) return simWorldFailure('fixture row count != 1', 'inbox did not persist one row');

      // 2) Reproduce first: does any test declared in this checkout carry the failing identity?
      const files = execFileSync('git', ['ls-files', '*.test.ts', '*.test.tsx', '*.test.mjs'], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28 })
        .split('\n').filter(Boolean);
      const hash = (s: string) => createHash('sha256').update(JSON.stringify(['test', s, s])).digest('hex').slice(0, 20).toUpperCase();
      let tried = 0;
      const hits: string[] = [];
      for (const file of files) {
        let src = '';
        try { src = readFileSync(join(repo, file), 'utf8'); } catch { return simWorldFailure(`cannot read tracked test file ${file}`, 'checkout scan incomplete'); }
        for (const name of identities(file, src)) {
          tried++;
          if (hash(name) === TARGET) hits.push(name);
        }
      }
      ctx.recorder.event('main-scan', { files: files.length, tried, hits });
      if (files.length < 1000) return simWorldFailure(`only ${files.length} test files listed`, 'checkout scan too small to be evidence');
      if (hits.length !== 0) return simWorldFailure(`main declares ${hits.join(' | ')}`, 'failing identity exists on main — run it');
      return simWorldFailure(`no matching identity for ${TARGET}`, 'failure remains unresolved');
    },
  },
];
