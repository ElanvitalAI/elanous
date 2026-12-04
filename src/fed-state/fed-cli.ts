// `eln fed record|kpi|show|backfill` — the one CLI over the fed-state ledger.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Fact, isFactType, readFacts, recordFact } from './ledger.js';
import { fedKpi, formatFedKpi, liveHasWork, showFed, type FedKpi } from './kpi.js';

export function runFedRecordCli(type: string, opts: { seat?: string; cell?: string; state?: string; from?: string; to?: string; kind?: string; ref?: string; workReady?: boolean; at?: string; source?: string }): number {
  if (!isFactType(type)) { console.error(`fed record: unknown type ${type}`); return 2; }
  const ok = recordFact({ type, ...(opts.seat ? { seat: opts.seat.toUpperCase() } : {}), ...(opts.cell ? { cell: opts.cell } : {}), ...(opts.state ? { state: opts.state } : {}),
    ...(opts.from ? { from: opts.from.toUpperCase() } : {}), ...(opts.to ? { to: opts.to.toUpperCase() } : {}), ...(opts.kind ? { kind: opts.kind } : {}),
    ...(opts.ref ? { ref: opts.ref } : {}), ...(opts.workReady !== undefined ? { workReady: opts.workReady } : {}), ...(opts.at ? { ts: new Date(opts.at).toISOString() } : {}),
    source: opts.source ?? 'cli' });
  // fail-open for scripts: a ledger fault prints one line and exits 0.
  if (!ok) console.error('fed record: ledger write failed (fail-open)');
  return 0;
}

/**
 * `eln fed kpi [--advanced]` (FED-SNAPSHOT-SINGLE-FLIGHT · 대표 12-02 10:5x «git 조회는 advanced 에서만»):
 *   light (default) — fact ledger ⊕ msg store only: no git, no board walk. landed/h ⊕ idle-with-work come from the last
 *     --advanced run (fed-observe.yaml advancedMaxAgeSeconds) for the 1h window; else the ledger-only numbers, said so.
 *   --advanced — main's git log ⊕ the live board walk of every seat, through the single flight (one run per state root ·
 *     the result reused for cacheTtlSeconds · a second caller waits or gets the last result) under the hard deadline.
 */
export async function runFedKpiCli(opts: { window?: string; json?: boolean; advanced?: boolean }): Promise<number> {
  const now = new Date();
  const window = opts.window ?? '1h';
  const rc = await import('../fed-observe/run-control.js');
  const policy = rc.readRunControl();
  let k: FedKpi; let note: string | null = null;
  if (opts.advanced) {
    const sf = await import('../kit/single-flight/index.js');
    const disarm = sf.armHardDeadline(policy.deadlineMs, policy.graceMs);
    try {
      const safe = window.replace(/[^0-9a-z]/giu, '');
      const dir = rc.fedSnapshotDir();
      const cachePath = join(dir, `kpi-${safe}.json`);
      const read = (): { at: number; value: FedKpi } | null => {
        try { const c = JSON.parse(readFileSync(cachePath, 'utf8')) as { at: number; value: FedKpi }; return typeof c.at === 'number' ? c : null; } catch { return null; }
      };
      const r = await sf.singleFlight(join(dir, `kpi-${safe}.lock`), policy, read, () => {
        const v = fedKpi({ window, now, hasWork: liveHasWork(now) });
        try { mkdirSync(dir, { recursive: true }); const tmp = `${cachePath}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify({ at: Date.now(), value: v })); renameSync(tmp, cachePath); } catch { /* served once */ }
        return v;
      });
      if (r.value) { k = r.value; if (r.source !== 'computed') note = `(advanced result reused · ${Math.round(r.ageMs / 1000)}s old · ${r.source})`; }
      else { k = fedKpi({ window, now, gitLands: false }); note = '(advanced run busy · no result yet — ledger-only numbers)'; }
    } finally { disarm(); }
  } else {
    k = fedKpi({ window, now, gitLands: false });
    const adv = window === '1h' ? rc.readAdvancedValues(now.getTime(), policy.advancedMaxAgeMs) : null;
    if (adv) {
      const v = adv.values;
      if (v.landedPerHour !== null) { k.landedPerHour = v.landedPerHour; k.landed = Math.round(v.landedPerHour * k.hours); }
      if (v.idleWithWork) { k.idleWithWorkSeats = [...v.idleWithWork]; k.idleWithWorkHands = v.idleWithWork.length; }
      note = `(light · landed/h ⊕ idle-with-work from --advanced ${Math.round(adv.ageMs / 60_000)}m ago)`;
    } else {
      // FED-KPI-LANDED-ZERO (LAND-CAPACITY-AUTOSCALE ⑥ · 12-02 17:02 실측: light «landed/h 0» while main took 19 — lands never write a
      // fact, and no --advanced run was fresh): the pulse's newest throughput row (`eln pulse throughput` · its lands = main's git log of
      // the last hour — the same reading the guardian's allocator uses, kit/stage-slots measuredThroughput) · no git here.
      const pulse = window === '1h' ? (() => { try { const ss = require('../kit/stage-slots/live.js') as typeof import('../kit/stage-slots/live.js'); const sp = require('../autopilot/state-paths.js') as typeof import('../autopilot/state-paths.js'); return ss.measuredThroughput(sp.elanousStateRoot(), [], now.getTime()); } catch { return null; } })() : null;
      if (pulse && pulse.lands !== null && pulse.from.startsWith('pulse')) {
        k.landedPerHour = pulse.lands; k.landed = Math.round(pulse.lands * k.hours);
        note = `(light · landed/h from the ${pulse.from} throughput row · idle-with-work from facts only — \`eln fed kpi --advanced\` for git ⊕ the board walk)`;
      } else {
        // KPI-MEASURE-GIT-FIRST (12-04 18:43): a stale pulse row is a stopped writer, not zero lands — read main's first-parent log
        // (one local git call) · git unreadable → say «unmeasured», never the land-less fact ledger's 0.
        const kpiMod = require('./kpi.js') as typeof import('./kpi.js');
        const g = window === '1h' ? kpiMod.gitLandCount(new Date(now.getTime() - 3_600_000), now) : null;
        if (g !== null) { k.landedPerHour = g; k.landed = g; note = '(light · landed/h from git origin/main first-parent 1h (pulse row stale) · idle-with-work from facts only — `eln fed kpi --advanced` for the board walk)'; }
        else note = '(light · landed/h UNMEASURED — pulse row stale and git unreadable; the fact ledger carries no land facts · `eln fed kpi --advanced`)';
      }
    }
  }
  // OP-TURN-STATE-FIRST — the saved snapshot's ranked blocker ⊕ «blockers closed without OP» lead the KPIs (one latest.json).
  let top: string[] = []; let closedWithoutOp: unknown = null;
  try {
    const fo = require('../fed-observe/fed-observe-cli.js') as typeof import('../fed-observe/fed-observe-cli.js');
    top = fo.savedTopBlockerLines({ now }); closedWithoutOp = fo.readLatestSnapshot()?.topKpi ?? null;
  } catch { /* no saved snapshot */ }
  console.log(opts.json ? JSON.stringify({ ...k, closedWithoutOp, mode: opts.advanced ? 'advanced' : 'light', ...(note ? { note } : {}) }) : [...top, formatFedKpi(k), ...(note ? [note] : [])].join('\n'));
  return 0;
}

export function runFedShowCli(id: string, opts: { limit?: string; json?: boolean }): number {
  const rows = showFed(id, { limit: Number(opts.limit ?? 20) });
  if (opts.json) { console.log(JSON.stringify(rows)); return 0; }
  if (!rows.length) { console.log(`fed show ${id}: no facts`); return 0; }
  for (const f of rows) console.log(`${f.ts} ${f.type}${f.state ? `:${f.state}` : ''}${f.seat ? ` seat=${f.seat}` : ''}${f.decidedBy && f.decidedBy !== f.seat ? ` decidedBy=${f.decidedBy}` : ''}${f.doneBy ? ` doneBy=${f.doneBy}` : ''}${f.supervisedBy ? ` supervisedBy=${f.supervisedBy}` : ''}${f.cell ? ` cell=${f.cell}` : ''}${f.from ? ` ${f.from}→${f.to}` : ''}${f.kind ? ` kind=${f.kind}` : ''}${f.ref ? ` #${f.ref}` : ''}`);
  return 0;
}

/** Backfill mail posts (msg store) and lands (main merge commits «(#N)») for the last window. Idempotent by (type,source,ref). */
export async function runFedBackfillCli(opts: { window?: string; repo?: string; dryRun?: boolean }): Promise<number> {
  const { parseWindow } = await import('./kpi.js');
  const since = new Date(Date.now() - parseWindow(opts.window ?? '24h'));
  const have = new Set(readFacts({ since }).facts.map(f => `${f.type}|${f.ref}`));
  const add: Fact[] = [];
  try {
    const { defaultMsgStorePath } = await import('../msg/msg-store.js');
    const p = defaultMsgStorePath();
    if (existsSync(p)) {
      const { Database } = await import('bun:sqlite');
      const db = new Database(p, { readonly: true });
      try {
        const rows = db.query('SELECT id, sender, recipient, kind, created_at FROM msg_messages WHERE created_at >= ? ORDER BY id').all(since.toISOString()) as { id: number; sender: string; recipient: string; kind: string | null; created_at: string }[];
        for (const r of rows) if (!have.has(`mail|${r.id}`)) add.push({ ts: r.created_at, type: 'mail', state: 'post', from: r.sender, to: r.recipient, ...(r.kind ? { kind: r.kind } : {}), ref: String(r.id), source: 'backfill:msg' });
      } finally { db.close(); }
    }
  } catch (e) { console.error(`fed backfill: msg skipped (${e instanceof Error ? e.message : String(e)})`); }
  const git = spawnSync('git', ['-C', opts.repo ?? process.cwd(), 'log', 'origin/main', `--since=${since.toISOString()}`, '--first-parent', '--format=%cI%x09%s'], { encoding: 'utf8' });
  if (git.status === 0) for (const line of git.stdout.split('\n')) {
    const [ts, subj] = line.split('\t'); const m = subj ? /\(#(\d+)\)\s*$/.exec(subj) : null;
    if (ts && m && !have.has(`land|${m[1]}`)) add.push({ ts: new Date(ts).toISOString(), type: 'land', ref: m[1], source: 'backfill:git' });
  } else console.error('fed backfill: git log skipped');
  if (!opts.dryRun) for (const f of add) recordFact(f);
  console.log(`fed backfill: ${add.length} facts ${opts.dryRun ? '(dry-run)' : 'appended'} (mail ${add.filter(f => f.type === 'mail').length} · land ${add.filter(f => f.type === 'land').length})`);
  return 0;
}
