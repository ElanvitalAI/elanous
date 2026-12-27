// The nexus registry pass is short-lived. Keep its detached runner (and hence the
// existing PID birth fence, process group and timeout collector) across windows.
// SQLite hands off only run IDs. An accepted launch is never replayed on error.
import { Database } from 'bun:sqlite';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { readGraphFile } from '../graph-v2/graph-document.js';
import { policiesDir, withOpsValues } from '../kit/ops-values/reader.js';
import { psProcessStartMs, START_TOLERANCE_MS } from '../process/ps-start.js';
import { triggerRegistryPath } from './trigger-ledger-read.js';
import { graphDigest } from './trigger-memo.js';
import { readLaunch, runLaunchChild, type LaunchRow } from './trigger-launch.js';

function policy(stateRoot: string) {
  const file = 'tick-spawn.yaml';
  const raw = parse(readFileSync(join(policiesDir(), file), 'utf8'));
  const { resident_runs: runs, resident_idle_sec: idle, resident_poll_ms: poll } =
    withOpsValues(file, raw, { stateRoot }) as Record<string, number>;
  if (![runs, idle, poll].every(n => Number.isSafeInteger(n) && n > 0)) throw new Error('invalid resident tick policy');
  return { runs, idle, poll };
}

// Do not free a budget slot while a descendant from the previous run is
// still using it. Fail closed on an unreadable group, just like tickAlive.
function aloneInGroup() {
  const ps = spawnSync('ps', ['-A', '-o', 'pid=,pgid=,stat='], { encoding: 'utf8', timeout: START_TOLERANCE_MS });
  if (ps.status !== 0) return false;
  const members = ps.stdout.split('\n').map(line => line.trim().split(/\s+/))
    .filter(([pid, group, stat]) => Number(group) === process.pid && Number(pid) !== ps.pid && stat && !stat.startsWith('Z'));
  return members.length === 1 && Number(members[0]![0]) === process.pid;
}

type Slot = { pid: number; birth: string; next: string | null };
function revision(pinned: string, row: LaunchRow) {
  const hash = graphDigest(row.graphPath);
  return hash && JSON.stringify([pinned, row.graphPath, hash]);
}

export function offerTick(pinned: string, stateRoot: string, row: LaunchRow) {
  const db = new Database(triggerRegistryPath(stateRoot), { readwrite: true });
  try {
    if (!db.query("SELECT 1 FROM sqlite_master WHERE name='tick_workers'").get()) return;
    const slot = db.query<Slot, [string]>('SELECT * FROM tick_workers WHERE graph=? AND next IS NULL').get(row.graphId);
    if (!slot || slot.pid <= 1 || psProcessStartMs(slot.pid) !== Date.parse(slot.birth)) return;
    const rev = revision(pinned, row);
    if (!rev || policy(stateRoot).runs <= 1) return;
    const accepted = db.query(`UPDATE tick_workers SET next=?
      WHERE graph=? AND pid=? AND birth=? AND revision=? AND next IS NULL AND expires>?`)
      .run(row.runId, row.graphId, slot.pid, slot.birth, rev, Date.now());
    if (accepted.changes) return { pid: slot.pid, pidStartedAt: slot.birth };
  } finally { db.close(); }
}

export async function serveTicks(db: Database, stateRoot: string, first: string,
  report: (runId: string, result: { status: string; error?: string }, count: number) => void,
  closeBrains = async (): Promise<void> => (await import('../llm/acp-llm/route.js')).disposeAcpBrainPools()) {
  const row = readLaunch(db, first);
  const pinned = resolve(import.meta.dir, '../..');
  const rev = row && revision(pinned, row);
  let config: ReturnType<typeof policy> | undefined;
  try {
    if (row && rev && process.env.ELANOUS_TICK_NO_RESIDENT !== '1' && process.platform !== 'win32' && readGraphFile(row.graphPath)?.loop?.from_agent) {
      config = policy(stateRoot);
    }
  } catch (error) { console.warn('resident tick unavailable', error); }

  let runId = first;
  for (let count = 1; ; count++) {
    const result = await runLaunchChild(db, runId, stateRoot);
    // TRIGGER-SLOT-REFILL: an ACP brain this run asked stays warm for ten minutes, and the finished run kept its slot as long (brain-supply,
    // 12-23: done 02:13, slot free 02:23). Nothing here asks it again.
    await closeBrains().catch(error => console.warn('brain pool not closed', error));
    report(runId, result, count);
    if (!row || !rev || !config || count >= config.runs || result.status !== 'done' || process.exitCode) return;
    const launch = readLaunch(db, runId);
    if (launch?.status !== 'done' || launch.pid !== process.pid || !launch.pidStartedAt || !aloneInGroup()) return;
    const birth = launch.pidStartedAt;
    const expires = Date.now() + config.idle * 1000;
    db.exec(`CREATE TABLE IF NOT EXISTS tick_workers (
      graph TEXT PRIMARY KEY, pid INTEGER, birth TEXT, revision TEXT, expires INTEGER, next TEXT)`);
    // Only a completed command releases its reservation. A failed or killed
    // runner retains the normal group probe for any surviving descendants.
    const ready = db.transaction(() => {
      const saved = db.query(`INSERT INTO tick_workers VALUES (?, ?, ?, ?, ?, NULL)
        ON CONFLICT(graph) DO UPDATE SET pid=excluded.pid, birth=excluded.birth,
        revision=excluded.revision, expires=excluded.expires, next=NULL
        WHERE next IS NULL OR NOT EXISTS (SELECT 1 FROM graph_trigger_launches WHERE run_id=tick_workers.next AND status='running')`)
        .run(row.graphId, process.pid, birth, rev, expires);
      if (!saved.changes) return false;
      if (db.query("SELECT 1 FROM sqlite_master WHERE name='tick_groups'").get())
        db.query('DELETE FROM tick_groups WHERE id=? AND pid=?').run(runId, process.pid);
      return true;
    }).immediate();
    if (!ready) return;
    const key = [row.graphId, process.pid, birth] as const;
    const read = db.query<Slot, [string, number, string]>('SELECT next FROM tick_workers WHERE graph=? AND pid=? AND birth=?');
    for (;;) {
      await Bun.sleep(config.poll);
      const slot = read.get(...key);
      if (!slot) return;
      if (slot.next) {
        db.query('DELETE FROM tick_workers WHERE graph=? AND pid=? AND birth=?').run(...key);
        const next = readLaunch(db, slot.next);
        if (!next || next.graphId !== row.graphId || next.status !== 'running' || revision(pinned, next) !== rev) return;
        runId = slot.next;
        break;
      }
      // Race expiry against assignment in the same write. If assignment won,
      // consume it on the next iteration even if the deadline has passed.
      if (Date.now() >= expires &&
          db.query('DELETE FROM tick_workers WHERE graph=? AND pid=? AND birth=? AND next IS NULL').run(...key).changes) return;
    }
  }
}
