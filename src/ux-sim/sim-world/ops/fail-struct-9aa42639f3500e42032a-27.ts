// FAIL-STRUCT-9AA42639F3500E42032A-27 — Landing rate below target routes to TRAIN-MANAGER without failure-inbox recurrence
import { utimesSync } from 'node:fs';
import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { readJson, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { loadIncidentPolicy, readIncidents } from '../../../kit/incident/index.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FAIL-STRUCT-9AA42639F3500E42032A-27',
    title: 'Landing rate below target routes to TRAIN-MANAGER without failure-inbox recurrence',
    async run(ctx) {
      const root = ctx.universeRoot;
      const now = Date.UTC(2026, 11, 22, 1, 52, 28);
      const minute = 60_000;
      const head = '1db77e25ac2d1a62eb7c430b85617d1d4bb018ec';
      const calls: string[][] = [];
      let count = 13;
      const wakes: string[] = [];
      const repairs: string[] = [];

      const stamp = (path: string, data: object, offsetMin: number) => {
        const at = new Date(now + offsetMin * minute);
        writeJsonAtomic(join(root, path), data);
        utimesSync(join(root, path), at, at);
      };
      const tick = (offsetMin: number) => {
        const at = now + offsetMin * minute;
        const iso = new Date(at).toISOString();
        stamp('land-rail/main-status.json', { head, status: 'green', checkedAt: iso }, offsetMin);
        stamp('loop-agents/heal/last-tick.json', { at: iso }, offsetMin);
        for (const p of [
          'elan/organs/op/landing-audit.jsonl',
          'elan/organs/op/ceo-ticks.jsonl',
          'elan/organs/pipeline-council/ticks.jsonl',
          'elan/organs/capacity-council/ticks.jsonl',
          'stage-meter/last-tick.json',
          'loop-agents/steward-mail/last-tick.json',
        ]) {
          stamp(p, {}, offsetMin);
        }
        return catchTick(root, at, {
          surgery: {
            wake: graph => { wakes.push(graph); return true; },
            value: () => true,
            repair: cell => { repairs.push(cell.id); return cell.id; },
          },
          decisions: [],
          snapshot: { at, count: 0 },
          hosts: () => ['host-a', 'host-b'],
          git: args => ({
            status: 0,
            stderr: '',
            stdout: args[0] === 'rev-parse' ? head : String(count),
          }),
          door: args => {
            calls.push([...args]);
            return { rc: 0, out: '' };
          },
        });
      };

      // T+0: 13 landings in 30m (< 50/h target) triggers Landing rate below target
      const r0 = tick(0);
      const failSubmits0 = calls.filter(a => a[0] === 'fail' && a[1] === 'submit' && a[2] === 'Landing rate below target');
      if (failSubmits0.length > 0) {
        return simWorldFailure(
          `Expected 0 fail-submit calls for Landing rate below target, got ${failSubmits0.length}`,
          'Landing rate below target must not be submitted to failure-inbox',
        );
      }
      if (!r0.result.active.includes('Landing rate below target:main')) {
        return simWorldFailure(JSON.stringify(r0.result.active), 'Expected Landing rate below target:main active');
      }

      if (!wakes.includes('land-graph') || !repairs.some(id => id.startsWith('HEAL-FIX-LANDING-RATE-BELOW-TARGET-'))) {
        return simWorldFailure(JSON.stringify({ wakes, repairs }), 'Expected land-graph wake and landing-rate repair cell');
      }

      // T+5m: the wake did not restore the signal, so the owner-repair rung runs.
      tick(5);
      const store = openMsgStore(join(root, 'msg/messages.db'));
      let ownerMsgs = 0;
      try {
        ownerMsgs = store.list('TRAIN-MANAGER', 0, 50).filter(m => m.body.includes('watch:Landing rate below target:main')).length;
      } finally {
        store.close();
      }
      if (ownerMsgs !== 1) {
        return simWorldFailure(`ownerMsgs=${ownerMsgs}`, 'Expected 1 owner-repair message to TRAIN-MANAGER');
      }

      // T+10m: recovers to 25/30m (50/h) -> closes watch episode and incident
      count = 25;
      tick(10);
      const healAfterRecover = readJson<{ episodes: Record<string, { status: string; owner: string }> }>(
        join(root, 'loop-agents/fed-auditor/catch/heal.json'),
      );
      const ep = healAfterRecover?.episodes['Landing rate below target:main'];
      if (ep?.status !== 'closed' || ep?.owner !== 'TRAIN-MANAGER') {
        return simWorldFailure(JSON.stringify(ep), 'Expected closed TRAIN-MANAGER episode after recovery');
      }

      // T+15m: drops again to 13/30m -> still never submits to failure-inbox
      count = 13;
      tick(15);
      const failSubmitsTotal = calls.filter(a => a[0] === 'fail' && a[1] === 'submit' && a[2] === 'Landing rate below target');
      if (failSubmitsTotal.length > 0) {
        return simWorldFailure(`failSubmitsTotal=${failSubmitsTotal.length}`, 'Landing rate below target recurred in failure-inbox');
      }

      // A case opened under the old policy (RUN-DOCTOR, recovery not sent yet) moves to the current owner and never reaches the inbox.
      const healFile = join(root, 'loop-agents/fed-auditor/catch/heal.json');
      const old = readJson<{ episodes: Record<string, Record<string, unknown>> }>(healFile)!;
      Object.assign(old.episodes['Landing rate below target:main']!, { owner: 'RUN-DOCTOR', recipe: { owner: 'RUN-DOCTOR', actions: ['recovery', 'owner-repair'] },
        status: 'open', rung: 0, dispatched: false, deadline: now + 60 * minute });
      writeJsonAtomic(healFile, old);
      calls.length = 0;
      tick(16);
      const moved = readJson<{ episodes: Record<string, { status: string; owner: string }> }>(healFile)!.episodes['Landing rate below target:main'];
      const submitted = calls.filter(a => a[0] === 'fail' && a[1] === 'submit' && a[2] === 'Landing rate below target').length;
      const movedOwner = readIncidents({ stateRoot: root, policy: loadIncidentPolicy().policy! })
        .find(i => i.key === 'watch:Landing rate below target:main' && i.state !== 'resolved')?.owner;
      if (submitted || moved?.owner !== 'TRAIN-MANAGER' || movedOwner !== 'TRAIN-MANAGER') {
        return simWorldFailure(JSON.stringify({ submitted, moved, movedOwner }), 'An open case of the old policy must move to TRAIN-MANAGER without an inbox row');
      }

      const incidents = readIncidents({ stateRoot: root, policy: loadIncidentPolicy().policy! });
      const inc = incidents.find(i => i.key === 'watch:Landing rate below target:main');
      ctx.recorder.event('landing-rate-watch', {
        failSubmits: failSubmitsTotal.length,
        ownerMsgs,
        episodeStatus: ep.status,
        incidentState: inc?.state ?? null,
      });
      ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: calls.length });
      return { ok: true };
    },
  },
];
