import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GATE-DESK-HOST-RUNNER-LOSS-HOLD',
  title: 'Repeated runner losses hold pregate host',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'desk');
    let now = Date.parse('2026-12-08T18:00:00Z');
    const store = fileDeskStore(root, () => now);
    const kinds = parseJobKinds(readFileSync(resolve('graphs/policies/job-kinds.yaml'), 'utf8'));
    const deps = () => ({ nowMs: now, runnerHost: 'hq', alive: () => false, kill: () => {}, launch: () => 123,
      room: () => [{ host: 'badhost', free: 10 }, { host: 'other', free: 5 }], registryHosts: () => new Set(['badhost', 'other']) });
    for (let i = 0; i < 5; i++) submit(store, kinds, { kind: 'pregate-light', by: 'TC', params: { pr: String(i), head: 'abc' } }, now);
    dispatchOnce(store, kinds, deps());
    now += 60_000;
    submit(store, kinds, { kind: 'pregate-light', by: 'TC', params: { pr: 'new', head: 'abc' } }, now);
    const result = dispatchOnce(store, kinds, deps());
    const rows = readFileSync(join(root, 'events.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { ev: string; host?: string });
    const observed = { lost: result.reaped.length, requeued: result.infraRequeued?.length, badhost: result.launched.filter((j) => j.host === 'badhost').length,
      other: result.launched.filter((j) => j.host === 'other').length, holds: rows.filter((r) => r.ev === 'runner-loss-host-hold' && r.host === 'badhost').length };
    ctx.recorder.event('runner-loss-burst', observed);
    if (JSON.stringify(observed) !== JSON.stringify({ lost: 5, requeued: 5, badhost: 0, other: 5, holds: 1 }))
      return { ok: false, reason: 'runner loss hold failed', diff: JSON.stringify(observed) };
    return { ok: true };
  },
}];
