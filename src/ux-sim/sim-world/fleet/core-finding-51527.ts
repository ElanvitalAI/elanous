// CORE-FINDING-51527 — hasGoalEvidence rejects nonempty body without real evidence
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, readLedger, runConductorNode, type BatchGoalRow, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { hasGoalEvidence, runBodyWrap, type WrapStep } from '../../../worker/body-wrap.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = ctx.universeRoot;
  const dir = join(root, 'fleet', 'conductor');
  mkdirSync(dir, { recursive: true });
  const errors: string[] = [];

  const contractOnly = hasGoalEvidence({
    id: 'contract-body',
    body: '## CONTRACT\nImplement the requested ordinary change and ensure the application continues to work correctly.',
  });
  const generalOnly = hasGoalEvidence({
    id: 'general-body',
    body: 'Implement the requested ordinary change and ensure the application continues to work correctly.',
  });
  const existingBodyFile = hasGoalEvidence({
    id: 'file-body',
    body: 'Fix src/worker/body-wrap.ts',
  });
  if (contractOnly || generalOnly || !existingBodyFile) {
    errors.push(`C1-direct expected contractOnly=false, generalOnly=false, existingBodyFile=true; observed contractOnly=${contractOnly}, generalOnly=${generalOnly}, existingBodyFile=${existingBodyFile}`);
  }

  for (const [key, value] of [['body-wrap.yaml#live', '1'], ['body-wrap.yaml#only_goal', 'all']] as const) {
    const set = await setOpsValue({ key, value, by: 'OP', why: 'sim', untilMs: Date.now() + 60_000 }, { stateRoot: root });
    if (!set.ok) errors.push(`setup expected ${key} set, observed ${set.error}`);
  }

  const now = new Date('2026-12-25T03:00:00.000Z');
  const base: GoalRow = {
    id: 'NO-EVIDENCE-GOAL', version: '0.4.28', kind: 'implement', world: 'fleet', priority: 'P0',
    title: 'Ordinary work without evidence', done: 'implemented', route: 'goal', why: '',
    status: 'verified', attempts: 0, at: now.toISOString(), triedHosts: [],
    goal: '## CONTRACT\nImplement the requested ordinary change and ensure the application continues to work correctly.',
  };
  const bodyOnly: GoalRow = {
    ...base, id: 'BODY-NO-EVIDENCE', title: 'Nonempty body without file or record',
    goal: '## CONTRACT\nImplement the requested ordinary change and ensure the application continues to work correctly.',
  };
  const recoverable: GoalRow = {
    ...base, id: 'RECOVERABLE-BODY', title: 'Recoverable work (#50751)',
    goal: '## CONTRACT\nImplement the requested ordinary change and ensure the application continues to work correctly.',
  };
  const evidenced: GoalRow = {
    ...base, id: 'EVIDENCED-BODY', title: 'Evidenced via body',
    goal: 'Fix the referenced file.',
  };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
    goals: {
      [base.id]: base,
      [bodyOnly.id]: bodyOnly,
      [recoverable.id]: recoverable,
      [evidenced.id]: evidenced,
    },
    batches: {},
    pregates: {},
  }));

  const cellBodies = new Map<string, string>([
    [bodyOnly.id, '## CONTRACT\nImplement the requested ordinary change and ensure the application continues to work correctly.'],
    [recoverable.id, '## CONTRACT\nImplement the requested ordinary change (#50751) and ensure the application continues to work correctly.'],
    [evidenced.id, 'Fix src/worker/body-wrap.ts'],
  ]);

  const launched: BatchGoalRow[][] = [];
  const ports = {
    boards: () => ['0.4.28'],
    throughput: () => ({ lands: 1, target: 1 }),
    boardList: () => ({ items: [] }),
    boardSet: () => true,
    brain: async () => null,
    hosts: () => ['hand-1'],
    batchHost: () => ({ host: 'hand-1', hostname: 'hand-1', cpus: 16, ncpu: 16, load1: 0, totalRamMb: 65536, freeRamMb: 60000, memAvailGb: 60 }),
    accountPin: () => ({ account: 'acc-1', why: 'sim' }),
    launch: (_host: string, _batch: string, goals: readonly BatchGoalRow[]) => { launched.push([...goals]); return { ok: true, detail: 'ok' }; },
    readBatch: () => null,
    pregateStart: () => ({ ok: true, detail: 'ok' }),
    pregatePoll: () => null,
    prReady: () => true,
    mail: () => true,
    openPrs: () => [],
    cellBodies: () => cellBodies,
    customerNames: () => [],
    mergedFiles: (pr: number) => pr === 50751 ? ['src/worker/body-wrap.ts'] : [],
    failureFacts: () => new Map([['RECOVERABLE-BODY', { status: 'open', line: 'Observed body-wrap refusal', ref: '#50751', evidence: 'failure before place' }]]),
  } as unknown as ConductorPorts;

  const deps: ConductorDeps = { dir, now, runId: 'sim-core-finding-51527', policy: loadFleetConductorPolicy(), ports };
  const result = await runConductorNode('place', deps);
  const ledger = readLedger(deps);
  const sent = launched.flat();
  const events = readFileSync(join(dir, 'events.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line) as { kind?: string; cell?: string; outcome?: string });
  const count = (id: string, outcome: string) => events.filter(e => e.kind === 'body-wrap-evidence' && e.cell === id && e.outcome === outcome).length;

  const noneOk = count(base.id, 'none') === 1 && !sent.some(g => g.id === base.id) && ledger.goals[base.id]?.status === 'card' && /evidence/i.test(ledger.goals[base.id]!.why);
  const bodyCollectedOk = events.some(e => e.kind === 'body-wrap-evidence' && e.cell === bodyOnly.id);
  const foundGoal = sent.find(g => g.id === recoverable.id);
  const foundOk = count(recoverable.id, 'found') === 1 && !!foundGoal?.files?.includes('src/worker/body-wrap.ts') && !!foundGoal.goal.includes('Observed body-wrap refusal');
  const skipOk = sent.some(g => g.id === evidenced.id) && !events.some(e => e.kind === 'body-wrap-evidence' && e.cell === evidenced.id);

  if (!noneOk) {
    errors.push(`C1-place-none expected CONTRACT+40char goal without evidence collected once and carded without seat; observed collections=${count(base.id, 'none')}, launched=${sent.some(g => g.id === base.id)}, status=${ledger.goals[base.id]?.status}, why=${ledger.goals[base.id]?.why}`);
  }
  if (!bodyCollectedOk) {
    errors.push(`C1-place-body expected nonempty body without file or record to enter evidence collection instead of bypassing; observed events=${JSON.stringify(events.filter(e => e.cell === bodyOnly.id))}`);
  }
  if (!foundOk) {
    errors.push(`C1-place-found expected recoverable body collected once and launched with file and record; observed collections=${count(recoverable.id, 'found')}, files=${JSON.stringify(foundGoal?.files)}, goal=${JSON.stringify(foundGoal?.goal)}`);
  }
  if (!skipOk) {
    errors.push(`E1-place-skip expected evidenced body launched without collection; observed launched=${sent.some(g => g.id === evidenced.id)}, collections=${events.filter(e => e.kind === 'body-wrap-evidence' && e.cell === evidenced.id).length}`);
  }
  if (result.outcome !== 'placed') {
    errors.push(`U1-outcome expected placed, observed ${result.outcome}`);
  }

  const wrapSteps: WrapStep[] = [];
  const wrapResult = await runBodyWrap({
    acts: ['evidence'],
    record: () => {},
    goal: {
      id: 'WRAP-BODY',
      body: '## CONTRACT\nImplement the requested ordinary change and ensure the application continues to work correctly.',
    },
    step: async name => { wrapSteps.push(name); return null; },
    repair: async () => 'no evidence found',
  });
  if (wrapResult.ok || wrapSteps.includes('place')) {
    errors.push(`C1-wrap expected runBodyWrap pick to refuse nonempty body without evidence before place; observed ok=${wrapResult.ok}, steps=${JSON.stringify(wrapSteps)}`);
  }

  if (errors.length) {
    const joined = errors.join('\u2028');
    return simWorldFailure(joined, joined);
  }
  ctx.recorder.event('core-finding-51527', { launched: sent.map(g => g.id), none: 1, found: 1, skip: 1 });
  ctx.recorder.event('simkit.metric', { tasks: 5, completed: 5, hints: 0 });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CORE-FINDING-51527',
    title: 'hasGoalEvidence rejects nonempty body without real evidence',
    run,
  },
];
