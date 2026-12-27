import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { simCli } from '../../in-process-cli.js';
import { runGitCommand } from '../../../git-fs/runner.js';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { landTrainQueuePath } from '../../../land-graph/train/queue.js';

function withoutGhRepo<T>(fn: () => T): T {
  const prev = process.env.GH_REPO;
  delete process.env.GH_REPO;
  try { return fn(); } finally {
    if (prev === undefined) delete process.env.GH_REPO;
    else process.env.GH_REPO = prev;
  }
}

test('Scene 4 through release roster-reconcile: rollback, 28 repairs and a clean restart', async () => {
  const root = mkdtempSync(join(tmpdir(), 'roster-scene-'));
  try {
    const version = '1.2.3';
    const repo = join(root, 'repo');
    mkdirSync(repo);
    function git(...args: string[]) {
      const result = runGitCommand(repo, args);
      if (result.status !== 0) throw new Error(result.stderr);
    }
    git('init', '-q', '-b', 'main');
    git('remote', 'add', 'origin', repo);
    const items: Record<string, string>[] = [];
    const seed = (id: string, status: string, evidence = '') => items.push({
      id, title: id, status, evidence, updatedAt: new Date().toISOString(), updatedBy: 'fixture',
    });
    for (let i = 1; i <= 20; i++) {
      seed('LANDED-' + i, 'yellow');
      git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-q', '--allow-empty',
        '-m', `Repair (LANDED-${i}) (#${46000 + i})`, '-m', `칸: LANDED-${i}`);
    }
    seed('OPEN-ONE', 'green', '#47001');
    seed('OPEN-TWO', 'done', 'pr:47002');
    seed('OPEN-THREE', 'green', 'PR #47003');
    seed('KEEP-GREEN', 'green', 'pr:47004 superseded-by #47001');
    const board = join(root, 'release', version);
    mkdirSync(board, { recursive: true });
    writeFileSync(join(board, 'checklist.json'), JSON.stringify({ version, items, history: [] }));
    const file = landTrainQueuePath(root, {});
    mkdirSync(dirname(file), { recursive: true });
    const queue = [1, 2, 3, 4, 5].map(n => `${46000 + n}|queued\n`).join('') + '47001|keep\n';
    writeFileSync(file, queue);
    // #50299: snapshotSlug reads GH_REPO before cwd; clear it so the fixture path matches the child's GH_REPO: ''.
    const snapshot = withoutGhRepo(() => snapshotPath(root, { slug: null, cwd: repo }));
    mkdirSync(dirname(snapshot), { recursive: true });
    const run = (mode: 'in-process' | 'spawn' = 'in-process') => simCli(
      ['--config-dir', root, 'release', 'roster-reconcile', '--version', version, '--repo', repo, '--json'],
      { mode, stateRoot: root, configRoot: root, allowPaths: [['release', 'roster-reconcile']],
        env: { HOME: root, GH_REPO: '', LAND_TRAIN_QUEUE: file, LAND_TRAIN_QUEUE_LOCK: file + '.lk' } });
    const unavailable = await run();
    expect(unavailable.stderr).toContain('Refresh the shared open PR snapshot');
    expect(unavailable.exitCode).not.toBe(0);
    const publish = (body: string) => writeFileSync(snapshot, JSON.stringify({ v: 1, slug: null, fetchedAt: Date.now(),
      prs: [{ number: 47001, title: 'Restored work', body, files: [] }] }));
    publish('Cell: OPEN-ONE');
    const path = join(root, 'release', 'features.sqlite');
    const success = async (mode: 'in-process' | 'spawn' = 'in-process') => {
      const result = await run(mode);
      if (result.exitCode !== 0) throw new Error(result.stderr + result.stdout);
      return JSON.parse(result.stdout.trim());
    };
    const first = await success();
    expect(first.by_kind).toEqual({ M1: 20, M2: 3, M3: 0, M4: 5, M5: 0 });
    expect(first.dup_lands).toEqual([]);
    expect(first.judge_requested_m1).toHaveLength(20);
    expect(readFileSync(file, 'utf8')).toBe('47001|keep\n');
    const check = new Database(path);
    try {
      const rows = () => check.query('SELECT feature_id, status, evidence FROM assignments ORDER BY feature_id').all();
      expect(rows()).toContainEqual({ feature_id: 'KEEP-GREEN', status: 'green', evidence: 'pr:47004 superseded-by #47001' });
      expect(rows()).toContainEqual({ feature_id: 'LANDED-1', status: 'yellow', evidence: '#46001' });
      expect(check.query("SELECT count(*) AS n FROM assignments WHERE status='yellow'").get()).toEqual({ n: 23 });
      const events = () => check.query('SELECT count(*) AS n FROM events').get();
      const count = events();
      expect((await success()).by_kind).toEqual({ M1: 0, M2: 0, M3: 0, M4: 0, M5: 0 });
      expect(events()).toEqual(count);
      check.exec("UPDATE assignments SET evidence=NULL WHERE feature_id LIKE 'LANDED-%'");
      check.exec(`CREATE TRIGGER reject_cell BEFORE UPDATE ON assignments WHEN NEW.feature_id='LANDED-9'
        BEGIN SELECT RAISE(ABORT,'scene rejection'); END`);
      const before = rows();
      writeFileSync(file, queue);
      const rejected = await run();
      expect(rejected.exitCode).not.toBe(0);
      expect(rejected.stderr).toContain('scene rejection');
      expect(rows()).toEqual(before);
      expect(events()).toEqual(count);
      expect(readFileSync(file, 'utf8')).toBe(queue);
      check.exec('DROP TRIGGER reject_cell');
      publish('Cell: LOST-CELL');
      expect((await success()).by_kind).toMatchObject({ M1: 20, M3: 1, M4: 5 });
      expect(check.query("SELECT status, disposition FROM assignments WHERE feature_id='LOST-CELL'").get())
        .toEqual({ status: 'yellow', disposition: 'block' });
      // Simulate exit between the queue rename and SQLite COMMIT. A fresh
      // process must recover the old queue before measuring the next batch.
      writeFileSync(file + '.roster-undo', JSON.stringify({ version, reason: 'interrupted',
        before: queue, after: '47001|keep\n' }));
      check.exec("UPDATE assignments SET evidence='#99001' WHERE feature_id='KEEP-GREEN'");
      expect((await success('spawn')).by_kind).toMatchObject({ M3: 0, M4: 5, M5: 1 });
      const afterRecovery = events();
      expect((await success()).by_kind).toMatchObject({ M1: 0, M2: 0, M3: 0, M4: 0, M5: 1 });
      expect(events()).toEqual(afterRecovery);
      expect(readFileSync(file, 'utf8')).toBe('47001|keep\n');
    } finally { check.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 90_000);
