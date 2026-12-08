import { testSystemUnitRetirement } from './legacy-telegram-retirement.fixture.js';
// HQ-FENCE-HEARTBEAT-TRIGGER (0.4.3 P1 · TC):
// Verifies transfer step ③ (cronFenceVerdict + transferHq) recognizes a registered active host-scoped `hq heartbeat`
// trigger when the crontab has been migrated down to the single `loop trigger tick` safety-net line, while failing
// closed if the trigger is retired, hq-scoped, missing, or tick line is absent.
import { describe, expect, test } from 'bun:test';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { cronFenceVerdict, hasHostHeartbeatTrigger } from './fence-audit.js';
import { transferHq, type TransferDeps } from './transfer.js';
import { fileLeaseStore, serializeLease } from './lease.js';
import { migrateCrontabToTriggers } from '../loops/host-schedule-migrate.js';
import { listTriggers, openTriggerRegistry, readTriggerDecl, registerTrigger } from '../loops/trigger-registry.js';

const REPO = resolve(import.meta.dir, '../..');
const TICK_LINE = '*/2 * * * * cd /r && bun bin/elanous.mjs loop trigger tick --state-root /s --if-stale 100 --json >/dev/null 2>&1 # elanous-loop=graph-trigger-tick';
const HB_LINE = '*/10 * * * * cd /r && bun bin/elanous.mjs hq heartbeat >> /tmp/hb.log 2>&1';

describe('HQ-FENCE-HEARTBEAT-TRIGGER', () => {
  test('hasHostHeartbeatTrigger accepts active scope=host hq-heartbeat triggers and rejects retired/hq-scoped/unrelated', () => {
    expect(hasHostHeartbeatTrigger([{ graphId: 'cron-hq-heartbeat-a1b2', scope: 'host', stage: 'live' }])).toBe(true);
    expect(hasHostHeartbeatTrigger([{ graphId: 'cron-hq-heartbeat-a1b2', scope: 'host', stage: 'shadow' }])).toBe(true);
    expect(hasHostHeartbeatTrigger([{ graphId: 'cron-hq-heartbeat-a1b2', scope: 'host', stage: 'retired' }])).toBe(false);
    expect(hasHostHeartbeatTrigger([{ graphId: 'cron-hq-heartbeat-a1b2', stage: 'live' }])).toBe(false);
    expect(hasHostHeartbeatTrigger([{ graphId: 'cron-wt-hygiene-c3d4', scope: 'host', stage: 'live' }])).toBe(false);
    expect(hasHostHeartbeatTrigger([{ graphId: 'custom-hb', scope: 'host', stage: 'live', command: 'elanous hq heartbeat' }])).toBe(true);
  });

  test('cronFenceVerdict passes on tick-only migrated crontab when active host heartbeat trigger is registered', () => {
    const activeTriggers = [{ graphId: 'cron-hq-heartbeat-f00d', scope: 'host', stage: 'live' }];
    const pass = cronFenceVerdict(`${TICK_LINE}\n`, [], { triggers: activeTriggers });
    expect(pass).toMatchObject({
      ok: true,
      unfenced: 0,
      heartbeat: true,
      heartbeatSource: 'host-trigger',
      triggerTick: true,
      lineFenced: false,
      measurement: 'unfenced=0 heartbeat=true(trigger) tick=true lineFenced=false',
    });

    // Fail-closed: host trigger without tick line cannot fire -> rejected
    const noTick = cronFenceVerdict(`* * * * * hq-fence cron 'echo ok'\n`, [], { triggers: activeTriggers });
    expect(noTick.ok).toBe(false);
    expect(noTick.heartbeat).toBe(false);

    // Fail-closed: tick-only crontab with empty triggers -> rejected (backward-compatible)
    expect(cronFenceVerdict(`${TICK_LINE}\n`, [], { triggers: [] })).toMatchObject({
      ok: false,
      heartbeat: false,
      heartbeatSource: 'none',
      measurement: 'unfenced=0 heartbeat=false tick=true lineFenced=false',
    });

    // Legacy crontab with live hq heartbeat line keeps crontab source and exact measurement string
    expect(cronFenceVerdict(`${TICK_LINE}\n${HB_LINE}\n`, [])).toMatchObject({
      ok: true,
      heartbeat: true,
      heartbeatSource: 'crontab',
      measurement: 'unfenced=0 heartbeat=true tick=true lineFenced=false',
    });
  });

  test('12-01 crontab migration + registerTrigger satisfies cronFenceVerdict and transferHq step ③', () => {
    const root = mkdtempSync(join(tmpdir(), 'hq-fence-hb-trig-'));
    try {
      const fixture = readFileSync(join(REPO, 'src/loops/__fixtures__/crontab-hq-1201.txt'), 'utf8');
      const ops = join(root, 'ops-triggers');
      const report = migrateCrontabToTriggers({ crontab: fixture, dirs: { repo: ops, ops }, home: '/home/op' });
      const moved = new Set(report.rows.filter(r => r.graphId || r.bucket === 'retire').map(r => r.line));
      const commented = fixture.split('\n').map((line, i) =>
        moved.has(i + 1) && line.trim() && !line.trimStart().startsWith('#') ? `# moved-to-trigger ${line}` : line,
      ).join('\n');
      const migratedCron = commented.split('\n').map(l =>
        !l.trimStart().startsWith('#') && /\bloop trigger tick\b/.test(l) ? TICK_LINE : l,
      ).join('\n');

      const db = openTriggerRegistry(join(root, 'state'));
      let rows;
      try {
        for (const file of report.written) registerTrigger(db, readTriggerDecl(file, REPO));
        rows = listTriggers(db);
      } finally {
        db.close();
      }

      const verdict = cronFenceVerdict(migratedCron, [], { triggers: rows });
      expect(verdict.ok).toBe(true);
      expect(verdict.heartbeat).toBe(true);
      expect(verdict.heartbeatSource).toBe('host-trigger');

      // End-to-end transferHq dry-run step ③ using the migrated tick-only crontab + ---HQ-TRIGGERS--- payload
      const storePath = join(root, 'lease.json');
      const store = fileLeaseStore(storePath, () => 1_800_000_000);
      store.cas(null, serializeLease({ holder: 'hq-home', generation: 1, acquiredAt: 1_800_000_000, renewedAt: 1_800_000_000, ttlSeconds: 1500 }));
      const deps: TransferDeps = {
        home: 'hq-home',
        standby: 'hq-standby',
        store,
        journalDir: join(root, 'journal'),
        confirm: () => true,
        promote: () => ({ ok: true, apply: false, host: 'hq-standby', lines: [] }),
        mirrorCheck: () => ({ ok: true, measurement: 'mirror fresh 10s' }),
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
            return { status: 0, stdout: host === 'hq-home' ? 'HQ_FENCE_ALLOWED:1\n' : 'skipped\n', stderr: '' };
          }
          return { status: 0, stdout: '{}\n', stderr: '' };
        },
        reallocatePools: () => 0,
        returnSync: () => ({ ok: true, measurement: 'ok' }),
      };

      const dry = transferHq('promote', false, deps);
      expect(dry.ok).toBe(true);
      const step3 = dry.steps.filter(s => s.step.startsWith('③ cron fence'));
      expect(step3).toHaveLength(2);
      expect(step3.every(s => s.status === 'done' && s.measurement.includes('heartbeat=true(trigger)'))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

testSystemUnitRetirement();
