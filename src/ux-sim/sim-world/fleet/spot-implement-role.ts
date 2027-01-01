// Done-when: A land deficit with no free hand host → the fleet conductor's capacity ask → the guardian launches a spot worker for it (impl stage on).
// Done-when: A spot worker never gets the hand role on its smoke alone — only after one real fleet capsule PASSed on its image (proof) and the brain key was leased to it.
// Done-when: The conductor places a capsule on that spot host with the OpenRouter brain env from the llm-accounts route — no codex account pin; a permanent hand host keeps the codex pin.
// Done-when: The spot capsule's result is harvested (done → pregate queued) like any other host's.
//
// SPOT-IMPLEMENT-ROLE (0.4.5 P0 · 대표 12-04 22:17 «spot 을 구현 역할로도 써주세요»). The scene walks the REAL guardian-spot-workers graph
// (fake cloud · fake machine · the REAL onboarding door) and the REAL fleet-conductor node bodies over the shipped policies, with fake
// ports (board · batch output · lease door · llm pick). No ssh · no cloud CLI · no LLM. Every expectation is a literal. Live by default —
// no shadow stage: the guards are the hand proof, the key lease and the spot budget the guardian already keeps.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { accountPinFor, loadFleetConductorPolicy, nodeHarvest, nodePlace, nodeRead, readLedger, type BatchGoalRow, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { BoardItem } from '../../../kit/fleet-conductor/index.js';
import { spotAskPath } from '../../../res-graphs/kpi-capacity.js';
import { nodeHand, readHandProof } from '../../../res-graphs/spot-workers.js';
import type { SimWorldScenario } from '../types.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { simCellContract } from './cell-contract.js';
import { spotWorld } from './guardian-spot-workers.js';

const NOW = new Date('2026-12-15T01:00:00Z');   // the spot world's clock (guardian-spot-workers.ts T0)
const ago = (min: number): string => new Date(NOW.getTime() - min * 60_000).toISOString();
const goal = (id: string): GoalRow => ({ id, version: '0.4.5', kind: 'implement', world: 'fleet', priority: 'P0', title: `${id} title`, done: `${id} works`,
  route: 'goal', why: 'small cell', status: 'verified', attempts: 0, at: ago(60), triedHosts: [], goal: `${id} goal\n\n${contractDocumentBlock(simCellContract(id))}\n`, contract: simCellContract(id), brain: 'template' });
const cell = (id: string): BoardItem => ({ id, title: `${id} title`, status: 'yellow', priority: 'P0', doneCriterion: `${id} works`, owner: 'TC', dispatchKind: 'code' });
export const batchOut = (envelopes: Array<{ id: string; state: string; summary: string }>) => `batch summary line\n${JSON.stringify({ plan: { slots: { slots: 2 } }, envelopes })}`;
/** the llm-accounts route as the sim sees it: a codex account for a permanent host · an OpenRouter model (credits) when asked for openrouter */
const pick = (provider: string) => provider === 'openrouter'
  ? { verdict: 'credits', provider: 'openrouter', account: 'sim-or-acct', model: 'vendor/sim-or-model', why: 'sim openrouter' }
  : { verdict: 'subscription', provider: 'openai-codex', account: 'sim-codex-acct', model: 'sim-codex-model', why: 'sim codex' };

export interface SpotImplementResult {
  readonly ask: { written: number[]; file: number | null };
  readonly first: { path: string[]; roles: unknown; preemptible: unknown; handHeld: unknown; leases: string[] };
  readonly beforeProof: { outcome: string; why: unknown };
  readonly split: unknown[];
  readonly proof: { outcome: string; roles: unknown; family: string | null; prs: unknown; leases: string[] };
  readonly place: { launches: Array<{ host: string; ids: string[]; env: Record<string, string> }>; permanentPin: Record<string, string> };
  readonly harvest: { goal: string; pregate: string | null };
  readonly second: { host: string | null; roles: unknown; leases: string[] };
}

export async function runSpotImplementScene(universe: string): Promise<SpotImplementResult> {
  const policy = loadFleetConductorPolicy();
  const leases: string[] = [];
  let batchReply: string | null = null;
  const w = spotWorld(universe, {
    stageSlots: () => ({ stages: { impl: { queueDepth: 0 } } }),
    relayRoom: async () => ({ slots: 9 }), // Three requested workers at three slots each.
    quotaAvailable: () => 8, // one cloud slot per tick so the second host starts after the first earns proof
    // the relay token lease is refused here on purpose: it is best effort, so the hand role must still be given (HQ-ACP-RELAY)
    lease: async (host, ids) => { leases.push(`${host}:${ids.join(',')}`); return ids.includes('brain-relay') ? { ok: false, detail: 'sim: relay lease refused' } : { ok: true, detail: 'sim lease' }; },
    readBatch: (_host, batch) => (batch === 'fc-drill-1' ? batchOut([{ id: 'DRILL-CELL', state: 'done', summary: 'CHILD_RESULT DRILL-CELL pr=777 head=aaaaaaaaaaaa expect=green evidence=eln sim run fleet/DRILL-CELL --cell DRILL-CELL ok' }]) : batchReply),
  });
  try {
    // ① the 12-04 22:1x shape: three permanent hand hosts each holding a batch · 13 goals waiting · 5 lands in the last hour → the ask
    const asks: number[] = [];
    const goals: Record<string, GoalRow> = {};
    for (let i = 0; i < 13; i++) goals[`SPOT-GOAL-${i}`] = goal(`SPOT-GOAL-${i}`);
    const busy = Object.fromEntries(['hand-a', 'hand-b', 'hand-c'].map((h, i) => [`b${i}`, { id: `fc-${i}`, host: h, goals: [], at: ago(30 + i * 100), state: 'placed' as const, account: null }]));
    const cdir = join(universe, 'conductor');
    mkdirSync(cdir, { recursive: true });
    writeFileSync(join(cdir, 'ledger.json'), JSON.stringify({ goals, batches: busy, pregates: {} }));
    const registryHand = (): string[] => Object.entries(w.registry).filter(([, r]) => (r.roles as string[]).includes('hand')).map(([h]) => h);
    const launches: SpotImplementResult['place']['launches'] = [];
    const ports = (hands: () => string[]): ConductorPorts => ({
      boards: () => ['0.4.5'], throughput: () => ({ lands: 5, target: 20 }),
      boardList: () => [cell('SPOT-NEW-CELL')], boardSet: () => true, brain: async () => null,
      hosts: (purpose) => (purpose === 'ta-launch' ? hands() : purpose === 'pregate' ? ['gate-a'] : []),
      // the live port: the resource fact (the guardian's row · preemptible) decides, never the host name
      accountPin: (host) => accountPinFor(w.registry[host]?.preemptible === true, policy.placement.account, pick),
      launch: (host: string, _b: string, gs: readonly BatchGoalRow[], env: Record<string, string>) => { launches.push({ host, ids: gs.map(g => g.id), env }); return { ok: true, detail: 'launched' }; },
      readBatch: (host) => (host === 'spot-aws-sim-1' ? batchReply : null),
      pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prView: () => null, prReady: () => true, mail: () => false,
      capacityAskRead: () => null,
      capacityAskWrite: (a) => { asks.push(a.extra); const p = spotAskPath(w.root); mkdirSync(join(w.root, 'kpi-capacity'), { recursive: true }); writeFileSync(p, JSON.stringify({ at: NOW.toISOString(), ...a, stage: 'impl', by: 'DSP' })); return true; },
    });
    const d: ConductorDeps = { now: NOW, dir: cdir, runId: 'sim', policy, ports: ports(() => ['hand-a', 'hand-b', 'hand-c']) };
    await nodeRead(d);
    const askFile = JSON.parse(readFileSync(spotAskPath(w.root), 'utf8')) as { extra: number };

    // ② the guardian reads the ask (no autoscale pressure) → one spot worker · smoke PASS → gate ⊕ test only (no proof yet)
    const path = await w.walk('guardian-spot-workers');
    const sim1 = 'spot-aws-sim-1';
    const ev1 = w.events().filter(e => e.kind === 'onboard').at(-1);
    const first = { path, roles: w.registry[sim1]?.roles, preemptible: w.registry[sim1]?.preemptible, handHeld: ev1?.handHeld ?? null, leases: [...leases] };

    // ③ verify-first: the conductor's ta-launch hosts come from the hand role — none yet, so nothing is placed on the spot worker
    const free = { ...d, ports: ports(registryHand) };
    const empty = readLedger(d); for (const b of Object.values(empty.batches)) b.state = 'harvested';
    writeFileSync(join(cdir, 'ledger.json'), JSON.stringify(empty));
    const before = nodePlace(free);
    const beforeProof = { outcome: before.outcome, why: before.why ?? null };

    // ④ one real fleet capsule PASSed on it (the drill batch: done ⊕ PR) → the image's proof ⊕ the key lease → hand
    // The proof goal is answered with «split it»: no body ran, so the image has neither passed nor failed. A real failure is one.
    const answer = async (summary: string) => (await nodeHand({ ...w.deps(), readBatch: () => batchOut([{ id: 'G', state: 'failed', summary }]) }, 'hand-proof', sim1, 'fc-split', 'G')).outcome;
    const split = [await answer('decompose G: split into 3 pieces → HQ writes and places them, this goal waits for them'), readHandProof(w.deps(), 'golden-aws'), await answer('incomplete blocked · could not start')];
    const pr = await nodeHand(w.deps(), 'hand-proof', sim1, 'fc-drill-1');
    const proof = { outcome: pr.outcome, roles: w.registry[sim1]?.roles, family: readHandProof(w.deps(), 'golden-aws')?.imageFamily ?? null,
      prs: (pr.proof as { envelopes?: Array<{ pr: number | null }> } | undefined)?.envelopes?.map(e => e.pr) ?? null, leases: [...leases] };

    // ⑤ the conductor places on the spot host with the OpenRouter brain env — and a permanent host would keep the codex pin
    nodePlace({ ...free, now: new Date(NOW.getTime() + 60_000) });
    const permanentPin = accountPinFor(false, policy.placement.account, pick);

    // ⑥ the capsule's envelope comes back done → harvested like any host (pregate queued for its PR)
    const placedGoal = launches.at(-1)?.ids[0] ?? '';
    batchReply = batchOut([{ id: placedGoal, state: 'done', summary: `CHILD_RESULT ${placedGoal} pr=4242 head=bbbbbbbbbbbb expect=green evidence=eln sim run fleet/${placedGoal} --cell ${placedGoal} ok` }]);
    nodeHarvest({ ...free, now: new Date(NOW.getTime() + 30 * 60_000) });
    const after = readLedger(d);
    const harvest = { goal: after.goals[placedGoal]?.status ?? 'absent', pregate: after.pregates['4242']?.state ?? null };

    // ⑦ the next spot worker of the same image gets hand at onboarding (proof on file) — its own key lease first
    w.tick(25);
    w.load[sim1] = 8;   // its capsules keep it busy (an idle spot worker blocks a launch above the floor — that guard stays)
    const leasesBefore = leases.length;
    await w.walk('guardian-spot-workers');
    const sim2 = Object.keys(w.registry).find(h => h !== sim1) ?? null;
    const second = { host: sim2, roles: sim2 ? w.registry[sim2]?.roles : null, leases: leases.slice(leasesBefore) };

    return { ask: { written: asks, file: askFile.extra }, first, beforeProof, split, proof, place: { launches: launches.map(l => ({ ...l, env: { ...l.env } })), permanentPin: { account: permanentPin.account ?? '' } }, harvest, second };
  } finally { w.restoreEnv(); }
}

const eq = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-IMPLEMENT-ROLE',
  title: 'Deficit → conductor capacity ask → a spot worker; hand only after one real capsule PASS on its image ⊕ the key lease; then capsules with the OpenRouter brain, harvested',
  async run(ctx) {
    ctx.recorder.step('spot-implement');
    const r = await runSpotImplementScene(ctx.universeRoot);
    const checks = [
      { ok: eq(r.ask, { written: [3], file: 3 }), reason: 'the conductor did not ask the spot path for capacity' },
      { ok: eq(r.first.path, ['facts', 'guard', 'decide', 'launch', 'report', 'done', 'prepare', 'done']), reason: 'the guardian did not launch a spot worker for the ask' },
      { ok: eq([r.first.roles, r.first.preemptible, r.first.leases], [['gate', 'test'], true, []]), reason: 'a spot worker got hand (or a key) before its capsule proof, or lacks the preemptible fact' },
      { ok: r.first.handHeld === 'no fleet capsule PASS yet on image golden-aws (spot-workers hand-proof)', reason: 'the held hand role did not say why' },
      { ok: eq(r.beforeProof, { outcome: 'none', why: 'no free host for ta-launch' }), reason: 'the conductor placed on a spot worker without the hand role' },
      { ok: eq(r.split, ['again', null, 'fail']), reason: 'a proof goal that was split counted as a pass or a failure of the image' },
      { ok: eq(r.proof, { outcome: 'ok', roles: ['gate', 'test', 'hand'], family: 'golden-aws', prs: [777], leases: ['spot-aws-sim-1:brain-relay'] }), reason: 'the capsule PASS did not write the proof, lease the key (⊕ the HQ relay token) and add hand' },
      { ok: r.place.launches.length === 1 && r.place.launches[0]!.host === 'spot-aws-sim-1' && eq(r.place.launches[0]!.env, { ELANOUS_LLM_PROVIDER: 'openrouter', ELANOUS_LLM_MODEL: 'vendor/sim-or-model', ELANOUS_CAPSULE_PROD_DISPATCH: '1', ELANOUS_CAPSULE_RELAY: '1' }), reason: 'the spot capsule was not launched with the OpenRouter brain env (or carried a codex pin)' },
      { ok: eq(r.place.permanentPin, { account: 'sim-codex-acct' }), reason: 'a permanent hand host lost its codex pin' },
      { ok: eq(r.harvest, { goal: 'done', pregate: 'queued' }), reason: 'the spot capsule result was not harvested into a pregate' },
      { ok: r.second.host === 'spot-aws-sim-2' && eq(r.second.roles, ['gate', 'test', 'hand']) && eq(r.second.leases, ['spot-aws-sim-2:brain-relay']), reason: 'the next worker of a proven image did not get hand (with its own key lease) at onboarding' },
    ];
    for (const check of checks) ctx.recorder.event('spot-implement.check', check);
    const failed = checks.find(c => !c.ok);
    return failed ? { ok: false, diff: `${failed.reason} — ${JSON.stringify(r).slice(0, 1500)}`, reason: failed.reason } : { ok: true };
  },
}];
