// FAIL-STRUCT-67CD20316B0A2508C7EA-717 — Stage meter respects goal_deadline_min in director-catch organ staleness check
import { utimesSync } from 'node:fs';
import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { readJson, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { meterOnce } from '../../../kit/stage-meter/node.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const LAST_TICK_ISO = '2026-12-21T23:27:16.177Z';
const LAST_TICK_MS = Date.parse(LAST_TICK_ISO);
const MINUTE = 60_000;
const HEAD = 'a'.repeat(40);

const OTHER_ORGANS = [
  'elan/organs/op/landing-audit.jsonl',
  'elan/organs/op/ceo-ticks.jsonl',
  'elan/organs/pipeline-council/ticks.jsonl',
  'elan/organs/capacity-council/ticks.jsonl',
  'loop-agents/steward-mail/last-tick.json',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FAIL-STRUCT-67CD20316B0A2508C7EA-717',
    title: 'Stage meter respects goal_deadline_min in director-catch organ staleness check',
    async run(ctx) {
      const root = ctx.universeRoot;

      const touch = (rel: string, data: object, atMs: number) => {
        const at = new Date(atMs);
        writeJsonAtomic(join(root, rel), data);
        utimesSync(join(root, rel), at, at);
      };

      const runCatch = (atMs: number) => {
        const iso = new Date(atMs).toISOString();
        touch('land-rail/main-status.json', { head: HEAD, status: 'green', checkedAt: iso }, atMs);
        touch('loop-agents/heal/last-tick.json', { at: iso }, atMs);
        for (const rel of OTHER_ORGANS) touch(rel, {}, atMs);
        return catchTick(root, atMs, {
          decisions: [],
          snapshot: { at: atMs, count: 0 },
          hosts: () => ['left', 'right'],
          git: args => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? HEAD : '25' }),
          door: () => ({ rc: 0, out: '' }),
        });
      };

      // Seed the historical stamp from the 0.4.24 failure evidence.
      touch('stage-meter/last-tick.json', { at: LAST_TICK_ISO, metrics: 1 }, LAST_TICK_MS);

      // 1. 11 minutes after LAST_TICK_ISO (previously failed at >10m): must NOT fire Organ tick stale.
      const r11 = runCatch(LAST_TICK_MS + 11 * MINUTE);
      ctx.recorder.event('check-11m', { active: r11.result.active });
      if (r11.result.active.includes('Organ tick stale:stage-meter/last-tick.json')) {
        return simWorldFailure(JSON.stringify(r11.result.active), 'stage-meter fired Organ tick stale at 11m within 30m deadline window');
      }

      // 2. 25 minutes after LAST_TICK_ISO (< 30m): still within 2 * goal_deadline_min(15m), must stay silent.
      const r25 = runCatch(LAST_TICK_MS + 25 * MINUTE);
      ctx.recorder.event('check-25m', { active: r25.result.active });
      if (r25.result.active.includes('Organ tick stale:stage-meter/last-tick.json')) {
        return simWorldFailure(JSON.stringify(r25.result.active), 'stage-meter fired Organ tick stale at 25m within 30m deadline window');
      }

      // 3. 31 minutes after LAST_TICK_ISO (> 30m): genuine staleness MUST still alert.
      const r31 = runCatch(LAST_TICK_MS + 31 * MINUTE);
      ctx.recorder.event('check-31m', { active: r31.result.active });
      if (!r31.result.active.includes('Organ tick stale:stage-meter/last-tick.json')) {
        return simWorldFailure(JSON.stringify(r31.result.active), 'Expected Organ tick stale at 31m when stage-meter is genuinely stale');
      }
      const heal = readJson<{ episodes: Record<string, { evidence: string }> }>(join(root, 'loop-agents/fed-auditor/catch/heal.json'));
      if (heal?.episodes['Organ tick stale:stage-meter/last-tick.json']?.evidence !== `last=${LAST_TICK_ISO}`) {
        return simWorldFailure(JSON.stringify(heal?.episodes['Organ tick stale:stage-meter/last-tick.json']), 'Expected historical evidence format');
      }

      // 4. Refreshing via meterOnce clears the stale finding on the next catchTick.
      const refreshAt = LAST_TICK_MS + 32 * MINUTE;
      await meterOnce(root, refreshAt, {
        observe: async (_, at) => ({
          at,
          metrics: { lands_per_hour: 25 },
          throughputAt: null,
          risk: { schema: 'test', at: new Date(at).toISOString(), phase: 'test', sources: {} },
          overloadedHosts: [],
        }),
      });
      const r32 = runCatch(refreshAt);
      ctx.recorder.event('check-32m-refreshed', { active: r32.result.active });
      if (r32.result.active.includes('Organ tick stale:stage-meter/last-tick.json')) {
        return simWorldFailure(JSON.stringify(r32.result.active), 'Expected Organ tick stale to clear after meterOnce refresh');
      }

      return { ok: true };
    },
  },
];
