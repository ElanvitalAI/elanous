// FU-MAIN-D06B27392B4D76785A03 — RECOVERY test failure D9818863BB4D11AB0A31-233: identity resolution against main tests
// Reproduce-first evidence. known-test-repair submits test failures as submitFailure(testId, { kind: 'test', ref: testId }),
// so the failure row id is sha256(['test', testId, testId]) prefix (failure-inbox recordFailure). The scene proves that
// formula through the REAL recordFailure in a fake state root, then hashes every statically declared test identity in this
// checkout (bun describe/test/it paths and pytest test_* functions). Zero matches means main declares no test with this
// identity, so there is nothing on main to reproduce and no code change is warranted.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { failures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TARGET = 'D9818863BB4D11AB0A31';
const FIXTURE = 'src/fixture/sample.test.ts > sample > fails';
const FIXTURE_HASH = 'D4A17A15EF98C11A8018'; // computed independently (python hashlib)
const repo = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
const call = /\b(describe|test|it)(?:\.\w+(?:\([^)]*\))?)*\s*\(\s*(['"`])((?:\\.|(?!\2).)*)\2/g;

function close(src: string, open: number) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '(') depth++;
    else if (src[i] === ')' && !--depth) return i;
  }
  return src.length;
}

function identities(file: string, src: string) {
  const out = [file, file + ' > # Unhandled error between tests'];
  if (file.endsWith('.py')) {
    for (const m of src.matchAll(/def (test_\w+)/g)) out.push(m[1]!, file + '::' + m[1]!);
    return out;
  }
  const calls = [...src.matchAll(call)];
  const blocks = calls.filter(m => m[1] === 'describe').map(m => ({ name: m[3]!, s: m.index!, e: close(src, src.indexOf('(', m.index!)) }));
  for (const m of calls) {
    const name = [...blocks.filter(b => b.s < m.index! && b.e > m.index!).map(b => b.name), m[3]!].join(' > ');
    out.push(name, file + ' > ' + name, m[3]!, file + ' > ' + m[3]!);
  }
  return out;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-MAIN-D06B27392B4D76785A03',
    title: "RECOVERY test failure D9818863BB4D11AB0A31-233: identity resolution against main tests",
    async run(ctx) {
      // 1) The real failure inbox mints a test failure id as sha256(['test', id, id]) prefix + '-' + row index.
      const id = recordFailure(FIXTURE, { kind: 'test', ref: FIXTURE, by: 'sim' }, ctx.universeRoot, 1_800_000_000_000);
      ctx.recorder.event('fixture-failure', { id });
      if (id !== FIXTURE_HASH + '-0') return simWorldFailure(`fixture id ${id} != ${FIXTURE_HASH}-0`, 'identity formula drifted');
      if (failures(ctx.universeRoot).length !== 1) return simWorldFailure('fixture row count != 1', 'inbox did not persist one row');

      // 2) Reproduce first: does any test declared in this checkout carry the failing identity?
      const files = execFileSync('git', ['ls-files', '*.test.ts', '*.test.tsx', '*.test.mjs', '*.test.js', '*.py'], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28 })
        .split('\n').filter(Boolean);
      const hash = (s: string) => createHash('sha256').update(JSON.stringify(['test', s, s])).digest('hex').slice(0, 20).toUpperCase();
      let tried = 0;
      const hits: string[] = [];
      for (const file of files) {
        let src = '';
        try { src = readFileSync(join(repo, file), 'utf8'); } catch { continue; }
        for (const name of identities(file, src)) {
          tried++;
          if (hash(name) === TARGET) hits.push(name);
        }
      }
      ctx.recorder.event('main-scan', { files: files.length, tried, hits });
      if (files.length < 1000) return simWorldFailure(`only ${files.length} test files listed`, 'checkout scan too small to be evidence');
      if (hits.length !== 0) return simWorldFailure(`main declares ${hits.join(' | ')}`, 'failing identity exists on main — run it');
      return { ok: true };
    },
  },
];
