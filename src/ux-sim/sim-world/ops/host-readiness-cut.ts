// HOST-READINESS-SWEEP-CUT — the graph clock cuts a big sweep: rows already written per host survive the cut.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseReadinessPolicy, readinessPolicyPath } from '../../../kit/host-readiness/index.js';
import { sweepReadiness, type SshPort } from '../../../kit/host-readiness/live.js';
import type { SimWorldScenario } from '../types.js';
import { REPO, spotFact } from './host-readiness-sandbox.js';

/** r5 · the graph clock cuts a big sweep: 57 hosts · each probe takes the policy's probe clock (40 s) · the real `sweepReadiness` with
 *  the policy's concurrency · cut at the sweep recipe's timeout (graphs/triggers/recipes.yaml). Only the ssh transport (a ready
 *  answer after 40 s) and the clock (a virtual one, advanced to the next finishing probe) are replaced. Returns what the ledger holds
 *  at the cut. */
export async function sweepCutScene(): Promise<{ hosts: number; probeS: number; concurrency: number; cutS: number; rowsAtCut: number; finishedAtCut: number; pendingAtCut: number; lastRowAtS: number }> {
  const text = readFileSync(readinessPolicyPath(), 'utf8');
  const policy = parseReadinessPolicy(text).policy!;
  const recipes = readFileSync(join(REPO, 'graphs', 'triggers', 'recipes.yaml'), 'utf8');
  const cutMs = Number(/host-readiness-sweep:\n[^\n]*\n\s*timeout_ms: (\d+)/u.exec(recipes)?.[1]);
  const HOSTS = 57;
  const probeMs = policy.sweep.probeTimeoutS * 1000;
  const base = Date.parse('2026-12-19T07:00:00Z');
  let vt = 0;
  const due: { at: number; fire: () => void }[] = [];
  const ssh: SshPort = (_h, _script) => new Promise(res => {
    const startMs = base + vt;
    due.push({ at: vt + probeMs, fire: () => res({ status: 0, startMs, endMs: base + vt, stderr: '', stdout: ['os=Linux', 'arch=aarch64', 'bun=1.3.4', 'node=v25.8.2',
      'git=git version 2.43.0', 'tailnet=ok', 'repo=/srv/w/source/elanous-agent', 'modules=/srv/w/source/elanous-agent', 'native=ok',
      `disk_free_kb=${200 * 1048576}`, `mem_total_kb=${32 * 1048576}`, `epoch=${Math.round((base + vt) / 1000)}`].join('\n') }) });
  });
  const rows: { host: string; atS: number }[] = [];
  const hosts = Array.from({ length: HOSTS }, (_, i) => spotFact(`spot-aws-12190${String(i).padStart(3, '0')}-cut`));
  let finished = false;
  void sweepReadiness({ policy, done: null, hosts, ssh, now: () => new Date(base + vt),
    writeRows: rs => { for (const r of rs) rows.push({ host: r.host, atS: vt / 1000 }); return rs.length; } }).then(() => { finished = true; });
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };
  await settle();
  // the clock runs to the cut: each step fires every probe due at the next finishing time, then lets the sweep react
  while (due.length) {
    const next = Math.min(...due.map(d => d.at));
    if (next > cutMs) break;
    vt = next;
    for (const d of due.filter(x => x.at === next)) { due.splice(due.indexOf(d), 1); d.fire(); }
    await settle();
  }
  return { hosts: HOSTS, probeS: policy.sweep.probeTimeoutS, concurrency: policy.sweep.concurrency, cutS: cutMs / 1000, rowsAtCut: rows.length,
    finishedAtCut: finished ? 1 : 0, pendingAtCut: due.length, lastRowAtS: rows.at(-1)?.atS ?? 0 };
}

export const sweepCutScenario: SimWorldScenario ={ id: 'HOST-READINESS-SWEEP-CUT', title: '57 hosts · 40 s per probe · the sweep recipe clock cuts the run: every host finished before the cut already has its verdict row', async run(ctx) {
    const r = await sweepCutScene();
    ctx.recorder.event('host.readiness.cut', r);
    // waves of `concurrency` hosts finish every probe clock: the rows at the cut = every wave that ended at or before it
    const expected = Math.min(r.hosts, Math.floor(r.cutS / r.probeS) * r.concurrency);
    const ok = r.finishedAtCut === 0 && r.rowsAtCut === expected && r.rowsAtCut > 0 && r.rowsAtCut < r.hosts && r.pendingAtCut > 0 && r.lastRowAtS <= r.cutS;
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ ...r, expected }) };
  } };
