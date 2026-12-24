import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, readLedger, runConductorNode, type BatchGoalRow, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { hasGoalEvidence } from '../../../worker/body-wrap.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = ctx.universeRoot, dir = join(root, 'fleet', 'conductor');
  mkdirSync(dir, { recursive: true });
  const errors: string[] = [];
  const fake = hasGoalEvidence({ id: 'fake', files: ['src/no-such-corefix-51527.ts'], goal: '## What is wrong\nSee src/no-such-corefix-51527.ts and #51527' });
  const real = hasGoalEvidence({ id: 'real', files: ['src/worker/body-wrap.ts'] });
  if (fake || !real) errors.push(`E1 expected nonexistent file and header rejected and existing file accepted, observed fake=${fake}, real=${real}`);
  for (const [key, value] of [['body-wrap.yaml#live', '1'], ['body-wrap.yaml#only_goal', 'all']] as const) {
    const set = await setOpsValue({ key, value, by: 'OP', why: 'sim', untilMs: Date.now() + 60_000 }, { stateRoot: root });
    if (!set.ok) errors.push(`setup expected ${key} set, observed ${set.error}`);
  }
  const now = new Date('2026-12-23T07:00:00.000Z');
  const base: GoalRow = { id: 'FOUND', version: '0.4.24', kind: 'implement', world: 'fleet', priority: 'P0', title: 'Found work (#50751)', done: 'implemented', route: 'goal', why: '', status: 'verified', attempts: 0, at: now.toISOString(), triedHosts: [], goal: '## CONTRACT\nImplement the requested ordinary change.' };
  const missing: GoalRow = { ...base, id: 'NONE', title: 'Ordinary work', goal: 'Implement the requested ordinary change and ensure the application continues to work correctly.' };
  const existing: GoalRow = { ...base, id: 'EXISTING', title: 'Already evidenced', files: ['graphs/policies/body-wrap.yaml'], goal: 'Fix the referenced file.' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { FOUND: base, NONE: missing, EXISTING: existing }, batches: {}, pregates: {} }));
  const launched: BatchGoalRow[][] = [];
  const ports = {
    boards: () => ['0.4.24'], throughput: () => ({ lands: 1, target: 1 }), boardList: () => ({ items: [] }), boardSet: () => true,
    brain: async () => null, hosts: () => ['hand-1'],
    batchHost: () => ({ host: 'hand-1', hostname: 'hand-1', cpus: 16, ncpu: 16, load1: 0, totalRamMb: 65536, freeRamMb: 60000, memAvailGb: 60 }),
    accountPin: () => ({ account: 'acc-1', why: 'sim' }),
    launch: (_host: string, _batch: string, goals: readonly BatchGoalRow[]) => { launched.push([...goals]); return { ok: true, detail: 'ok' }; },
    readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'ok' }), pregatePoll: () => null, prReady: () => true, mail: () => true, openPrs: () => [],
    mergedFiles: (pr: number) => pr === 50751 ? ['src/worker/body-wrap.ts'] : [],
    failureFacts: () => new Map([['FOUND', { status: 'open', line: 'A real failure was observed', ref: '#50751', evidence: 'failure before place' }]]),
  } as unknown as ConductorPorts;
  const deps: ConductorDeps = { dir, now, runId: 'sim-corefix-51527', policy: loadFleetConductorPolicy(), ports };
  const result = await runConductorNode('place', deps);
  const ledger = readLedger(deps), sent = launched.flat(), found = sent.find(g => g.id === 'FOUND');
  const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as { kind?: string; cell?: string; outcome?: string });
  const count = (id: string, outcome: string) => events.filter(e => e.kind === 'body-wrap-evidence' && e.cell === id && e.outcome === outcome).length;
  const foundOk = count('FOUND', 'found') === 1 && !!found?.files?.includes('src/worker/body-wrap.ts') && !!found.goal.includes('A real failure was observed');
  const noneOk = count('NONE', 'none') === 1 && !sent.some(g => g.id === 'NONE') && ledger.goals.NONE?.status === 'card' && /evidence/i.test(ledger.goals.NONE.why);
  const skipOk = sent.some(g => g.id === 'EXISTING') && !events.some(e => e.kind === 'body-wrap-evidence' && e.cell === 'EXISTING');
  if (!foundOk) errors.push(`C1 expected CONTRACT goal collected once and launched with file and record, observed collections=${count('FOUND', 'found')}, files=${JSON.stringify(found?.files)}, goal=${JSON.stringify(found?.goal)}`);
  if (!noneOk) errors.push(`E1 expected long ordinary goal collected once and returned without seat with evidence reason, observed collections=${count('NONE', 'none')}, launched=${sent.some(g => g.id === 'NONE')}, status=${ledger.goals.NONE?.status}, reason=${ledger.goals.NONE?.why}`);
  if (!skipOk) errors.push(`E2 expected evidenced goal launched without collection, observed launched=${sent.some(g => g.id === 'EXISTING')}, collections=${events.filter(e => e.kind === 'body-wrap-evidence' && e.cell === 'EXISTING').length}`);
  if (!foundOk || !noneOk || result.outcome !== 'placed') errors.push(`U1 expected shipped place tick to collect both ordinary goals, launch only the evidenced one and return the other, observed outcome=${result.outcome}, launched=${JSON.stringify(sent.map(g => g.id))}, found=${count('FOUND', 'found')}, none=${count('NONE', 'none')}`);
  if (errors.length) return { ok: false, reason: errors.join('\u2028'), diff: errors.join('\u2028') };
  ctx.recorder.event('corefix-51527', { launched: sent.map(g => g.id), found: 1, none: 1 });
  return { ok: true };
}
export const simWorldScenarios: SimWorldScenario[] = [{ id: 'COREFIX-51527', title: 'Ordinary goals need actual evidence before placement', run }];
