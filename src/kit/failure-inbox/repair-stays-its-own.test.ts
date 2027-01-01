// A repair writes its last reason over `why`. The record still knows it as its own: a green test closes the record and leaves the repair as it is.
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitAt } from '../../git-fs/smart-run.js';
import { readLedger } from '../fleet-conductor/graph-nodes.js';
import { conductorDir } from './close-evidence.js';
import { bulkCloseFailures, closeFailure, failures, recordFailure } from './index.js';

test('a green test closes a record whose own repair stopped with another reason; the repair of another record stays in the way', async () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-own-')), now = Date.parse('2026-12-30T00:00:00Z'), dir = conductorDir(root), repo = join(root, 'repo');
  try {
    mkdirSync(dir, { recursive: true }); mkdirSync(repo);
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main'); git('commit', '-q', '--allow-empty', '-m', 'main'); const main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main);
    const names = ['stopped', 'waits', 'runs', 'foreign'] as const, cases: Record<string, string> = {}, goals: Record<string, object> = {}, id = {} as Record<(typeof names)[number], string>;
    for (const name of names) {
      const ref = `src/a.test.ts > ${name}`, goalId = `FU-MAIN-${name.toUpperCase()}`; cases[ref] = 'pass';
      id[name] = recordFailure(ref, { kind: 'test', ref, goalId }, root, now);
      goals[goalId] = { id: goalId, title: `RECOVERY test failure ${name === 'foreign' ? 'SOMEBODY-ELSE' : id[name]}`, why: 'hq-ship failed 3×', at: new Date(now).toISOString(),
        status: { stopped: 'carded', waits: 'verified', runs: 'placed', foreign: 'carded' }[name], ...(name === 'waits' ? {} : { host: 'hand-a' }) };
    }
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
    const file = join(root, 'readings.jsonl'); writeFileSync(file, ['hand-a', 'hand-b'].map(host => JSON.stringify({ file: 'src/a.test.ts', main, host, rc: 0, cases }) + '\n').join(''));
    const close = (name: (typeof names)[number]) => closeFailure(id[name], `test green ${file}`, root, now + 1000, { git: gitAt(repo) });
    // The bulk door ends goals, so it leaves one that names a server alone, as before.
    expect((await bulkCloseFailures([id.stopped], `test green ${file}`, true, root, now + 1000, { git: gitAt(repo) }))[0]!.status).toBe('refused');
    for (const name of ['stopped', 'waits', 'runs'] as const) expect((await close(name)).status).toBe('closed');
    await expect(close('foreign')).rejects.toThrow('owned elsewhere');
    const status = (name: string) => readLedger({ dir }).goals[`FU-MAIN-${name.toUpperCase()}`]!.status;
    expect(names.map(status)).toEqual(['carded', 'done', 'placed', 'carded']);
    expect(failures(root).find(r => r.id === id.foreign)!.closed).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
