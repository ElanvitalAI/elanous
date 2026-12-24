// SIM-WORLD supervisors · GUARDIAN-HOST-FACTS-FRESHNESS (0.4.23 · cell SCENE-AUTHOR-7EAC3DC12322AC996EE1A16D · fix #48566 @52a5d30c9f).
// The guardian's host facts silently stopped renewing (HQ six days old, a Windows VM never written) and stale checkouts kept
// passing the gate. Real path: the guardian pulse entry (runHostAvailabilityPulse) under the live host-availability policy,
// fake ssh devices in ctx.universeRoot, the real resource ledger fold, the guardian's real OP voice door, and the real
// readiness sweep (sweepReadiness) under the live host-readiness policy. LLM 0 · network 0.
//   S1 active HQ six days stale ⊕ Windows VM never written ⊕ retired host → two facts-stale rows, exactly those two probed,
//      two facts-only world rows (factsAt = now, health untouched), no card; the renewed hosts are clean one minute later
//   S2 whole fleet stale under an HQ network hold → one OP card per incident across three pulses, no health rows
//   S3 checkout 40 days behind HQ tip → repo_fresh fails and blocks every gate purpose; the policy boundary passes,
//      one second past it fails; an unreadable HQ tip is explicitly unmeasured
import type { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse } from 'yaml';
import { runHostAvailabilityPulse } from '../../../kit/resource-facts/availability-pulse.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { withVoiceDoor } from '../../../kit/mail-door/voice-door.js';
import { loadReadinessPolicy, readinessBlocks, type ReadinessRow } from '../../../kit/host-readiness/index.js';
import { sweepReadiness } from '../../../kit/host-readiness/live.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const id = 'GOAL-SCENE-AUTHOR-7EAC3DC12322AC996EE1A16D-PROOF';
const NOW = '2026-12-20T02:00:00.000Z';
const OLD = '2026-12-14T02:00:00.000Z'; // six days before NOW
const now = new Date(NOW);
const host = (name: string, factsAt?: string): HostFact => ({
  host: name, state: 'active', roles: ['gate'], hq: false, paid: false, paidApproved: false,
  priority: 1, ncpu: null, note: null, source: 'ledger', health: 'healthy', factsAt,
});
const fleet: HostFact[] = [host('sim-current', NOW), { ...host('sim-local', OLD), hq: true },
  { ...host('sim-cloud'), paid: true, tags: ['os:windows'] }];

function world(ctx: SimWorldScenarioContext, name: string) {
  const root = join(ctx.universeRoot, name);
  mkdirSync(root, { recursive: true });
  const ledger = join(root, 'events.jsonl');
  const cards: string[] = [];
  const door = parse(readFileSync(join(import.meta.dir, '../../../../graphs/loop-agents/guardian/agent.yaml'), 'utf8')).voice.door;
  const post = withVoiceDoor({ to: door.to, firstClass: door.first_class }, ['OP'],
    (key, to, body) => cards.push(`${to} ${key} ${body}`));
  return (hosts: HostFact[], minute = 0, hold: string | null = null) => {
    const at = new Date(+now + minute * 60_000);
    const rows: Record<string, unknown>[] = [];
    const probes: string[] = [];
    const ssh = ((_cmd: string, args: string[]) => {
      probes.push(args[4]!);
      return { status: 0, stdout: Buffer.from('8\n1.2\n8388608\n104857600\n') };
    }) as unknown as typeof spawnSync;
    runHostAvailabilityPulse([], at, root, {
      hosts, probeDeps: { ssh, tailnetPresence: () => 'online' }, checkHq: () => hold, poolSize: () => hosts.length,
      publish: (kind, data) => { if (kind === 'facts-stale') rows.push(data); },
      card: (key, body) => post(key, 'OP', body),
    }, ledger);
    const actors = foldWorld(readResourceLedger(ledger), at).actors;
    ctx.recorder.event('guardian.pulse', { scene: name, at: at.toISOString(), rows, probes, cards: cards.length, actors: actors.length });
    return { rows, probes, cards: [...cards], actors, facts: resolveFacts({ actors, now: at, policy: null }).hosts };
  };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const failures: string[] = [];
  // S1
  const s1 = world(ctx, 's1');
  const r = s1([...fleet, { ...host('sim-retired'), state: 'retired' }]);
  if (!isDeepStrictEqual(r.rows, [
    { kind: 'facts-stale', host: 'sim-local', ageMin: 8640, lastFactsAt: OLD },
    { kind: 'facts-stale', host: 'sim-cloud', ageMin: 'Infinity', lastFactsAt: null },
  ])) failures.push(`S1 rows ${JSON.stringify(r.rows)}`);
  if (!isDeepStrictEqual(r.probes, ['sim-local', 'sim-cloud'])) failures.push(`S1 probes ${JSON.stringify(r.probes)}`);
  const written = r.actors.map(a => `${a.id} ${a.meta.factsAt} ${a.meta.health ?? '-'} ${a.meta.registryHealth ?? '-'}`).sort();
  if (!isDeepStrictEqual(written, [`host:sim-local ${NOW} - -`, `vm:sim-cloud ${NOW} - -`])) failures.push(`S1 written ${JSON.stringify(written)}`);
  if (r.cards.length !== 0) failures.push(`S1 cards ${r.cards.length}`);
  const renewed = r.facts.filter(h => h.host === 'sim-local' || h.host === 'sim-cloud');
  const again = s1(renewed, 1);
  if (renewed.length !== 2 || again.rows.length !== 0 || again.probes.length !== 0) failures.push(`S1 renewed ${renewed.length} rows ${again.rows.length} probes ${again.probes.length}`);
  // S2
  const s2 = world(ctx, 's2');
  const stale = fleet.map(h => ({ ...h, factsAt: OLD }));
  for (const minute of [0, 1, 2]) {
    const t = s2(stale, minute, 'tailnet ENOBUFS');
    const card = t.cards[0] ?? '';
    if (t.cards.length !== 1 || !card.startsWith('OP guardian-facts-stall:') || !card.includes(OLD) || !card.includes('ENOBUFS') || t.actors.length !== 0)
      failures.push(`S2 minute ${minute} cards ${JSON.stringify(t.cards)} actors ${t.actors.length}`);
  }
  // S3
  const policy = loadReadinessPolicy();
  const epoch = +now / 1000;
  const rows: ReadinessRow[] = [];
  const sweep = async (tipEpoch: number | null) => (await sweepReadiness({ policy, tipEpoch, done: null, hosts: [fleet[0]!], now: () => now,
    ssh: async () => ({ stdout: ['tailnet=ok', 'bun=1', 'git=git', 'node=v26.0', 'repo=/test', 'native=ok', 'pty_spawn=ok', 'disk_free_kb=99999999',
      'mem_total_kb=99999999', `epoch=${epoch}`, `head_epoch=${epoch - 40 * 86400}`].join('\n'), status: 0, stderr: '', startMs: +now, endMs: +now }),
    writeRows: rs => { rows.push(rs[0]!.row); return rs.length; } })).results[0]!;
  const lagging = await sweep(epoch);
  if (!isDeepStrictEqual(lagging.failed, ['repo_fresh']) || !String(lagging.checks.find(c => c.id === 'repo_fresh')?.value).includes('960.0 h'))
    failures.push(`S3 40 days ${JSON.stringify(lagging.failed)}`);
  for (const purpose of policy.gate.purposes)
    if (!(readinessBlocks({ ...fleet[0]!, readiness: rows[0] }, purpose, policy, null) ?? '').includes('repo_fresh')) failures.push(`S3 ${purpose} not blocked`);
  const boundary = epoch - 40 * 86400 + 72 * 3600; // host-readiness.yaml repo_fresh.max_lag_h = 72
  const atEdge = (await sweep(boundary)).outcome;
  const past = (await sweep(boundary + 1)).outcome;
  if (atEdge !== 'ready' || past !== 'not-ready') failures.push(`S3 boundary ${atEdge}/${past}`);
  const unknown = await sweep(null);
  if (unknown.outcome !== 'ready' || !String(unknown.checks.find(c => c.id === 'repo_fresh')?.value).includes('unmeasured — HQ origin/main'))
    failures.push(`S3 unknown tip ${unknown.outcome}`);
  ctx.recorder.event('guardian.readiness', { failed: lagging.failed, atEdge, past, unknown: unknown.outcome });
  return failures.length ? { ok: false, reason: 'guardian host facts freshness not enforced', diff: failures.join(' · ') } : { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id, title: 'Guardian pulse renews stale host facts, cards one OP stall, and gates stale checkouts', run }];
