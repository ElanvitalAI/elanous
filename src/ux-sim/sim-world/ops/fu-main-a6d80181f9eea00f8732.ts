// FU-MAIN-A6D80181F9EEA00F8732 — reproduce RECOVERY test failure AC22339BDFD7D6837122-114 on current main.
// The inbox id binds the original test name (TEST-INTERFERENCE-RATCHET in test/rules-contract.test.ts); the scene then
// drives the same real ratchet path the test runs — full repo scan against the frozen allowlist — and proves the
// ratchet is still live (not obsolete) on a fake repo in ctx.universeRoot: an unrestored env write is fresh, an
// allowlisted one is not. Expected values are literals.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { recordFailure } from '../../../kit/failure-inbox/index.js';
import { REPO_ROOT, judge, listTestFiles, parseAllowlist, scanFiles } from '../../../../scripts/ratchets/test-interference-patterns.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TEST = 'test/rules-contract.test.ts > TEST-INTERFERENCE-RATCHET — no new test-interference pattern outside allowlist > full test scan adds no new interference violation outside the frozen allowlist';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-MAIN-A6D80181F9EEA00F8732',
    title: 'Reproduce RECOVERY test failure AC22339BDFD7D6837122-114 (test-interference ratchet) on main',
    async run(ctx) {
      // 1. Identity: the failure-inbox hash of this test name is the board cell's failure id.
      const id = recordFailure(TEST, { kind: 'test', ref: TEST, by: 'sim' }, join(ctx.universeRoot, 'inbox'), 1800000000000);
      if (id !== 'AC22339BDFD7D6837122-0') return simWorldFailure(`identity: ${id}`, 'failure identity mismatch');

      // 2. Reproduction: the exact check of the failing test, on this checkout.
      const files = listTestFiles(REPO_ROOT);
      const allow = parseAllowlist(readFileSync(join(REPO_ROOT, 'scripts/ratchets/test-interference-patterns.allowlist.txt'), 'utf8'));
      const repo = judge(scanFiles(files, REPO_ROOT), allow);
      ctx.recorder.event('reproduction', { files: files.length, fresh: repo.fresh.length });
      if (!(files.length > 1000)) return simWorldFailure(`repo test files: ${files.length}`, 'repo scan found too few test files');
      if (repo.fresh.length !== 0) return simWorldFailure(`fresh: ${repo.fresh.map(v => `${v.file}:${v.line} ${v.form}`).join(' | ')}`, 'ratchet red on main');

      // 3. Liveness on a fake repo: the ratchet still catches a new violation and honours the allowlist.
      const fake = join(ctx.universeRoot, 'fake-repo');
      mkdirSync(join(fake, 'pkg'), { recursive: true });
      writeFileSync(join(fake, 'pkg', 'leak.test.ts'), [
        "import { test } from 'bun:test';",
        "test('leaks env', () => {",
        "  process.env.SIM_LEAK = '1';",
        '});',
        '',
      ].join('\n'));
      writeFileSync(join(fake, 'pkg', 'clean.test.ts'), "import { test, expect } from 'bun:test';\ntest('ok', () => { expect(1).toBe(1); });\n");
      const fakeFiles = listTestFiles(fake).sort();
      const violations = scanFiles(fakeFiles, fake);
      const red = judge(violations, parseAllowlist('')).fresh.map(v => `${v.file}:${v.line}:${v.form}`);
      const allowed = judge(violations, parseAllowlist('env-without-restore\tpkg/leak.test.ts\t1\n')).fresh.length;
      const observed = { fakeFiles, red, allowed };
      const expected = { fakeFiles: ['pkg/clean.test.ts', 'pkg/leak.test.ts'], red: ['pkg/leak.test.ts:3:env-without-restore'], allowed: 0 };
      ctx.recorder.event('liveness', observed);
      if (JSON.stringify(observed) !== JSON.stringify(expected)) return simWorldFailure(JSON.stringify(observed), 'ratchet liveness differs from literals');
      return { ok: true };
    },
  },
];
