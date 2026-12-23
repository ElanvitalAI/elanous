// SPOT-READY-IS-MEASURED: 12-23 10:05Z, two spots were ready and every placer refused them as «stale or missing facts» until the guardian's next
// round had read their load; the first check started at 10:13Z. Real: the preparation node, the guardian's probe, and the world ledger it writes.
// Given: the machines, the ssh that answers the probe, and a ledger that refuses a write.
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { measureHostLoad } from '../../../kit/fleet-conductor/graph-nodes.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { nodeFacts, nodeGuard, nodeLaunch, nodePrepare, type SpotDeps } from '../../../res-graphs/spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { spotWorld } from './guardian-spot-workers.js';

type Ssh = typeof spawnSync;
const answers = (() => ({ status: 0, stdout: `16\n0.4 1 1 1/1 1\n${60 * 2 ** 20}\n${98 * 2 ** 20}\n`, stderr: '' })) as unknown as Ssh;
const silent = (() => ({ status: 255, stdout: '', stderr: 'ssh: connect to host port 22: Operation timed out' })) as unknown as Ssh;

/** One launched machine is prepared; `refused` = the writes the ledger turns away first. */
async function prepare(root: string, ssh: Ssh, refused = 0, breaks = false) {
  mkdirSync(root, { recursive: true });
  const w = spotWorld(root), ledgerPath = join(root, 'world.jsonl');
  try {
    w.setPressure(true);
    const base = w.deps(), before: (string | null)[] = [];
    let asked = 0;
    const loadAt = (host: string) => resourceFacts({ ledgerPath, policyFile: join(root, 'none.json'), fresh: true }).hosts.find(f => f.host === host)?.loadAt ?? null;
    const d: SpotDeps = { ...base, measureLoad: host => {
      if (++asked === 1) before.push(loadAt(host));
      if (breaks) throw new Error('made-up crash');
      if (asked <= refused) return false;
      return measureHostLoad(host, { ssh, ledgerPath, tailnetPresence: () => 'online', timeoutMs: 5_000 }) && !!loadAt(host);
    } };
    await nodeFacts(d); nodeGuard(d); await nodeLaunch(d);
    const host = w.fleet().workers[0]!.host;
    writeHost({ host, op: 'add', kind: 'vm', by: 'GUARDIAN', reason: 'sim', health: 'ready', addTags: ['role:gate'] }, { ledgerPath, now: new Date() });
    await nodePrepare(d, 10);
    return { state: w.fleet().workers[0]!.state, before, measured: !!loadAt(host), asked, said: w.events().filter(e => e.kind === 'spot-load-read').map(e => e.ok) };
  } finally { w.restoreEnv(); }
}
const CASES: Record<string, { title: string; run(root: string): Promise<unknown>; want: unknown }> = {
  'AT-ONCE': { title: 'A machine that is ready has its load in the world ledger at that moment, so the next placing pass may give it work', run: root => prepare(root, answers),
    want: { state: 'ready', before: [null], measured: true, asked: 1, said: [true] } },
  'LEDGER-BUSY': { title: 'The ledger turns the first write away: it is written a second later', run: root => prepare(root, answers, 1),
    want: { state: 'ready', before: [null], measured: true, asked: 2, said: [true] } },
  'NO-ANSWER': { title: 'The probe gets no answer: the machine stays ready, the event says so, and the guardian\'s round reads it as before', run: root => prepare(root, silent),
    want: { state: 'ready', before: [null], measured: false, asked: 3, said: [false] } },
  'PROBE-BREAKS': { title: 'A probe that breaks ends no machine', run: root => prepare(root, answers, 0, true),
    want: { state: 'ready', before: [null], measured: false, asked: 3, said: [false] } },
};
export const simWorldScenarios: readonly SimWorldScenario[] = Object.entries(CASES).map(([name, c]) => ({ id: `SPOT-READY-MEASURED-${name}`, title: c.title, async run(ctx) {
  const got = await c.run(join(ctx.universeRoot, name)), ok = JSON.stringify(got) === JSON.stringify(c.want);
  ctx.recorder.event('spot-ready-measured', { ok, got });
  return ok ? { ok: true } : simWorldFailure('a ready machine waited for the guardian\'s round to be measured', JSON.stringify({ want: c.want, got }));
} }));
