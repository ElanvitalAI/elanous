import { Database } from 'bun:sqlite';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const id = 'FU-MAIN-3308A1FF41CE4ED44D11-REST-OPEN';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Fleet screen union keeps production frames and optionally includes test frames',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'screen-home');
    const prod = join(home, '.elanous');
    const other = join(ctx.universeRoot, 'screen-other');
    const test = join(ctx.universeRoot, 'screen-test', '.elanous-test');
    const manifests = [
      { state: prod, id: 'alpha', label: 'production-label', time: 200 },
      { state: other, id: 'beta', label: 'other-label', time: 100 },
      { state: test, id: 'gamma', label: 'test-label', time: 300 },
    ];
    const paths = manifests.map(({ state, id: rowId, label, time }) => {
      const path = join(state, 'pty', 'manifest.db');
      mkdirSync(join(state, 'pty'), { recursive: true });
      const db = new Database(path);
      try {
        db.run('CREATE TABLE pty_manifest (id TEXT, kind TEXT, cmd TEXT, workdir TEXT, owner_pid INTEGER, instance TEXT, started_at INTEGER, alive INTEGER, exit_code INTEGER, snapshot TEXT, snapshot_at INTEGER, frame TEXT, frame_at INTEGER, run_id TEXT, space_id TEXT, session_id TEXT, closed_at INTEGER, updated_at INTEGER)');
        db.run('INSERT INTO pty_manifest VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', [rowId, 'self', 'x', null, 1, label, time, 1, null, '', 0, rowId, time, '', '', '', 0, time]);
      } finally { db.close(); }
      return path;
    });
    const registry = join(prod, 'logs', 'instances.json');
    mkdirSync(join(prod, 'logs'), { recursive: true });
    writeFileSync(registry, JSON.stringify({ instances: [
      { name: 'other', stateDir: other, pid: process.pid, startedAt: 'x', kind: 'prod' },
      { name: 'test:fixture', stateDir: test, pid: process.pid, startedAt: 'x', kind: 'test' },
      { name: 'other-again', stateDir: other, pid: process.pid, startedAt: 'x', kind: 'prod' },
    ] }));
    const files = [...paths, registry];
    const before = files.map(path => readFileSync(path));
    const run = (includeTest: boolean) => {
      const args = ['fleet', 'screen', '--all', '--json'];
      if (includeTest) args.push('--include-test');
      const child = spawnElanousSync(args, {
        cwd: repo, stateDir: test, env: { ...process.env, HOME: home, ELANOUS_CONFIG_DIR: '' },
        encoding: 'utf8', timeout: 60_000,
      });
      if (child.error || child.status !== 0) throw new Error(`fleet screen failed: ${child.error?.message ?? child.stderr}`);
      const rows = JSON.parse(String(child.stdout)) as Array<{ id: string; instance: string }>;
      if (!Array.isArray(rows)) throw new Error('fleet screen returned a non-array');
      return rows.map(row => [row.id, row.instance]);
    };
    try {
      const first = run(false);
      const again = run(false);
      const included = run(true);
      const checks = {
        defaultUnion: JSON.stringify(first) === JSON.stringify([['beta', 'other-label'], ['alpha', 'production-label']]),
        repeat: JSON.stringify(again) === JSON.stringify([['beta', 'other-label'], ['alpha', 'production-label']]),
        includesTest: JSON.stringify(included) === JSON.stringify([['beta', 'other-label'], ['alpha', 'production-label'], ['gamma', 'test-label']]),
        readOnly: files.every((path, index) => readFileSync(path).equals(before[index]!)),
      };
      ctx.recorder.event('fleet.screen.union', { checks, first, again, included });
      return Object.values(checks).every(Boolean) ? { ok: true } : simWorldFailure('fleet screen union mismatch', JSON.stringify(checks));
    } catch (error) {
      return simWorldFailure('fleet screen execution failed', String(error));
    }
  },
}];
