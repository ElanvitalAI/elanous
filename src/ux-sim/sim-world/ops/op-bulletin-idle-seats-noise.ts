import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { finishLaunch } from '../../../loops/trigger-launch.js';
import { listFires, openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

const packageRoot = resolve(import.meta.dir, '../../../..');
const minuteMs = 60_000;

export async function bulletinFires(root: string, withSignals: boolean) {
  const { legacy: _legacy, ...decl } = readTriggerDecl('graphs/triggers/op-bulletin.yaml', packageRoot);
  // Model the already cut-over bulletin while using the shipped trigger condition.
  const stateRoot = join(root, 'state');
  const bulletin = join(root, 'OPS', 'BULLETIN-NOW.md');
  mkdirSync(join(root, 'OPS'), { recursive: true });
  const db = openTriggerRegistry(stateRoot);
  const start = Date.parse('2026-12-07T00:00:00Z');
  const statuses: string[] = [];
  try {
    registerTrigger(db, decl, { now: new Date(start), packageRoot });
    for (let minute = 0; minute <= 120; minute++) {
      const now = () => new Date(start + minute * minuteMs);
      const events = await tickTriggers(db, {
        now,
        vars: { stateRoot, seatState: root },
        postCard: async () => 'sim-card',
        scheduleAction: async () => {},
        runGraph: async () => { throw new Error('Expected detached bulletin launch'); },
        probes: {
          now, watch: async () => null, mtimeMs: () => null, readJson: () => null,
          readLines: () => [], cells: async () => [], publishedVersions: async () => [],
          installedVersion: async () => null,
          idleSeats: async () => minute % 2 ? [{ seat: 'SIM-SEAT', sinceMs: now().getTime() }] : [],
          landedCount: async () => Number(withSignals && minute >= 15),
          handsUpCount: async () => Number(withSignals && minute >= 45),
        },
        launcher: {
          root: packageRoot,
          timeouts: { defaultSec: 120, perGraph: {}, lagWarnSec: 60, deferSec: 30, hqMax: 12 },
          start: async ({ runId }) => {
            writeFileSync(bulletin, 'Synthetic bulletin');
            utimesSync(bulletin, now(), now());
            finishLaunch(db, runId, 'done', now().toISOString(), null);
            return { pid: 1, pidStartedAt: now().toISOString() };
          },
          alive: () => false,
          stop: () => 'stopped',
        },
      });
      statuses.push(...events.filter(event => event.event === 'fired').map(event => event.cause ?? 'unknown'));
    }
    return {
      minutes: listFires(db, 'op-bulletin').reverse().map(row => (Date.parse(row.window) - start) / minuteMs),
      causes: statuses,
    };
  } finally {
    db.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OP-BULLETIN-IDLE-SEATS-NOISE',
  title: 'OP bulletin tolerates idle seat churn',
  async run(ctx) {
    const idle = await bulletinFires(join(ctx.universeRoot, 'idle'), false);
    const signals = await bulletinFires(join(ctx.universeRoot, 'signals'), true);
    ctx.recorder.event('op-bulletin.fires', { idle, signals });
    const ok = idle.minutes.join(',') === '0,30,60,90,120'
      && idle.causes.join(',') === 'predicate,max-wait,max-wait,max-wait,max-wait'
      && signals.minutes.join(',') === '0,15,45,75,105'
      && signals.causes.join(',') === 'predicate,predicate,predicate,max-wait,max-wait';
    return ok ? { ok } : { ok, reason: 'Unexpected bulletin fire schedule', diff: JSON.stringify({ idle, signals }) };
  },
}];
