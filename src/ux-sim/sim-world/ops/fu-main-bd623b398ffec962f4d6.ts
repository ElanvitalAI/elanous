// FU-MAIN-BD623B398FFEC962F4D6 — RECOVERY test failure 8C769415CC29E7D737D6-237: identity resolution against main tests
// Reproduce-first evidence. The failure row id is sha256(['test', testId, testId]) (failure-inbox recordFailure, fed by
// known-test-repair). The scene proves that formula through the REAL recordFailure in a fake state root, hashes every
// statically declared test identity in this checkout, requires the failing id to resolve to exactly the expected test,
// then runs that real test file and requires it to pass: the failure does not reproduce on main (already green).
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { failures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TARGET = '8C769415CC29E7D737D6';
const EXPECTED_FILE = 'src/els/update-all-origin.integration.test.ts';
const EXPECTED_NAME = 'real origin build reports flow through federation into per-host older-seat counts';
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
  const calls = [...src.matchAll(call)];
  const blocks = calls.filter(m => m[1] === 'describe').map(m => ({ name: m[3]!, s: m.index!, e: close(src, src.indexOf('(', m.index!)) }));
  const out = [file + ' > # Unhandled error between tests'];
  for (const m of calls) {
    const name = [...blocks.filter(b => b.s < m.index! && b.e > m.index!).map(b => b.name), m[3]!].join(' > ');
    out.push(name, file + ' > ' + name, m[3]!, file + ' > ' + m[3]!);
  }
  return out;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-MAIN-BD623B398FFEC962F4D6',
    title: "RECOVERY test failure 8C769415CC29E7D737D6-237: identity resolution against main tests",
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
        try { src = readFileSync(join(repo, file), 'utf8'); } catch { continue; }
        for (const name of identities(file, src)) {
          tried++;
          if (hash(name) === TARGET) hits.push(name);
        }
      }
      ctx.recorder.event('main-scan', { files: files.length, tried, hits });
      if (files.length < 1000) return simWorldFailure(`only ${files.length} test files listed`, 'checkout scan too small to be evidence');
      const want = EXPECTED_FILE + ' > ' + EXPECTED_NAME;
      if (hits.length < 1 || hits.some(h => h !== want)) return simWorldFailure(`identity resolved to [${hits.join(' | ')}]`, 'expected exactly ' + want);

      // 3) Run the resolved real test on main; it must pass (1 pass, 0 fail).
      const run = spawnSync(process.execPath, ['test', EXPECTED_FILE], { cwd: repo, encoding: 'utf8', timeout: 120_000 });
      const out = (run.stdout ?? '') + (run.stderr ?? '');
      if (run.status !== 0 || !/\b1 pass\b/.test(out) || !/\b0 fail\b/.test(out)) return simWorldFailure(`resolved test did not pass on main (exit ${run.status})`, out.slice(-400));
      ctx.recorder.event('main-run', { file: EXPECTED_FILE, tail: out.slice(-200) });
      return { ok: true };
    },
  },
];
