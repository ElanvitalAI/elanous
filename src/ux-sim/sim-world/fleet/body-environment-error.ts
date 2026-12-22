// BODY-ENVIRONMENT-ERROR: a body that never had a working brain or universe says nothing about its goal. The conductor's harvest, the gate
// before the next batch and the shell lines that start every body are real; hosts, results and the clock are synthetic.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bodyGate, dispatchRefusal } from '../../../kit/fleet-conductor/body-environment.js';
import { accountPinFor } from '../../../kit/fleet-conductor/account-pin.js';
import { executionYield } from '../../../kit/fleet-conductor/execution-yield.js';
import { resolveBrain } from '../../../kit/brain-supply/live.js';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { askedBrain } from '../../../worker/fleet-capsule-brain.js';
import type { UniverseCapture } from '../../../worker/remote-universe.js';
import type { SimWorldScenario } from '../types.js';

const START = '2026-12-22T03:00:00.000Z';
const at = (min: number) => new Date(Date.parse(START) + min * 60_000);
type Path = 'subagent' | 'capsule';
type Reply = string | { died: string };
const reply = (goals: readonly string[], state: string, summary: string, minutes?: number): string => JSON.stringify({ plan: { slots: { slots: 1 } },
  envelopes: goals.map(id => ({ id, state, summary: summary.replaceAll('{id}', id), ...(minutes === undefined ? {} : { measurement: { minutes } }) })) });

function harvest(dir: string, batches: Record<string, { path: Path; goals: string[]; reply: Reply }>, minute: number) {
  mkdirSync(dir, { recursive: true });
  const goals = Object.entries(batches).flatMap(([batch, b]) => b.goals.map(id => [id, { id, title: id, version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', done: '', route: 'goal', why: '',
    status: 'placed', attempts: 0, at: START, triedHosts: [], goal: id, batch, isolationLevel: 'L2b' }] as const));
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ pregates: {}, goals: Object.fromEntries(goals), batches: Object.fromEntries(Object.entries(batches).map(([id, b]) => [id,
    { id, host: `pad-${id}`, goals: b.goals, at: START, state: 'placed', account: null, executionPath: b.path, hostClass: 'local', explored: [], goalKinds: Object.fromEntries(b.goals.map(g => [g, 'implement'])) }])) }));
  const mails: string[] = [];
  const ports = { mail: (key: string) => { mails.push(key); return true; }, readBatch: (_host: string, id: string) => batches[id]!.reply } satisfies Partial<ConductorPorts>;
  nodeHarvest({ dir, now: at(minute), runId: 'sim', policy: loadFleetConductorPolicy(), ports: ports as unknown as ConductorPorts });
  const why = readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map(x => JSON.parse(x) as { kind: string; batch?: string; said?: string }).filter(e => e.kind === 'environment-error');
  return { ledger: readLedger({ dir }), mails: [...new Set(mails)], why };
}
const verdict = (got: unknown, want: unknown, reason: string) => JSON.stringify(got) === JSON.stringify(want) ? { ok: true as const } : { ok: false as const, reason, diff: JSON.stringify({ got, want }) };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BODY-ENVIRONMENT-ERROR',
  title: 'A body without a working environment costs its goal nothing, and a real failure beside it still counts',
  async run(ctx) {
    const { ledger, mails, why } = harvest(join(ctx.universeRoot, 'state', 'fleet-conductor'), {
      a: { path: 'subagent', goals: ['pair'], reply: reply(['pair'], 'refused', 'environment: the model and the provider name two different brains') },
      b: { path: 'capsule', goals: ['boot'], reply: { died: 'remote batch exit 87 config sync-test' } },
      c: { path: 'capsule', goals: ['real'], reply: reply(['real'], 'failed', 'tests are red', 12) },
    }, 13);
    const cls = (b: string) => ledger.batches[b]!.outcomes?.map(o => o.class);
    const counted = executionYield(Object.values(ledger.batches), START).local.implement;
    const got = { classes: [cls('a'), cls('b')], realIsEnvironment: cls('c')?.includes('environment'), attempts: ['pair', 'boot'].map(g => `${ledger.goals[g]!.status}/${ledger.goals[g]!.attempts}`),
      measured: [counted?.subagent?.goals ?? 0, counted?.capsule?.goals ?? 0], mails: mails.filter(m => m.startsWith('fleet-environment')).length,
      said: why.find(e => e.batch === 'b')?.said };
    return verdict(got, { classes: [['environment'], ['environment']], realIsEnvironment: false, attempts: ['verified/0', 'verified/0'], measured: [0, 1], mails: 2, said: 'remote batch exit 87 config sync-test' }, 'an environment error was counted as work');
  },
}, {
  id: 'BODY-ENVIRONMENT-BREAKER',
  title: 'A batch whose goals all end at once with nothing changed stops that kind of body until one goal proves it',
  async run(ctx) {
    const policy = loadFleetConductorPolicy(), goals = Array.from({ length: 24 }, (_, i) => `g${i}`);
    const { ledger } = harvest(join(ctx.universeRoot, 'state', 'fleet-conductor'), { a: { path: 'subagent', goals, reply: reply(goals, 'failed', `CAPSULE_NO_CHANGE {id} base=${'a'.repeat(40)}`, 0.5) } }, 1);
    const rows = Object.values(ledger.batches), gate = (min: number, path: Path, more: typeof rows = []) => bodyGate([...rows, ...more], path, at(min), policy.environment);
    const next = { ...rows[0]!, id: 'p', goals: ['g0'], at: at(25).toISOString(), finishedAt: undefined, outcomes: undefined, state: 'placed' } as (typeof rows)[number];
    const proved = { ...next, state: 'harvested', finishedAt: at(40).toISOString(), outcomes: [{ ...rows[0]!.outcomes![0]!, class: 'pr' }] } as (typeof rows)[number];
    const got = { spent: Object.values(ledger.goals).filter(g => g.attempts > 0 || g.status !== 'verified').length, soon: gate(2, 'subagent'), other: gate(2, 'capsule'),
      later: gate(22, 'subagent'), probing: gate(26, 'subagent', [next]), proved: gate(41, 'subagent', [proved]) };
    return verdict(got, { spent: 0, soon: 'held', other: 'open', later: 'probe', probing: 'held', proved: 'open' }, 'the next batch met the same broken body');
  },
}, {
  id: 'BODY-BRAIN-PAIR',
  title: 'No body starts with the model of one brain and the provider of another; a relay route goes through',
  async run(ctx) {
    const prod: UniverseCapture = { patch: null, stamp: { kind: 'prod', headSha: 'a'.repeat(40), baseSha: 'a'.repeat(40), patchHash: null, patchBytes: 0, configDirId: 'x', stateRootName: 'x' } };
    const terra = resolveBrain('terra')!.model, glm = resolveBrain('glm')!.model;
    // The relay pin is the one the conductor really writes: it names its fallback's provider beside the route, and that is not a second brain.
    const relayEnv = accountPinFor(false, loadFleetConductorPolicy().placement.account, provider => ({ verdict: 'credits', provider, account: null, model: 'fixture/fallback', why: 'sim' }), undefined,
      { door: 'relay', agent: 'agy', route: 'gemini-acp-medium', payer: 'agy', model: null, account: null, pace: null, why: 'sim', relayUrl: 'http://100.64.0.9:7841' }).env!;
    const envs: Record<string, string>[] = [relayEnv, ...[['agy:gemini', 'grok'], [terra, 'glm'], [glm, 'glm'], [terra, 'openai-codex']]
      .map(([model, provider]) => ({ ELANOUS_LLM_MODEL: model!, ELANOUS_LLM_PROVIDER: provider! }))];
    const starts = envs.map(env => {
      let brain = 'refused'; try { const b = askedBrain(env); brain = b.provider?.name ?? `route ${b.model}`; } catch { /* refused */ }
      return [dispatchRefusal(prod, { ...env, ELANOUS_CAPSULE_PROD_DISPATCH: '1' }) === null, brain];
    });
    return verdict({ named: relayEnv.ELANOUS_LLM_PROVIDER !== undefined, starts }, { named: true, starts: [[true, 'route hq:agy'], [true, 'route agy:gemini'], [false, 'refused'], [true, 'glm'], [true, 'openai-codex']] },
      'a body started with two different brains');
  },
}];
