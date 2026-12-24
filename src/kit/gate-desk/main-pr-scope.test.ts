import { requiredSceneFixture } from './main-trip-fixture.js';
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { landedBatchScript } from './live.js';
import type { Job } from './index.js';

test('main trip lists both PR commits and refuses a head without a merge base', () => {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'main-pr-scope-'));
  const run = (cmd: string, args: string[]) => spawnSync(cmd, args, { cwd: root, encoding: 'utf8', timeout: 60_000 }); // source: #55185 — one real required-scene run in a small repository; it takes seconds.
  const git = (...args: string[]) => { const r = run('git', args); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
  try {
    git('init', '-qb', 'main'); git('config', 'user.name', 'scene'); git('config', 'user.email', 'scene@example.invalid');
    requiredSceneFixture(root, (path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); });
    writeFileSync(join(root, 'package.json'), '{"name":"main-pr-scope"}'); git('add', '.'); git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    for (const file of ['first', 'second']) {
      writeFileSync(join(root, `src/${file}.test.ts`), `import { expect, test } from 'bun:test';\ntest('${file}', () => expect(1).toBe(1));\n`);
      git('add', '.'); git('commit', '-qm', file);
    }
    const head = git('rev-parse', 'HEAD'); git('checkout', '-qb', 'measured', base); git('merge', '--squash', head); git('commit', '-qm', 'landed');
    let main = git('rev-parse', 'HEAD');
    const measure = (head: string) => {
      const job: Job = { schema: 1, key: 'scope', kind: 'pregate-light', by: 'JUDGE', status: 'running', attempt: 1,
        params: { pr: '1527', head, merged: 'true', on_main: main }, submittedAt: '', queuedAt: '', updatedAt: '' };
      const script = landedBatchScript('', [], { tripsAtOnce: 1, max: 1, eachSec: 60, startWithinSec: 60 }, job);
      const r = run(process.execPath, ['-e', script]);
      expect(r.status).toBe(0);
      const line = r.stdout.split('\n').find(l => l.startsWith('__GATE_DESK_MAIN__ '));
      if (!line) throw new Error(r.stderr || r.stdout);
      return JSON.parse(line.slice('__GATE_DESK_MAIN__ '.length));
    };
    expect(measure(head)).toMatchObject({ listed: true, verdict: 'green', tests: ['src/first.test.ts', 'src/second.test.ts'],
      results: [{ name: 'src/first.test.ts', exit: 0 }, { name: 'src/second.test.ts', exit: 0 }] });
    // A merge landing keeps the PR head as its second parent; its entire PR still owns both files.
    git('checkout', '-qb', 'merge-landing', base); git('merge', '--no-ff', '-qm', 'merge PR', head);
    main = git('rev-parse', 'HEAD');
    expect(measure(head)).toMatchObject({ listed: true, verdict: 'green', tests: ['src/first.test.ts', 'src/second.test.ts'] });
    git('checkout', '--orphan', 'unrelated'); git('rm', '-rf', '.'); writeFileSync(join(root, 'other'), 'unrelated'); git('add', '.'); git('commit', '-qm', 'unrelated');
    expect(measure(git('rev-parse', 'HEAD'))).toMatchObject({ listed: false, verdict: 'unmeasured', tests: [] });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
