// BODY-ENVIRONMENT-ERROR: a body that never had a working brain or universe says nothing about its goal. The conductor's harvest, the gate
// before the next batch and the shell lines that start every body are real; hosts, results and the clock are synthetic.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { accountPinFor, type CapsulePin } from '../../../kit/fleet-conductor/account-pin.js';
import { dispatchRefusal } from '../../../kit/fleet-conductor/body-environment.js';
import { executionYield } from '../../../kit/fleet-conductor/execution-yield.js';
import { resolveBrain } from '../../../kit/brain-supply/live.js';
import { loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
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
    const dir = join(ctx.universeRoot, 'state', 'fleet-conductor');
    const policy = loadFleetConductorPolicy(), goals = Array.from({ length: 24 }, (_, i) => `g${i}`);
    const { ledger } = harvest(dir, { a: { path: 'capsule', goals, reply: reply(goals, 'failed', `CAPSULE_NO_CHANGE {id} base=${'a'.repeat(40)}`, 0.5) } }, 1);
    const launched: string[][] = [];
    const ports = {
      hosts: () => ['pad-1'],
      batchHost: () => null,
      accountPin: (): CapsulePin => ({ account: null, why: 'sim' }),
      launch: (_host: string, _id: string, batchGoals: ReadonlyArray<{ id: string }>) => {
        launched.push(batchGoals.map(g => g.id));
        return { ok: true, detail: 'launched' };
      },
      mergedOnMain: () => false,
    } as unknown as ConductorPorts;
    const placeAt = (min: number) => {
      const before = launched.length;
      const out = nodePlace({ dir, now: at(min), runId: `sim-${min}`, policy, ports });
      return { out, placed: launched.slice(before).flat() };
    };
    const soon = placeAt(2);
    const later = placeAt(22);
    const probing = placeAt(26);
    const afterProbe = readLedger({ dir });
    const probeBatch = Object.values(afterProbe.batches).find(b => b.state === 'placed');
    if (probeBatch) {
      probeBatch.state = 'harvested';
      probeBatch.finishedAt = at(40).toISOString();
      probeBatch.outcomes = [{ goal: probeBatch.goals[0]!, class: 'pr', reason: 'pr #1', wallMin: 5, peakRssMb: null, body: 'child-harness' }];
      afterProbe.goals[probeBatch.goals[0]!]!.status = 'done';
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify(afterProbe));
    }
    const proved = placeAt(41);
    const got = {
      spent: goals.filter(id => ledger.goals[id]!.attempts > 0 || ledger.goals[id]!.status !== 'verified').length,
      soon: soon.placed.length,
      soonHold: (soon.out.holds as Array<{ code: string }> | undefined)?.some(h => h.code === 'body-environment') ?? false,
      later: later.placed.length,
      probing: probing.placed.length,
      proved: proved.placed.length,
    };
    return verdict(got, { spent: 0, soon: 0, soonHold: true, later: 1, probing: 0, proved: 6 }, 'the next batch met the same broken body');
  },
}, {
  id: 'BODY-BRAIN-PAIR',
  title: 'No body starts with the model of one brain and the provider of another; a relay route goes through',
  async run(ctx) {
    const prod: UniverseCapture = { patch: null, stamp: { kind: 'prod', headSha: 'a'.repeat(40), baseSha: 'a'.repeat(40), patchHash: null, patchBytes: 0, configDirId: 'x', stateRootName: 'x' } };
    const policy = loadFleetConductorPolicy();
    const terra = resolveBrain('terra')!.model, glm = resolveBrain('glm')!.model;
    const relayPin = accountPinFor(false, policy.placement.account, provider => ({ verdict: 'credits', provider, account: null, model: 'fixture/fallback', why: 'sim' }), undefined,
      { door: 'relay', agent: 'agy', route: 'gemini-acp-medium', payer: 'agy', model: null, account: null, pace: null, why: 'sim', relayUrl: 'http://100.64.0.9:7841' });
    const cases: Array<{ name: string; pin: CapsulePin }> = [
      { name: 'relay', pin: relayPin },
      { name: 'wrong-pair', pin: { account: null, why: 'sim', env: { ELANOUS_LLM_MODEL: terra, ELANOUS_LLM_PROVIDER: 'glm' } } },
      { name: 'glm', pin: { account: null, why: 'sim', env: { ELANOUS_LLM_MODEL: glm, ELANOUS_LLM_PROVIDER: 'glm' } } },
      { name: 'codex', pin: { account: null, why: 'sim', env: { ELANOUS_LLM_MODEL: terra, ELANOUS_LLM_PROVIDER: 'openai-codex' } } },
    ];
    const starts = cases.map(({ name, pin }, i) => {
      const dir = join(ctx.universeRoot, 'state', `brain-${name}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
        pregates: {}, batches: {},
        goals: { g0: { id: 'g0', title: 'g0', version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', done: '', route: 'goal', why: '', status: 'verified', attempts: 0, at: START, triedHosts: [], goal: 'Synthetic brain pair goal', isolationTags: ['verb:make'] } },
      }));
      let launches = 0, brain = 'refused';
      const ports = {
        hosts: () => ['pad-1'],
        batchHost: () => null,
        accountPin: () => pin,
        launch: (_host: string, _id: string, _goals: unknown, env: Readonly<Record<string, string>>) => {
          const unfit = dispatchRefusal(prod, { ...env, ELANOUS_CAPSULE_PROD_DISPATCH: '1' });
          if (unfit) return { ok: false, notStarted: true, detail: unfit };
          launches++;
          const b = askedBrain(env);
          brain = b.provider?.name ?? `route ${b.model}`;
          return { ok: true, detail: 'launched' };
        },
        mergedOnMain: () => false,
      } as unknown as ConductorPorts;
      const out = nodePlace({ dir, now: at(i + 1), runId: `sim-${name}`, policy, ports });
      return [out.outcome === 'placed', launches, brain];
    });
    return verdict({ named: relayPin.env?.ELANOUS_LLM_PROVIDER !== undefined, starts },
      { named: true, starts: [[true, 1, 'route hq:agy'], [false, 0, 'refused'], [true, 1, 'glm'], [true, 1, 'openai-codex']] },
      'a body started with two different brains');
  },
}];
