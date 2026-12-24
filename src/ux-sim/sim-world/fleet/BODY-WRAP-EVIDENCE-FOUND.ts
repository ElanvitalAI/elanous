import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, readLedger, runConductorNode, type BatchGoalRow, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { runBodyWrap, type WrapPorts, type WrapRow } from '../../../worker/body-wrap.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const NOW = new Date('2026-12-23T07:00:00.000Z');

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = ctx.universeRoot;
  const dir = join(root, 'fleet', 'conductor');
  mkdirSync(dir, { recursive: true });
  const r = await setOpsValue({ key: 'body-wrap.yaml#live', value: '1', by: 'OP', why: 'sim', untilMs: Date.now() + 60_000 }, { stateRoot: root });
  if (!r.ok) return { ok: false, reason: 'ops-value-failed', diff: r.error ?? 'ops-value failed' };
  const r2 = await setOpsValue({ key: 'body-wrap.yaml#only_goal', value: 'all', by: 'OP', why: 'sim', untilMs: Date.now() + 60_000 }, { stateRoot: root });
  if (!r2.ok) return { ok: false, reason: 'ops-value-failed', diff: r2.error ?? 'ops-value failed' };

  const policy = loadFleetConductorPolicy();
  const goal: GoalRow = {
    id: 'BODY-WRAP-EVIDENCE-CELL', version: '0.4.24', kind: 'implement', world: 'fleet', priority: 'P0',
    title: 'Collect evidence before taking a seat (#50751)', done: 'evidence attached', route: 'goal', why: '',
    status: 'verified', attempts: 0, at: NOW.toISOString(), triedHosts: [], goal: '',
  };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [goal.id]: goal }, batches: {}, pregates: {} }));

  const launched: BatchGoalRow[][] = [];
  const ports = {
    boards: () => ['0.4.24'],
    throughput: () => ({ lands: 1, target: 1 }),
    boardList: () => ({ items: [] }),
    boardSet: () => true,
    brain: async () => null,
    hosts: () => ['hand-1'],
    batchHost: () => ({ host: 'hand-1', hostname: 'hand-1', cpus: 16, ncpu: 16, load1: 0, totalRamMb: 65536, freeRamMb: 60000, memAvailGb: 60 }),
    accountPin: () => ({ account: 'acc-1', why: 'sim' }),
    launch: (_host: string, _batchId: string, goals: readonly BatchGoalRow[]) => { launched.push([...goals]); return { ok: true, detail: 'ok' }; },
    readBatch: () => null,
    pregateStart: () => ({ ok: true, detail: 'ok' }),
    pregatePoll: () => null,
    prReady: () => true,
    mail: () => true,
    openPrs: () => [],
    mergedFiles: (pr: number) => pr === 50751 ? ['src/worker/body-wrap.ts', 'graphs/policies/body-wrap.yaml'] : [],
    failureFacts: () => new Map([['BODY-WRAP-EVIDENCE-CELL', { status: 'open', line: '12-22: 9 no-evidence goals took a seat', ref: '#50751', evidence: 'no-evidence before place' }]]),
  } as unknown as ConductorPorts;

  const empty: GoalRow = { ...goal, id: 'EMPTY-NO-EVIDENCE', title: 'Empty work item', done: '', why: '', goal: '' };
  const separate = (name: string, row: GoalRow): ConductorDeps => {
    const separateDir = join(root, name, 'fleet', 'conductor');
    mkdirSync(separateDir, { recursive: true });
    writeFileSync(join(separateDir, 'ledger.json'), JSON.stringify({ goals: { [row.id]: row }, batches: {}, pregates: {} }));
    return { dir: separateDir, now: NOW, runId: name, policy, ports };
  };
  // The switch is read from the state root corresponding to each conductor directory.
  for (const name of ['empty', 'existing']) {
    const stateRoot = join(root, name);
    await setOpsValue({ key: 'body-wrap.yaml#live', value: '1', by: 'OP', why: 'sim', untilMs: Date.now() + 60_000 }, { stateRoot });
    await setOpsValue({ key: 'body-wrap.yaml#only_goal', value: 'all', by: 'OP', why: 'sim', untilMs: Date.now() + 60_000 }, { stateRoot });
  }
  const emptyDeps = separate('empty', empty);
  const beforeEmpty = launched.length;
  const emptyResult = nodePlace(emptyDeps);
  const emptyLedger = readLedger(emptyDeps);
  const emptySaved = emptyLedger.goals[empty.id];
  if (emptyResult.outcome !== 'none' || launched.length !== beforeEmpty || Object.keys(emptyLedger.batches).length !== 0 || emptySaved?.status !== 'card' || !emptySaved.why.toLowerCase().includes('evidence')) {
    const message = `E1 expected empty goal returned to card with evidence reason and no seat; observed outcome=${emptyResult.outcome}, launches=${launched.length - beforeEmpty}, batches=${Object.keys(emptyLedger.batches).length}, status=${emptySaved?.status}, why=${emptySaved?.why}.`;
    return { ok: false, reason: 'E1 empty goal was not returned without a seat', diff: message };
  }

  const existing: GoalRow = { ...goal, id: 'ALREADY-EVIDENCED', title: 'Already evidenced (#50751)', files: ['src/worker/body-wrap.ts'], goal: 'Fix src/worker/body-wrap.ts' };
  let searches = 0;
  const existingDeps: ConductorDeps = { ...separate('existing', existing), ports: { ...ports, mergedFiles: () => { searches++; return []; } } };
  const beforeExisting = launched.length;
  const existingResult = nodePlace(existingDeps);
  const existingEvents = readFileSync(join(existingDeps.dir, 'events.jsonl'), 'utf8');
  if (existingResult.outcome !== 'placed' || launched.length !== beforeExisting + 1 || searches !== 0 || existingEvents.includes('"kind":"body-wrap-evidence"')) {
    const message = `E2 expected existing evidence placed without collection; observed outcome=${existingResult.outcome}, launches=${launched.length - beforeExisting}, searches=${searches}, collectionEvent=${existingEvents.includes('"kind":"body-wrap-evidence"')}.`;
    return { ok: false, reason: 'E2 existing evidence did not skip collection', diff: message };
  }
  launched.length = 0;

  // U1: both empty jobs enter the same actual placement round.
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [goal.id]: goal, [empty.id]: empty }, batches: {}, pregates: {} }));
  const deps: ConductorDeps = { dir, now: NOW, runId: 'sim-evidence-found', policy, ports };
  const placed = await runConductorNode('place', deps);
  if (placed.outcome !== 'placed' || launched.length !== 1) {
    return { ok: false, reason: 'expected goal with found evidence to be placed', diff: JSON.stringify({ placed, launchedCount: launched.length }) };
  }
  const mixedLedger = readLedger(deps);
  const returned = mixedLedger.goals[empty.id];
  const launchedIds = launched.flat().map(g => g.id);
  const mixedSent = launched.flat()[0];
  const mixedEvents = readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as { kind?: string; cell?: string; outcome?: string });
  const foundEvents = mixedEvents.filter(e => e.kind === 'body-wrap-evidence' && e.cell === goal.id && e.outcome === 'found').length;
  const noneEvents = mixedEvents.filter(e => e.kind === 'body-wrap-evidence' && e.cell === empty.id && e.outcome === 'none').length;
  if (launchedIds.length !== 1 || launchedIds[0] !== goal.id || !mixedSent?.files?.includes('src/worker/body-wrap.ts') || !mixedSent.goal.includes('12-22: 9 no-evidence goals took a seat') || foundEvents !== 1 || noneEvents !== 1 || returned?.status !== 'card' || returned.why !== 'Evidence search found no files or records; needs further detail.') {
    const message = `U1 expected one evidence collection per goal, only ${goal.id} launched with file and record, and ${empty.id} returned to card with no-evidence reason; observed launched=${JSON.stringify(launchedIds)}, files=${JSON.stringify(mixedSent?.files)}, goal=${JSON.stringify(mixedSent?.goal)}, found=${foundEvents}, none=${noneEvents}, status=${returned?.status}, why=${returned?.why}.`;
    return { ok: false, reason: 'U1 mixed round did not return the empty goal', diff: message };
  }
  const sent = launched[0]![0]!;
  const events = readFileSync(join(dir, 'events.jsonl'), 'utf8');
  if (!sent.files?.includes('src/worker/body-wrap.ts') || !sent.goal.includes('12-22: 9 no-evidence goals took a seat') || !events.includes('"kind":"body-wrap-evidence"')) {
    return { ok: false, reason: 'conductor placed empty goal without attaching found evidence', diff: JSON.stringify({ files: sent.files, goal: sent.goal.slice(0, 200) }) };
  }

  // Also walk the real body-wrap graph from pick -> evidence -> pick -> place -> done.
  const rows: WrapRow[] = [];
  const item = { id: 'CELL-1', title: 'Empty work item', goal: '' };
  const wrapPorts = {
    acts: ['evidence', 'body', 'retry'],
    goal: item,
    evidence: {
      findFiles: () => ['src/worker/body-wrap.ts'],
      findRecords: () => ['12-22: no-evidence record'],
    },
    step: async () => null,
    repair: async () => null,
    record: (row: WrapRow) => rows.push(row),
  } as unknown as WrapPorts;
  const walk = await runBodyWrap(wrapPorts);
  const steps = rows.map(x => `${x.step}:${x.outcome}`);
  if (!walk.ok || walk.repairs !== 1 || !steps.includes('pick:refused') || !steps.includes('repair:ok') || !steps.includes('place:ok')) {
    return { ok: false, reason: 'body-wrap did not attach evidence node before place', diff: JSON.stringify({ ok: walk.ok, repairs: walk.repairs, steps, why: walk.why }) };
  }
  if (!item.goal.includes('src/worker/body-wrap.ts') || !item.goal.includes('12-22: no-evidence record')) {
    return { ok: false, reason: 'body-wrap evidence node did not attach files and records to goal', diff: `C1 expected the file src/worker/body-wrap.ts and record 12-22: no-evidence record attached; observed goal=${JSON.stringify(item.goal)}.` };
  }

  ctx.recorder.event('body-wrap-evidence', { outcome: 'found', files: sent.files, repairs: walk.repairs });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  { id: 'BODY-WRAP-EVIDENCE-FOUND', title: 'An empty work item gets one evidence node in front, attaches files and records, and goes to implementation', run },
];
