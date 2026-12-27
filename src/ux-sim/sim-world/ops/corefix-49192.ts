import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { listHarnessQueue, tickHarnessQueue } from '../../../harness/harness-queue.js';
import { collectAuthorDepth, runAuthorDepthShadow } from '../../../loops/orchestrator/author-depth.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49192',
  title: 'Approved spot supply reaches real author intake on the queue tick',
  async run(ctx) {
    const root = ctx.universeRoot;
    const at = new Date('2026-10-05T00:00:00Z');
    const releases = join(root, 'release');
    mkdirSync(releases, { recursive: true });
    const db = new Database(join(releases, 'features.sqlite'), { create: true });
    try {
      db.exec(`CREATE TABLE release_schedules (version TEXT PRIMARY KEY, cut_at TEXT NOT NULL, land_by TEXT, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL);
        CREATE TABLE features (id TEXT PRIMARY KEY, title TEXT NOT NULL, owner TEXT, kind TEXT, created_at TEXT NOT NULL);
        CREATE TABLE assignments (feature_id TEXT NOT NULL, version TEXT NOT NULL, status TEXT NOT NULL, disposition TEXT, evidence TEXT, title_override TEXT, owner TEXT, kind TEXT, priority TEXT, predecessors TEXT, deadline_version TEXT, ceo_minutes INTEGER, ceo_date TEXT, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL);
        CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, by TEXT NOT NULL, feature_id TEXT NOT NULL, version TEXT NOT NULL, field TEXT NOT NULL, "from" TEXT, "to" TEXT, released TEXT NOT NULL, dev TEXT NOT NULL, reason TEXT);
        CREATE TABLE imported_versions (version TEXT PRIMARY KEY, json_hash TEXT, imported_at TEXT);
        CREATE TABLE evidence (feature_id TEXT NOT NULL, version TEXT NOT NULL, ref TEXT NOT NULL, at TEXT NOT NULL, by TEXT NOT NULL);`);
      for (const [version, cut] of [['0.2.16', '2026-10-06T00:00:00Z'], ['0.2.17', '2026-10-07T00:00:00Z']])
        db.query('INSERT INTO release_schedules VALUES (?, ?, NULL, ?, ?)').run(version, cut, at.toISOString(), 'test');
      for (const [id, evidence] of [['APPROVED', 'Users can search their history'], ['INVALID', 'bun test'], ['ZZ-APPROVED', 'Users can search their history']]) {
        db.query('INSERT INTO features VALUES (?, ?, ?, NULL, ?)').run(id, 'Search history', 'MK', at.toISOString());
        db.query('INSERT INTO assignments (feature_id, version, status, evidence, owner, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(id, '0.2.16', 'yellow', evidence, 'MK', at.toISOString(), 'test');
      }
    } finally { db.close(); }
    // The observation child asks GitHub for open PRs; the test universe contains none.
    const fakeBin = join(root, 'fake-bin');
    mkdirSync(fakeBin, { recursive: true });
    writeFileSync(join(fakeBin, 'bun'), '#!/bin/sh\nprintf "[]\\n"\n', { mode: 0o755 });
    const oldPath = process.env.PATH, oldLive = process.env.ELANOUS_AUTHOR_SHADOW_LIVE;
    process.env.PATH = `${fakeBin}:${oldPath ?? ''}`;
    process.env.ELANOUS_AUTHOR_SHADOW_LIVE = '1';
    try {
      const deps = { root, prodFreezeRoot: root, now: () => at, cap: () => 0, pool: () => ({running: 0, pending: 0, reserved: 0, limit: 0}), processes: () => [], log: () => {},
        authorShadow: (stateRoot: string, now: Date) => runAuthorDepthShadow(stateRoot, now, options => collectAuthorDepth({ ...options, seats: ['MK'], caps: () => ({ MK: 0 }), running: () => ({ MK: 0 }), overlaps: () => [] })) };
      await tickHarnessQueue(deps);
      await tickHarnessQueue(deps);
    } finally {
      if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath;
      if (oldLive === undefined) delete process.env.ELANOUS_AUTHOR_SHADOW_LIVE; else process.env.ELANOUS_AUTHOR_SHADOW_LIVE = oldLive;
    }
    const ledgerPath = join(root, 'orchestrator', 'author-ledger.sqlite');
    let rows: Array<{cellId: string; status: string}> = [];
    if (existsSync(ledgerPath)) {
      const ledger = new Database(ledgerPath, { readonly: true });
      try { rows = ledger.query('SELECT cellId, status FROM requests ORDER BY cellId').all() as typeof rows; }
      finally { ledger.close(); }
    }
    const queue = listHarnessQueue({root});
    const approved = queue.filter(row => row.seat === 'MK' && row.kind === 'say' && row.status === 'queued'
      && row.input === '0.2.16 칸 APPROVED: Search history\nUsers can search their history');
    const invalid = queue.filter(row => row.input.includes('0.2.16 칸 INVALID'));
    const failures: string[] = [];
    if (approved.length !== 1) failures.push(`C1 expected one approved author job, observed ${approved.length}`);
    if (invalid.length !== 0 || !rows.some(row => row.cellId === 'INVALID' && row.status === 'held') || approved.length !== 1) failures.push(`E1 expected invalid held with 0 jobs and approved with 1 job, observed held=${rows.some(row => row.cellId === 'INVALID' && row.status === 'held')} invalid jobs=${invalid.length} approved jobs=${approved.length}`);
    if (approved.length !== 1) failures.push(`U1 expected tick to enqueue one approved author job, observed ${approved.length}`);
    if (queue.length !== 1 || rows.some(row => row.cellId === 'ZZ-APPROVED')) failures.push(`queue bound expected only two candidates and one queued job, observed ${JSON.stringify({ rows, queue })}`);
    // A row the queue refuses (a seat that does not exist) neither fails the tick nor holds back the row after it.
    const row = (id: string, seat: string) => ({ id, seat, cellId: id, version: '0.2.16', title: id, text: 'Users can search their history' });
    const refused = await tickHarnessQueue({ root, prodFreezeRoot: root, now: () => at, cap: () => 0, pool: () => ({running: 0, pending: 0, reserved: 0, limit: 0}), processes: () => [], log: () => {},
      authorShadow: () => ({ approved: [row('BAD', 'NO SUCH SEAT'), row('AFTER', 'MK')] }) as never }).then(() => '', String);
    const after = listHarnessQueue({root});
    if (refused || after.some(r => r.input.includes('칸 BAD')) || !after.some(r => r.input.includes('칸 AFTER'))) failures.push(`E2 expected the tick to live and AFTER to be queued, observed ${refused} ${JSON.stringify(after)}`);
    ctx.recorder.event('author-intake', { rows, queue });
    return failures.length ? simWorldFailure(failures.join('\u2028')) : {ok: true};
  },
}];
