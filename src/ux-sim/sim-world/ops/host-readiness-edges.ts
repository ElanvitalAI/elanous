// HOST-READINESS-GATE scene edges (r1d) — E4 a registry health change WHILE the probe runs voids that measurement (stamped at the
// probe START) · E5 a hung probe does not hold back the rows of hosts that already finished (rows are written per host).
import type { ReadinessRow } from '../../../kit/host-readiness/index.js';
import { sweepReadiness, type SshPort } from '../../../kit/host-readiness/live.js';
import type { World } from './host-readiness-core.js';
import { candidates, scenePolicy, spotFact, type Machine } from './host-readiness-sandbox.js';

export async function midProbeEdge(w: World, m: Machine, ssh: SshPort, SPOT: string, tick: (ms: number) => Date) {
  let midChangedAt = '';
  const midSsh: SshPort = async (h, script, t) => { const r = await ssh(h, script, t); midChangedAt = tick(30_000).toISOString(); return r; };
  const midRows = new Map<string, ReadinessRow>();
  const report = await sweepReadiness({ policy: scenePolicy(w.text, m), done: null, hosts: [spotFact(SPOT)], ssh: midSsh,
    now: () => tick(1_000), writeRows: rs => { for (const r of rs) midRows.set(r.host, r.row); return rs.length; } });
  const after = candidates([spotFact(SPOT, { readiness: midRows.get(SPOT), registryHealthAt: midChangedAt })]);
  return { report, changedAt: midChangedAt, rowAt: midRows.get(SPOT)?.at ?? null, after };
}

export async function partialWriteEdge(w: World, m: Machine, ssh: SshPort, SPOT: string, OFF: string, tick: (ms: number) => Date) {
  let release: () => void = () => {};
  const hang = new Promise<void>(res => { release = res; });
  const partRows: string[] = [];
  const partSsh: SshPort = async (h, script, t) => { if (h === OFF) await hang; return ssh(h, script, t); };
  const running = sweepReadiness({ policy: scenePolicy(w.text, m), done: null, hosts: [spotFact(SPOT), spotFact(OFF)], ssh: partSsh,
    now: () => tick(1_000), writeRows: rs => { for (const r of rs) partRows.push(`${r.host}:${r.row.verdict}`); return rs.length; } });
  let pending = true; void running.then(() => { pending = false; });
  for (let i = 0; i < 200 && !partRows.length; i++) await new Promise(r => setTimeout(r, 50));
  const rowsWhileRunning = [...partRows]; const stillPending = pending;
  release(); await running;
  return { rowsWhileRunning, pending: stillPending, finalRows: [...partRows] };
}
