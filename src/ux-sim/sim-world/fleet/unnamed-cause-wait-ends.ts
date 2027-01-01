// The shipped graph, fake servers and a clock: no unrelated goal fails in these rounds.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { ledgerPath, nodeAutopsy, readLedger, walkConductorGraph, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { goal, world } from './fleet-place-in-two-minutes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UNNAMED-CAUSE-WAIT-ENDS', title: 'A wait for an unnamed cause ends',
  async run(ctx) {
    for (const mode of ['two', 'one', 'full', 'not-due', 'doctor-one', 'doctor-full', 'same-server', 'no-text', 'cut-elsewhere'] as const) {
      const first = { ...goal('G', mode === 'cut-elsewhere' ? 'verified' : 'autopsy', 'first'), files: undefined, summary: 'first body stopped\nfirst last line',
        ...(mode === 'same-server' ? { unnamedRetry: { batch: 'earlier', host: 'h1' }, triedHosts: ['h1'] } : {}), ...(mode === 'no-text' ? { goal: undefined } : {}),
        // its other try was cut on h3, which is gone since: h1 and h2 are offered, h1 first
        ...(mode === 'cut-elsewhere' ? { unnamedRetry: { batch: 'earlier', host: 'h1' }, triedHosts: ['h1', 'h3'], host: 'h3' } : {}) };
      const w = world(ctx.universeRoot, mode, { goals: [first], batches: [], hosts: mode === 'one' || mode === 'doctor-one' ? ['h1'] : ['h1', 'h2'] });
      let full = mode === 'full' || mode === 'doctor-full'; const mail: string[] = [];
      const base = w.d('seed');
      const ports = { ...base.ports, mail: (id: string) => { mail.push(id); return true; },
        resourceRoom: (host: string, inflight: number) => ({ cap: 1, slots: 1, left: host === 'h2' && full ? 0 : Math.max(0, 1 - inflight) }),
        readBatch: (_host: string, id: string) => w.seen.ended.includes(id) ? JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'G', state: 'failed', summary: 'second body stopped\nsecond last line' }] }) : null } as unknown as ConductorPorts;
      const round = async (n: number, min: number) => walkConductorGraph({ ...w.d(`${mode}-${n}`, min), ports });
      const fail = (what: string, expected: unknown, observed: unknown) => simWorldFailure(`${mode}: ${what}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
      if (mode === 'cut-elsewhere') {
        await round(1, 1);
        if (w.seen.launched.join() !== 'h2:G') return fail('the other try stays off the server of the unnamed end', 'h2:G', w.seen.launched);
        continue;
      }
      nodeAutopsy({ ...w.d(`${mode}-initial`), ports });
      if (w.goals().G?.wait?.code !== 'cause-unnamed') return fail('the doctor is asked and the goal waits', 'cause-unnamed', w.goals().G?.wait);
      if (mode === 'doctor-one' || mode === 'doctor-full') {
        const doctor = liveDeps(join(ctx.universeRoot, mode));
        if (!doctor.sendGoal) return fail('the doctor has its real queue door', true, false);
        await withPolicies({ fleet_note_chars: 500 }, async () => doctor.sendGoal!({ goal: 'G', version: '0.4.24', batch: 'first', host: 'h1', at: +w.d('doctor').now, cause: 'disk-full', way: 'done', action: 'free disk', reason: 'first last line', times: 1, before: [] }, w.d('doctor', 1).now));
      }
      for (let n = 1; n <= 8; n++) {
        if (mode === 'full' && n === 3) full = false;
        const run = await round(n, mode === 'not-due' ? n : n * 420);
        if (mode === 'not-due' && (run.path.includes('autopsy') || w.goals().G?.wait?.code !== 'cause-unnamed')) return fail('a wait not due skips autopsy and stays waiting', 'no autopsy; cause-unnamed', { path: run.path, wait: w.goals().G?.wait });
        if (mode !== 'not-due' && mode !== 'doctor-one' && mode !== 'doctor-full' && n === 1 && (!run.path.includes('autopsy') || run.outcomes[run.path.indexOf('harvest')] !== 'cause-due')) return fail('the shipped harvest routes a due wait without a new failure to autopsy', 'cause-due then autopsy', { path: run.path, outcomes: run.outcomes });
        const row = w.goals().G!;
        if (mode === 'full' && n < 3 && (row.status !== 'autopsy' || row.wait?.code !== 'cause-unnamed' || !run.path.includes('autopsy') || w.seen.launched.length)) return fail('a full other server is rechecked and keeps the goal waiting', 'autopsy wait; no launch', { status: row.status, wait: row.wait, path: run.path, launches: w.seen.launched });
        if ((mode === 'two' || mode === 'full') && row.status === 'placed' && row.host === 'h2') {
          if (row.batch && !w.seen.ended.includes(row.batch)) w.seen.ended.push(row.batch);
        }
      }
      const row = w.goals().G!;
      if (mode === 'one' && (row.status !== 'carded' || row.cls !== 'no-other-server' || row.why !== 'no other server: first last line')) return fail('one server closes with its cause and last line', 'carded: no-other-server', { status: row.status, cls: row.cls, why: row.why });
      if ((mode === 'two' || mode === 'full') && (row.status !== 'carded' || row.cls !== 'cause-unnamed' || row.why !== 'second last line' || !w.seen.launched.includes('h2:G'))) return fail('the other server runs and its last line closes the goal', 'h2:G; carded; cause-unnamed', { status: row.status, cls: row.cls, why: row.why, launched: w.seen.launched });
      if ((mode === 'doctor-one' || mode === 'doctor-full') && (row.status !== 'failed' || row.cls !== 'disk-full' || row.unnamedRetry || row.doctored?.[0]?.cause !== 'disk-full' || w.seen.launched.length)) return fail('the doctor queue wins over absence or fullness without a blind retry', 'failed; disk-full; doctored; no unnamed retry or launch', { status: row.status, cls: row.cls, doctored: row.doctored, retry: row.unnamedRetry, launched: w.seen.launched });
      if ((mode === 'same-server' || mode === 'no-text') && (row.status !== 'carded' || row.cls !== 'cause-unnamed' || row.why !== 'first last line' || row.wait || w.seen.launched.length)) return fail('a wait that nothing can move ends with its own last line', 'carded; cause-unnamed; first last line; no launch', { status: row.status, cls: row.cls, why: row.why, wait: row.wait, launches: w.seen.launched });
      if (mail.filter(id => id.startsWith('cause-unnamed:G:')).length !== 1) return fail('the doctor is asked once', 1, mail);
    }
    return { ok: true };
  },
}];
