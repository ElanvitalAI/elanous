// Synthetic spot notices enter the real heartbeat → authenticated relay → pull queue → assignment port.
// The runtime port is the in-flight FLEET-SUBAGENT-CAPSULE-PATH seam, not a claimed live model run.
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { loadGrantPolicy, sha256 } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { spotStatus } from '../../../kit/compute-grant/spot.js';
import { pullPolicy, spotJobs } from '../../../kit/compute-grant/spot-jobs.js';
import { runSpotHeartbeat } from '../../../kit/compute-grant/spot-cell.js';
import type { SpotSubagentPort } from '../../../kit/compute-grant/spot-subagent.js';
import type { SimWorldScenario } from '../types.js';

export async function proveSpotSubagent(edge: 'run' | 'preempt' | 'missing-deps') {
  const store = new GrantStore(':memory:'), policy = loadGrantPolicy(), p = policy.spot!;
  let now = Date.now();
  const expires = now + p.ttl;
  const jobs = spotJobs(store.db, pullPolicy(p), () => now);
  const relay = makeGrantRelay({ store, policy: () => policy, now: () => now,
    adapters: {}, peer: () => null, record() {}, keyFor: async () => null });
  const base = 'https://relay.invalid', head = 'a'.repeat(40);
  const job = { id: 'fixture-goal', kind: 'fleet-goal' as const, capsule: 'subagent' as const,
    host: 'fixture-spot', ref: head, head, steps: [{ id: 'fixture-cell', goal: 'Inspect fixture', attempts: 2 }],
    budget: p.ttl, deadline: expires, bundle_url: base + '/bundle', sha256: sha256('source'),
    policyHash: sha256('policy'), version: 'fixture' };
  jobs.admin('enqueue', job);
  const beats: Array<{ host: string; lease?: string; subagent?: { slots: number; reason: string } }> = [];
  const runs: string[] = [], statuses: number[] = [];
  let leased = 0;
  let aborted = false, oldLease = '', parked = false, staleRejected = false;
  async function host(name: string, preempt: boolean, ready: boolean) {
    const token = 'est_' + sha256(name), document = JSON.stringify({ instanceId: name });
    store.db.run('INSERT INTO expected_cells(instance,launch,created,lease,token_sha256,document,expires) VALUES(?,?,?,?,?,?,?)',
      [name, JSON.stringify({ instanceId: name, roles: ['impl'], pool: 'fixture' }), now, expires,
        sha256(token), sha256(document), expires]);
    const started = Promise.withResolvers<void>(), finished = Promise.withResolvers<void>();
    let notice: unknown, clock = now, slept = false;
    const pending: Promise<unknown>[] = [];
    const port: SpotSubagentPort = {
      ready: () => ready,
      async run(assignment, signal) {
        runs.push(name); oldLease ||= assignment.lease; started.resolve();
        if (preempt) await new Promise<void>(resolve => signal.addEventListener('abort', () => { aborted = true; resolve(); }, { once: true }));
        return { receipt: { id: 'fixture-cell', head }, artifact: { sha256: sha256('output') } };
      },
    };
    const send = async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      if (path.endsWith('/document')) return new Response(document);
      if (path.includes('/latest/')) return new Response('fixture-identity');
      if (path.endsWith('/nonce')) return Response.json({ nonce: 'fixture' });
      if (path.endsWith('/hello')) return Response.json({ token, expires, heartbeatMs: p.heartbeat });
      // Event transport waits for abort; the synthetic notice arrives through the heartbeat entry.
      if (path.endsWith('/events')) return new Promise<Response>(resolve => {
        if (init.signal?.aborted) resolve(Response.json(null));
        else init.signal?.addEventListener('abort', () => resolve(Response.json(null)), { once: true });
      });
      if (path.endsWith('/heartbeat')) beats.push({ host: name, ...JSON.parse(String(init.body)) });
      const response = relay.handle(new Request(url, init));
      pending.push(response);
      const result = await response;
      if (path.endsWith('/lease') && result.ok && await result.clone().json()) leased++;
      if (path.endsWith('/heartbeat')) statuses.push(result.status);
      if (path.endsWith('/checkpoint')) parked = result.ok;
      if (path.endsWith('/result')) finished.resolve();
      return result;
    };
    await runSpotHeartbeat(base, base + '/v1/spot/nonce', send, {
      subagent: port, notice: () => notice, now: () => clock,
      heal: { rows: [], probe: () => 'GREEN', ack() {}, lease() {} },
      sleep: async () => {
        if (!ready) { clock = expires; return; }
        if (preempt && !slept) { await started.promise; notice = { reason: 'synthetic-preempt' }; slept = true; }
        else { if (!preempt) await finished.promise; clock = expires; }
      },
    });
    await Promise.all(pending);
    return spotStatus(store.db, p, name, now);
  }
  try {
    const first = await host('fixture-spot', edge === 'preempt', edge !== 'missing-deps');
    let moved = false;
    if (edge === 'preempt') {
      const before = jobs.admin('result', { id: job.id }) as { result: unknown; checkpoint: unknown };
      parked &&= before.result === null && before.checkpoint !== null;
      await host('fixture-replacement', false, true);
      const after = jobs.admin('result', { id: job.id }) as { result: { seat: string }; job: typeof job };
      // WIN-OUTBOUND-PULL-WORKER: the stored envelope also carries its resolved capability requirements.
      moved = after.result?.seat === 'fixture-replacement' && JSON.stringify({ ...after.job, requirements: undefined }) === JSON.stringify(job);
      staleRejected = !jobs.submit({ seat: 'fixture-spot', host: 'fixture-spot', roles: ['fleet-goal'] }, 'result', {
        id: job.id, lease: oldLease, receipt: { id: 'fixture-cell', head }, artifact: { sha256: sha256('late') } });
    }
    const result = jobs.admin('result', { id: job.id }) as { result: unknown };
    return { runs, statuses, leased, beats: beats.map(b => ({ host: b.host, lease: !!b.lease, ...b.subagent })),
      eligibility: first.subagent, completed: !!result.result, aborted, parked, moved, staleRejected };
  } finally { store.close(); }
}
export function validSpotProof(edge: 'run' | 'preempt' | 'missing-deps', r: Awaited<ReturnType<typeof proveSpotSubagent>>) {
  if (r.statuses.some(s => s !== 200)) return false;
  if (edge === 'missing-deps') return r.leased === 0 && !r.completed && !r.runs.length && r.eligibility.slots === 0 && r.eligibility.reason === 'missing-deps';
  if (r.beats[0]?.slots !== 1 || r.runs[0] !== 'fixture-spot' || !r.completed) return false;
  return edge === 'run' || (r.aborted && r.parked && r.moved && r.staleRejected && r.runs.length === 2
    && r.beats[1]?.reason === 'draining' && r.beats[1]?.slots === 0 && !r.beats[1]?.lease);
}
export const simWorldScenarios: readonly SimWorldScenario[] = (['run', 'preempt', 'missing-deps'] as const).map(edge => ({
  id: edge === 'run' ? 'GOAL-SUBAGENT-FLEET-SPOT-HOST-PROOF' : `SUBAGENT-FLEET-SPOT-HOST-${edge.toUpperCase()}`,
  title: `Spot subagent pull capsule: ${edge}`,
  async run(ctx) {
    const result = await proveSpotSubagent(edge);
    ctx.recorder.event('spot-subagent', result);
    return validSpotProof(edge, result) ? { ok: true } : { ok: false, reason: 'spot-subagent', diff: JSON.stringify(result) };
  },
}));
