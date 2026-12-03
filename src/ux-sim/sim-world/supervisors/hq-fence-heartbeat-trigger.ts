// SIM-WORLD supervisors · HQ-FENCE-HEARTBEAT-TRIGGER (0.4.3 P1 · TC)
// Proves transfer step ③ passes on a migrated tick-only crontab (12-01 fixture -> 68 triggers incl. scope:host hq-heartbeat)
// across 5 seeds × both engines, and fails closed when the host heartbeat trigger is retired or missing.
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cronFenceVerdict } from '../../../hq/fence-audit.js';
import { transferHq, type TransferDeps } from '../../../hq/transfer.js';
import { fileLeaseStore, serializeLease } from '../../../hq/lease.js';
import { migrateCrontabToTriggers } from '../../../loops/host-schedule-migrate.js';
import { listTriggers, openTriggerRegistry, readTriggerDecl, registerTrigger, retireTrigger } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const FIXTURE = join(REPO, 'src', 'loops', '__fixtures__', 'crontab-hq-1201.txt');
const TICK_LINE = '*/2 * * * * cd {runtimeRoot} && bun bin/elanous.mjs loop trigger tick --state-root {home}/.elanous --if-stale 100 --json >/dev/null 2>&1 # elanous-loop=graph-trigger-tick';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

async function sceneHqFenceHeartbeatTrigger(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const root = join(ctx.universeRoot, `hq-fence-hb-s${seed}`);
  mkdirSync(root, { recursive: true });

  const fixture = readFileSync(FIXTURE, 'utf8');
  const ops = join(root, 'ops-triggers');
  const report = migrateCrontabToTriggers({ crontab: fixture, dirs: { repo: ops, ops }, home: '/home/op' });
  const moved = new Set(report.rows.filter(r => r.graphId || r.bucket === 'retire').map(r => r.line));
  const commented = fixture.split('\n').map((line, i) =>
    moved.has(i + 1) && line.trim() && !line.trimStart().startsWith('#') ? `# moved-to-trigger ${line}` : line,
  ).join('\n');
  const migratedCron = commented.split('\n').map(l =>
    !l.trimStart().startsWith('#') && /\bloop trigger tick\b/.test(l) ? TICK_LINE : l,
  ).join('\n');

  const db = openTriggerRegistry(join(root, 'reg'));
  let rows;
  try {
    for (const file of report.written) registerTrigger(db, readTriggerDecl(file, REPO));
    rows = listTriggers(db);
  } finally {
    db.close();
  }

  // 1. Direct cronFenceVerdict on migrated tick-only crontab + registered triggers -> GREEN
  const verdict = cronFenceVerdict(migratedCron, [], { triggers: rows });
  if (!verdict.ok || !verdict.heartbeat || verdict.heartbeatSource !== 'host-trigger') {
    return fail('migrated-verdict-failed', `seed ${seed}: ${JSON.stringify(verdict)}`);
  }

  // 2. transferHq promote dry-run step ③ passes for both hosts with ---HQ-TRIGGERS---
  const now = 1_800_000_000 + seed * 60;
  const store = fileLeaseStore(join(root, 'lease.json'), () => now);
  store.cas(null, serializeLease({ holder: 'hq-home', generation: seed, acquiredAt: now, renewedAt: now, ttlSeconds: 1500 }));
  const deps: TransferDeps = {
    home: 'hq-home',
    standby: 'hq-standby',
    store,
    journalDir: join(root, 'journal'),
    confirm: () => true,
    promote: () => ({ ok: true, apply: false, host: 'hq-standby', lines: [] }),
    mirrorCheck: () => ({ ok: true, measurement: 'mirror fresh 5s' }),
    run: (host, script) => {
      if (script.includes('pathlib.Path.home')) return { status: 0, stdout: `${host}\n`, stderr: '' };
      if (script.includes('fence-audit --json')) {
        return {
          status: 0,
          stdout: `${migratedCron}\n---HQ-AUDIT---\n[]\n---HQ-TRIGGERS---\n${JSON.stringify(rows)}\n`,
          stderr: '',
        };
      }
      if (script.includes('HQ_FENCE_ALLOWED')) {
        return { status: 0, stdout: host === 'hq-home' ? `HQ_FENCE_ALLOWED:${seed}\n` : 'skipped\n', stderr: '' };
      }
      return { status: 0, stdout: '{}\n', stderr: '' };
    },
    reallocatePools: () => 0,
    returnSync: () => ({ ok: true, measurement: 'ok' }),
  };
  const dry = transferHq('promote', false, deps);
  if (!dry.ok) {
    return fail('transfer-step3-failed', `seed ${seed}: ${JSON.stringify(dry.steps)}`);
  }

  // 3. Fail-closed check: retiring the host heartbeat trigger makes step ③ fail
  const hbRow = rows.find(r => r.scope === 'host' && r.graphId.includes('hq-heartbeat'));
  if (!hbRow) return fail('no-hb-trigger-migrated', `seed ${seed}: missing host heartbeat trigger`);
  const db2 = openTriggerRegistry(join(root, 'reg'));
  let rowsAfterRetire;
  try {
    retireTrigger(db2, hbRow.graphId);
    rowsAfterRetire = listTriggers(db2);
  } finally {
    db2.close();
  }
  const retiredVerdict = cronFenceVerdict(migratedCron, [], { triggers: rowsAfterRetire });
  if (retiredVerdict.ok || retiredVerdict.heartbeat) {
    return fail('retired-hb-not-rejected', `seed ${seed}: ${JSON.stringify(retiredVerdict)}`);
  }

  ctx.recorder.event('sup:hq-fence-heartbeat-trigger', {
    seed,
    triggers: rows.length,
    hbGraphId: hbRow.graphId,
    verdict: verdict.measurement,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'HQ-FENCE-HEARTBEAT-TRIGGER',
    title: 'HQ-FENCE-HEARTBEAT-TRIGGER: transfer step ③ accepts registered host heartbeat trigger on migrated tick-only crontab and fails closed when retired',
    run: sceneHqFenceHeartbeatTrigger,
  },
];
