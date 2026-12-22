// Entry-point synthetic outages: file receipts and detached child ports, no live processes or mail.
import { mkdirSync, writeFileSync, utimesSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadMandate, type Mandate } from '../../../kit/op-mandate/index.js';
import { runCeoTick, type Door } from '../../../kit/op-mandate/live.js';
import type { RevivalProbe } from '../../../kit/op-mandate/revival.js';
import type { SimWorldScenario } from '../types.js';

const MIN = 60_000; // not-policy: unit conversion
const T = Date.parse('2026-12-22T00:00:00Z');
const ids = ['PROOF', 'EDGE-STALE-HOLDER', 'EDGE-SLOW-OK', 'EDGE-STARVED'] as const;
export type Scene = typeof ids[number];
export async function reviveScene(root: string, scene: Scene) {
  const m = loadMandate();
  const address = 'TRAIN-MANAGER';
  const policy: Mandate = { ...m, revival: { ...m.revival, roll_call: [address], verify_within_min: 2 },
    inputs: { ...m.inputs, elan_reports: { ...m.inputs.elan_reports!, elans: { [address]: 'train-manager/last-tick.json' } } } };
  const file = join(root, 'loop-agents/train-manager/last-tick.json');
  const write = (p: string, at: number) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, JSON.stringify({ at: new Date(at).toISOString() })); utimesSync(p, at / 1000, at / 1000); };
  write(file, T - 6 * 60 * MIN);
  const calls: string[][] = []; const spawns: string[][] = [];
  const door: Door = argv => { calls.push([...argv]); return { rc: 0, out: 'delivered' }; };
  const probe: RevivalProbe = (_a, _r, now) => ({ timeoutSec: 120, cadenceMin: 1, alive: true,
    ...((scene === 'PROOF' && now > T) || scene === 'EDGE-STALE-HOLDER' ? { holder: { pid: 4242, startedAt: new Date(T - 10 * MIN).toISOString(), ageSec: (now - T) / 1000 + 600 } } : {}),
    ...(scene === 'EDGE-STARVED' && now >= T + 4 * MIN ? { trigger: 'cap-deferred stale-skipped: covered by newer' } : {}) });
  const rows = [];
  // PROOF skips a CEO cadence: verification still uses the elapsed wall clock. STARVED repeats after P0 to test dedupe.
  const minutes = scene === 'EDGE-SLOW-OK' ? [0, 1, 2, 4] : scene === 'PROOF' ? [0, 4, 6, 8, 10] : [0, 2, 4, 6, 8];
  for (const minute of minutes) {
    const nowMs = T + minute * MIN;
    for (const f of policy.inputs.guardian_diagnosis!.files ?? []) write(join(root, f), nowMs);
    if (scene === 'EDGE-SLOW-OK' && minute === 2) write(file, T + 1.5 * MIN);
    rows.push(await runCeoTick({ root, nowMs, version: '0.4.24', mandate: policy, mapAudit: {}, door, revivalProbe: probe,
      detach: argv => { spawns.push([...argv]); return { rc: 0, pid: 1001, out: 'alive; no tick receipt' }; },
      ports: { loadPerCpu: () => 0, fedKpi: () => ({ landedPerHour: 50, aux: { greens: 50 } }) } }));
  }
  const cards = calls.filter(a => a.some(x => x.includes('P0 TRAIN-MANAGER')));
  return { rows, calls, spawns, p0Count: cards.filter(a => a[a.indexOf('--to') + 1] === 'CROWN').length,
    recipients: cards.map(a => a[a.indexOf('--to') + 1] === 'CROWN' ? 'CEO' : a[a.indexOf('--to') + 1]),
    last: rows.at(-1)?.reviveRows?.[0] };
}
export function reviveFailures(s: Awaited<ReturnType<typeof reviveScene>>, scene: Scene): string[] {
  const errors: string[] = []; const r = s.last;
  if (!r) return ['missing persisted revive row'];
  if (scene === 'EDGE-SLOW-OK') {
    if (r.verify !== 'revived' || s.p0Count !== 0 || s.spawns.length !== 1 || s.rows[1]?.reviveRows?.[0]?.verify !== 'open') errors.push('slow tick did not close inside its deadline');
  } else {
    if (r.verify !== 'failed' || s.p0Count !== 1 || JSON.stringify(s.recipients.sort()) !== '["CEO","OP"]') errors.push(`expected one P0 to OP+CEO, observed ${s.p0Count} ${s.recipients}`);
    if (scene === 'EDGE-STARVED') {
      if (r.reason !== 'trigger-starved' || s.spawns.length !== 2 || !s.spawns[1]?.includes('--only')) errors.push('starved ladder did not climb exactly once');
    } else if (r.reason !== 'stale-holder' || r.handoff?.to !== 'RUN-DOCTOR' || r.handoff.pid !== 4242 || s.spawns.length !== (scene === 'PROOF' ? 1 : 0)) errors.push('stale holder was not handed off by exact PID without another spawn');
    if (s.rows[1]?.reviveRows?.[0]?.verify !== 'failed' || s.rows[2]?.reviveRows?.[0]?.failures !== 2) errors.push('failed verification did not escalate on the second observation');
  }
  return errors;
}
export const simWorldScenarios: readonly SimWorldScenario[] = ids.map(scene => ({
  id: `GOAL-ORGAN-REVIVE-VERIFY-ESCALATE-${scene}`, title: `Revive verification: ${scene}`,
  async run(ctx) {
    const result = await reviveScene(ctx.universeRoot, scene);
    ctx.recorder.event('revive.verify', { scene, row: result.last, p0_count: result.p0Count });
    const errors = reviveFailures(result, scene);
    return errors.length ? { ok: false, diff: errors.join('; ') } : { ok: true };
  },
}));
