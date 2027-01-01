// FAIL-STRUCT-0CC46467BCE1C4E24B0E-28 — Moved green main tips stay silent in director-catch while real staleness still alerts and refresh re-checks immediately
import { join } from 'node:path';
import { utimesSync } from 'node:fs';
import { catchTick } from '../../../kit/director-catch/live.js';
import { readJson, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { mainRatchetGate } from '../../../land-graph/train/live.js';
import { refreshMain } from '../../../land-graph/train/main-refresh.js';
import { mainStatus } from '../../../land-graph/train/main-status.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const OLD_HEAD = '8f0ce5cb6b668bf6ff9541a2f726465440a8c053';
const NEW_HEAD = '8c343976364c1277eac2c67e5f5e7e3dab29e629';
const THIRD_HEAD = 'a'.repeat(40);
const FOURTH_HEAD = 'b'.repeat(40);
const CHECKED_AT = '2026-12-22T02:28:08.102Z';

const ORGAN_FILES = [
  'elan/organs/op/landing-audit.jsonl',
  'elan/organs/op/ceo-ticks.jsonl',
  'elan/organs/pipeline-council/ticks.jsonl',
  'elan/organs/capacity-council/ticks.jsonl',
  'stage-meter/last-tick.json',
  'loop-agents/steward-mail/last-tick.json',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FAIL-STRUCT-0CC46467BCE1C4E24B0E-28',
    title: 'Moved green main tips stay silent in director-catch while real staleness still alerts and refresh re-checks immediately',
    async run(ctx) {
      const root = ctx.universeRoot;
      let tip = NEW_HEAD;
      const submits: string[][] = [];
      const wakes: string[] = [];

      const touchOrgans = (atMs: number) => {
        const at = new Date(atMs);
        for (const rel of ORGAN_FILES) {
          writeJsonAtomic(join(root, rel), {});
          utimesSync(join(root, rel), at, at);
        }
        writeJsonAtomic(join(root, 'loop-agents/heal/last-tick.json'), { at: at.toISOString() });
        utimesSync(join(root, 'loop-agents/heal/last-tick.json'), at, at);
      };

      const runCatch = (atMs: number) => {
        touchOrgans(atMs);
        return catchTick(root, atMs, {
          decisions: [],
          snapshot: { at: atMs, count: 0 },
          hosts: () => ['left', 'right'],
          surgery: { wake: graph => { wakes.push(graph); return true; }, value: () => 'not expected', repair: cell => cell.id },
          git: (args) => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? tip : '25' }),
          door: (args) => {
            if (args[0] === 'fail' && args[1] === 'submit') submits.push([...args]);
            return { rc: 0, out: '' };
          },
        });
      };

      writeJsonAtomic(join(root, 'land-rail/main-status.json'), {
        status: 'green',
        head: OLD_HEAD,
        checkedAt: CHECKED_AT,
        failingChecks: [],
      });

      // 1. Exact historical trigger (02:36:25Z, 8.28m after 02:28:08.102Z green): movedGreen must not fire Main status stale.
      const t1 = Date.parse('2026-12-22T02:36:25.000Z');
      const s1 = mainStatus(root, new Date(t1), tip);
      if (!s1.stale || !s1.movedGreen || s1.overdue) {
        return simWorldFailure(JSON.stringify(s1), 'Expected stale movedGreen=true overdue=false at t1');
      }
      const r1 = runCatch(t1);
      ctx.recorder.event('moved-green-t1', { active: r1.result.active, submits: submits.length });
      if (r1.result.active.includes('Main status stale:main') || submits.length !== 0) {
        return simWorldFailure(JSON.stringify({ active: r1.result.active, submits }), 'Moved green tip falsely fired Main status stale');
      }

      // 2. Another landing at 11.28m (< 20m silenceMin) still stays silent.
      tip = THIRD_HEAD;
      const t2 = Date.parse('2026-12-22T02:39:25.000Z');
      const r2 = runCatch(t2);
      ctx.recorder.event('moved-green-t2', { active: r2.result.active, submits: submits.length });
      if (r2.result.active.includes('Main status stale:main') || submits.length !== 0) {
        return simWorldFailure(JSON.stringify({ active: r2.result.active, submits }), 'Moved green tip under silenceMin falsely fired Main status stale');
      }

      // 3. Past silenceMin (20.87m >= 20m), even a moved green tip IS overdue and MUST alert.
      const t3 = Date.parse('2026-12-22T02:49:00.000Z');
      const s3 = mainStatus(root, new Date(t3), tip);
      if (!s3.stale || s3.movedGreen || !s3.overdue) {
        return simWorldFailure(JSON.stringify(s3), 'Expected overdue=true movedGreen=false at t3');
      }
      const r3 = runCatch(t3);
      ctx.recorder.event('overdue-t3', { active: r3.result.active, submits });
      if (!r3.result.active.includes('Main status stale:main') || JSON.stringify(wakes) !== JSON.stringify(['silence-watch-agent']) || submits.length !== 0) {
        return simWorldFailure(JSON.stringify({ active: r3.result.active, submits, wakes }), 'Overdue main status failed to wake the watch that checks main again');
      }

      const repeated = runCatch(t3);
      if (!repeated.result.active.includes('Main status stale:main') || JSON.stringify(wakes) !== JSON.stringify(['silence-watch-agent']) || submits.length !== 0) {
        return simWorldFailure(JSON.stringify({ active: repeated.result.active, submits, wakes }), 'Repeated overdue observation dispatched another wake');
      }

      // 4. Refresh finishes GREEN on THIRD_HEAD while tip moves to FOURTH_HEAD: records THIRD_HEAD and requests immediate re-check.
      let now = new Date('2026-12-22T02:50:00.000Z');
      const gate = mainRatchetGate(root, () => tip, async () => [], undefined, undefined, undefined, () => now);
      let recheckScheduled = 0;
      await refreshMain(root, {
        gate,
        ready: () => true,
        clock: () => now,
        check: async () => {
          tip = FOURTH_HEAD;
          return { rc: 0, out: '' };
        },
      }, undefined, () => { recheckScheduled++; });
      const afterRefresh = readJson<{ status: string; head: string; checkedAt: string }>(join(root, 'land-rail/main-status.json'));
      ctx.recorder.event('refresh-moved-green', { afterRefresh, recheckScheduled });
      if (afterRefresh?.status !== 'green' || afterRefresh.head !== THIRD_HEAD || afterRefresh.checkedAt !== '2026-12-22T02:50:00.000Z' || recheckScheduled !== 1) {
        return simWorldFailure(JSON.stringify({ afterRefresh, recheckScheduled }), 'Expected green recorded for THIRD_HEAD and immediate re-check requested');
      }

      // 5. Watch re-evaluates at t5 (past 5m wait_min): movedGreen is healthy so the watch episode closes cleanly.
      const t5 = Date.parse('2026-12-22T02:55:00.000Z');
      const r5 = runCatch(t5);
      const heal = readJson<{ episodes: Record<string, { status: string }> }>(join(root, 'loop-agents/fed-auditor/catch/heal.json'));
      const epStatus = heal?.episodes['Main status stale:main']?.status;
      ctx.recorder.event('healed-t5', { active: r5.result.active, epStatus });
      if (r5.result.active.includes('Main status stale:main') || epStatus !== 'closed') {
        return simWorldFailure(JSON.stringify({ active: r5.result.active, epStatus }), 'Expected Main status stale watch episode to close after fresh moved green');
      }

      // 6. Same-head staleness past status_max_age_min (11m > 10m) still alerts.
      tip = THIRD_HEAD;
      const t6 = Date.parse('2026-12-22T03:01:00.000Z');
      const r6 = runCatch(t6);
      ctx.recorder.event('same-head-stale-t6', { active: r6.result.active, submitCount: submits.length, wakes });
      if (!r6.result.active.includes('Main status stale:main') || JSON.stringify(wakes) !== JSON.stringify(['silence-watch-agent', 'silence-watch-agent']) || submits.length !== 0) {
        return simWorldFailure(JSON.stringify({ active: r6.result.active, submits, wakes }), 'Expected same-head stale > status_max_age_min to wake the watch that checks main again');
      }

      ctx.recorder.event('simkit.metric', { tasks: 6, completed: 6, hints: 0, calls: 6, costUsd: 0, timeMs: 1 });
      return { ok: true };
    },
  },
];
