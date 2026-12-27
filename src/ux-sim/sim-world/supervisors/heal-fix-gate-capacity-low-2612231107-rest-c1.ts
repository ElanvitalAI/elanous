// HEAL-FIX-GATE-CAPACITY-LOW-2612231107-REST-C1 — Replay «Gate capacity low» and show that the rest of the line goes on and nobody has to free it.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { dispatchOnce, fileDeskStore, submit } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { readJson, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { loadIncidentPolicy, readIncidents } from '../../../kit/incident/index.js';
import { createTrainCheck } from '../../../land-graph/train/check.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HEAL-FIX-GATE-CAPACITY-LOW-2612231107-REST-C1',
    title: 'Replay Gate capacity low and show the rest of the line continues without manual freeing',
    async run(ctx) {
      const root = ctx.universeRoot;
      const now0 = Date.UTC(2026, 11, 23, 11, 7, 0);
      const minute = 60_000;
      const head = 'a'.repeat(40);
      const woke: string[] = [];
      const openedCells: string[] = [];
      const touchWatchFiles = (now: number) => {
        for (const path of [
          'elan/organs/op/landing-audit.jsonl',
          'elan/organs/op/ceo-ticks.jsonl',
          'elan/organs/pipeline-council/ticks.jsonl',
          'elan/organs/capacity-council/ticks.jsonl',
          'stage-meter/last-tick.json',
          'loop-agents/steward-mail/last-tick.json',
        ]) writeJsonAtomic(join(root, path), { at: new Date(now).toISOString() });
        writeJsonAtomic(join(root, 'loop-agents/heal/last-tick.json'), { at: new Date(now).toISOString() });
      };

      // 1. Replay «Gate capacity low» on pregate (eligible=aws3 < 2) while other lanes keep >= 2 hosts
      //    and an unrelated Main RED signal is also active.
      let pregateHosts = ['aws3'];
      let mainStatus: 'red' | 'green' = 'red';
      const runWatch = (offsetMin: number) => {
        const now = now0 + offsetMin * minute;
        touchWatchFiles(now);
        writeJsonAtomic(join(root, 'land-rail/main-status.json'), {
          head,
          status: mainStatus,
          checkedAt: new Date(now).toISOString(),
          redSince: new Date(now0).toISOString(),
          failingChecks: mainStatus === 'red' ? ['test'] : [],
        });
        return catchTick(root, now, {
          decisions: [],
          snapshot: { at: now, count: 0 },
          git: args => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? head : '1000' }),
          hosts: lane => (lane === 'pregate' ? pregateHosts : ['aws3', 'aws11']),
          surgery: {
            wake: graph => { woke.push(graph); return true; },
            value: () => 'not asked',
            repair: cell => { openedCells.push(cell.id); return cell.id; },
          },
          door: () => ({ rc: 0, out: 'ok' }),
        });
      };

      const first = runWatch(0);
      ctx.recorder.event('watch.gate_low', { active: first.result.active, woke, openedCells });
      if (!first.result.active.includes('Gate capacity low:pregate')
          || first.result.active.some(k => k.startsWith('Gate capacity low:') && k !== 'Gate capacity low:pregate')
          || !woke.includes('guardian-spot-workers')
          || !openedCells.some(id => id.startsWith('HEAL-FIX-GATE-CAPACITY-LOW-'))) {
        return simWorldFailure(JSON.stringify({ active: first.result.active, woke, openedCells }), 'Gate capacity low replay did not detect/wake');
      }

      // 2. While Gate capacity low:pregate is still active, the rest of the line continues:
      //    Main RED recovers to green and closes automatically after wait_min (5 min).
      mainStatus = 'green';
      const mid = runWatch(5);
      const healMid = readJson<{ episodes: Record<string, { status: string }> }>(join(root, 'loop-agents/fed-auditor/catch/heal.json'));
      const mainEpMid = healMid?.episodes[`Main RED:${head}`]?.status;
      const gateEpMid = healMid?.episodes['Gate capacity low:pregate']?.status;
      ctx.recorder.event('watch.rest_continues', { active: mid.result.active, mainEpMid, gateEpMid });
      if (mainEpMid !== 'closed' || gateEpMid !== 'open') {
        return simWorldFailure(JSON.stringify({ mainEpMid, gateEpMid }), 'Other line signal did not close while Gate capacity low remained open');
      }

      // 3. Capacity returns automatically (spot-1 joins pregate); Gate capacity low clears and closes without manual freeing.
      pregateHosts = ['aws3', 'spot-1'];
      const recovered = runWatch(11);
      const healEnd = readJson<{ episodes: Record<string, { status: string }> }>(join(root, 'loop-agents/fed-auditor/catch/heal.json'));
      const gateEpEnd = healEnd?.episodes['Gate capacity low:pregate']?.status;
      const gateIncident = readIncidents({ stateRoot: root, policy: loadIncidentPolicy().policy! })
        .find(i => i.key === 'watch:Gate capacity low:pregate');
      ctx.recorder.event('watch.gate_recovered', { active: recovered.result.active, gateEpEnd, incident: gateIncident?.state });
      if (recovered.result.active.some(k => k.startsWith('Gate capacity low:'))
          || gateEpEnd !== 'closed'
          || gateIncident?.state !== 'resolved') {
        return simWorldFailure(JSON.stringify({ active: recovered.result.active, gateEpEnd, incident: gateIncident?.state }), 'Gate capacity low did not close automatically after recovery');
      }

      // 4. Gate-desk: when pregate has 0 room, test-run (the rest of the line) still dispatches;
      //    when pregate capacity returns, the queued pregate job dispatches automatically without manual clearing.
      const kinds = loadJobKinds(undefined, root);
      let deskNow = now0;
      const store = fileDeskStore(join(root, 'desk'), () => deskNow);
      const pregateSub = submit(store, kinds, { kind: 'pregate-light', by: 'STEWARD', params: { pr: '55081', head } }, deskNow);
      const testSub = submit(store, kinds, { kind: 'sim-scene', by: 'JUDGE-BUTLER', params: { world: 'supervisors', scene: 's1', pr: '55082', head: 'b'.repeat(40) } }, deskNow);
      let pregateRoom: { host: string; free: number; slotCap?: number }[] = [];
      const testRoom = [{ host: 'test-1', free: 2, slotCap: 2, tags: ['capability:userns'] }];
      const pass1 = dispatchOnce(store, kinds, {
        nowMs: deskNow,
        runnerHost: 'hq',
        alive: () => true,
        kill: () => {},
        launch: () => 101,
        room: lane => (lane === 'pregate' ? pregateRoom : testRoom),
        registryHosts: () => new Set(['aws3', 'spot-1', 'test-1']),
      });
      ctx.recorder.event('desk.low_capacity', { launched: pass1.launched, queued: pass1.queued });
      if (pass1.launched.map(l => l.key).join(',') !== testSub.job.key || pass1.queued['pregate-light']?.count !== 1) {
        return simWorldFailure(JSON.stringify(pass1), 'Desk failed to dispatch rest of line while pregate had 0 capacity');
      }

      deskNow += minute;
      pregateRoom = [{ host: 'spot-1', free: 2, slotCap: 2 }];
      const pass2 = dispatchOnce(store, kinds, {
        nowMs: deskNow,
        runnerHost: 'hq',
        alive: () => true,
        kill: () => {},
        launch: () => 102,
        room: lane => (lane === 'pregate' ? pregateRoom : testRoom),
        registryHosts: () => new Set(['aws3', 'spot-1', 'test-1']),
      });
      ctx.recorder.event('desk.recovered', { launched: pass2.launched, queued: pass2.queued });
      if (pass2.launched.map(l => l.key).join(',') !== pregateSub.job.key || (pass2.queued['pregate-light']?.count ?? 0) !== 0) {
        return simWorldFailure(JSON.stringify(pass2), 'Queued pregate job did not resume automatically when capacity returned');
      }

      // 5. E1 pinned: capacity-limited train check resumes on a refreshed gate snapshot.
      const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
      policy.check.shards = ['ratchet'];
      const busy = { host: 'busy', spot: false };
      const spare = { host: 'spare', spot: false };
      const gateFile = join(root, 'ratchet-pool.json');
      writeFileSync(gateFile, JSON.stringify([busy]));
      const calls: string[] = [];
      const trainCheck = createTrainCheck({
        now: () => deskNow,
        ledger: row => ctx.recorder.event('train', row),
        check: async () => { throw Error('unexpected combined check'); },
        shards: {
          pool: async () => [busy, spare],
          ratchetPool: () => JSON.parse(readFileSync(gateFile, 'utf8')),
          run: async (_, host) => {
            calls.push(host.host);
            if (host.host === 'busy') {
              writeFileSync(gateFile, JSON.stringify([busy, spare]));
              return { verdict: 'unmeasured', detail: 'ratchet: queued for guardian capacity', signature: 'ratchet:no-free-slot' };
            }
            return { verdict: 'green', detail: 'passed' };
          },
        },
      }, policy);
      const trainRes = await trainCheck('commit-c1', 'main', [], false);
      ctx.recorder.event('train.resumed', { verdict: trainRes.verdict, calls });
      if (trainRes.verdict !== 'green' || calls.join(',') !== 'busy,spare') {
        return simWorldFailure(JSON.stringify({ verdict: trainRes.verdict, calls }), 'Train check did not resume on refreshed gate snapshot');
      }

      return { ok: true };
    },
  },
];
