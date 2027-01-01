// SUBAGENT-CAPSULE-KIND-TAGS: board goals carry a kind but no isolation tags. The real place node must still pick a level.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodePlace, readLedger, loadFleetConductorPolicy, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { scheduled } from '../../../kit/fleet-conductor/subagent-scheduler.js';
import { kindOf } from '../../../kit/fleet-conductor/index.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import type { SimWorldScenario } from '../types.js';

export const kindTagCases = ['open', 'ceiling-l1', 'unmeasured-host'] as const;
export async function kindTagScene(root: string, name: typeof kindTagCases[number]) {
  const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  {
    const set = await setOpsValue({ key: 'capsule-isolation.yaml#capsule.isolation.max_subagent_level', value: name === 'ceiling-l1' ? 1 : 3, by: 'OP', why: 'Synthetic ceiling' }, { stateRoot: root });
    if (!set.ok) throw Error(JSON.stringify(set));
  }
  const at = '2026-12-22T00:00:00.000Z'; const p = loadFleetConductorPolicy();
  const placed: Record<string, { body: string; level: unknown }> = {};
  const ports = {
    hosts: () => ['synthetic-host'], batchHost: hostname => name === 'unmeasured-host' ? null : ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }),
    accountPin: () => ({ account: null, why: 'synthetic' }),
    launch: (_host, _batch, goals, _env, kind) => { for (const g of goals) placed[g.id] = { body: kind ?? 'child-harness', level: g.isolationLevel }; return { ok: true, detail: 'synthetic' }; },
  } satisfies Partial<ConductorPorts>;
  const rows = { build: 'implement', scene: 'sim-scene', review: 'review', evidence: 'judge-evidence', guarded: 'implement' };
  const goals = Object.fromEntries(Object.entries(rows).map(([id, kind]) => [id, { id, title: id, done: '', version: 'sim', kind, world: 'fleet',
    priority: 'P0', route: 'goal', why: '', status: 'verified', at, attempts: 0, triedHosts: [], goal: `Synthetic ${id} in src/ux-sim/part.ts, shown by src/ux-sim/part.test.ts`, files: [`docs/${id}.md`],
    ...(id === 'guarded' ? { contract: { core: [{ security4: 'authz' }] } } : {}) } as unknown as GoalRow]));
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
  const d = { dir, runId: 'kind-tags', now: new Date(at), ports: ports as unknown as ConductorPorts,
    policy: { ...p, placement: { ...p.placement, hostBatchesMax: 100, hostCoresPerBatch: 1 }, yield: { ...p.yield, subagentShare: 1, subagentCodeMax: 100, subagentBatchMax: 32, subagentHostMax: 32, subagentBrainMax: 32 } } } as ConductorDeps;
  for (let i = 0; i < 10 && Object.keys(placed).length < 5; i++) nodePlace({ ...d, now: new Date(Date.parse(at) + i * 60_000) });
  const writer = name === 'open' ? { body: 'subagent', level: 'L2b' } : { body: 'child-harness', level: 'L3' };
  const heavy = { body: 'child-harness', level: 'L3' };
  if (name === 'unmeasured-host') {
    const pinned = Object.values(readLedger(d).goals).filter(g => g.isolationLevel === 'L3').map(g => g.id).sort();
    return { ok: Object.keys(placed).length === 5 && Object.values(placed).every(p => p.body !== 'subagent')
      && pinned.join() === 'evidence,guarded', placed, pinned };
  }
  const expected = { build: writer, scene: writer, review: writer, evidence: heavy, guarded: heavy };
  const ok = Object.entries(expected).every(([id, want]) => placed[id]?.body === want.body && placed[id]?.level === want.level);
  return { ok, placed };
}
/** One share for all writing work, release-line order before body level, and `unknown` security held back like a named class: the server refuses both to a subagent. */
export async function shareOrderScene(root: string) {
  const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  const at = '2026-12-22T00:00:00.000Z', p = loadFleetConductorPolicy(), placed: { id: string; body: string }[] = [];
  const ports = { hosts: () => ['synthetic-host'], batchHost: hostname => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }),
    accountPin: () => ({ account: null, why: 'synthetic' }),
    launch: (_host, _batch, goals, _env, kind) => { for (const g of goals) placed.push({ id: g.id, body: kind ?? 'child-harness' }); return { ok: true, detail: 'synthetic' }; },
  } satisfies Partial<ConductorPorts>;
  const row = (id: string, version: string, more: object = {}): GoalRow => ({ id, title: id, done: '', version, kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '',
    status: 'verified', at: version === 'old' ? at.replace('22T', '20T') : at, attempts: 0, triedHosts: [], goal: `Synthetic ${id} in src/ux-sim/part.ts, shown by src/ux-sim/part.test.ts`, ...more } as unknown as GoalRow);
  const goals = Object.fromEntries([...Array.from({ length: 100 }, (_, i) => i % 2 ? row(`OLD-${i}`, 'old') : row(`FU-${i}`, 'line', { at: at.replace('22T', '19T') })), ...Array.from({ length: 100 }, (_, i) => row(`CELL-${i}`, 'line'))].map(g => [g.id, g]));
  const save = () => writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} })); save();
  writeFileSync(join(dir, 'candidates.json'), JSON.stringify({ boards: ['line'] }));
  const d = { dir, runId: 'share-order', now: new Date(at), ports: ports as unknown as ConductorPorts,
    policy: { ...p, placement: { ...p.placement, hostBatchesMax: 1000, hostCoresPerBatch: 1 }, yield: { ...p.yield, subagentShare: 0.3, subagentCodeMax: 1000, subagentHostMax: 1000, subagentBrainMax: 1000, subagentBatchMax: 32 } } } as ConductorDeps;
  const open = await setOpsValue({ key: 'capsule-isolation.yaml#capsule.isolation.max_subagent_level', value: 3, by: 'OP', why: 'Synthetic ceiling' }, { stateRoot: root });
  if (!open.ok) throw Error(JSON.stringify(open));
  for (let i = 0; i < 200 && placed.length < 200; i++) { save(); for (const x of placed) goals[x.id]!.status = 'done'; save(); nodePlace({ ...d, now: new Date(Date.parse(at) + i * 60_000) }); }
  const firstHundred = placed.slice(0, 100), body = (rows: typeof placed) => rows.filter(x => x.body === 'subagent').length;
  const facts = { placed: placed.length, lineFirst: firstHundred.filter(x => x.id.startsWith('CELL-')).length, subagents: body(placed), early: body(firstHundred) };
  const unknown = (text: string, security4 = 'unknown') => scheduled({ ...d, policy: { ...d.policy, yield: { ...d.policy.yield, subagentShare: 1 } } },
    row('RISK', 'line', { goal: `Task: ${text} in src/ux-sim/part.ts, shown by src/ux-sim/part.test.ts\n1. steps name scripts/x.ts`, contract: { core: [{ claim: 'c', security4 }] } })).level;
  const risk = [unknown('change src/ux-sim/plain.ts'), unknown('change src/secret/static-lease.ts'), unknown('change the login'), unknown('change src/ux-sim/plain.ts', 'authz'), unknown('change src/ux-sim/plain.ts', 'none')];
  return { ok: facts.placed === 200 && facts.lineFirst === 100 && facts.subagents >= 40 && facts.subagents <= 80 && facts.early >= 20 && facts.early <= 40
    && risk.join() === 'L3,L3,L3,L3,L2b', ...facts, risk };
}
/** A goal that names neither what to change nor how the end is seen is a diagnosis: it goes to a child harness, whatever the share says. */
export async function namedBriefScene(root: string) {
  const open = await setOpsValue({ key: 'capsule-isolation.yaml#capsule.isolation.max_subagent_level', value: 3, by: 'OP', why: 'Synthetic ceiling' }, { stateRoot: root });
  if (!open.ok) throw Error(JSON.stringify(open));
  const p = loadFleetConductorPolicy(), d = { dir: join(root, 'loop-agents', 'fleet-conductor'), policy: { ...p, yield: { ...p.yield, subagentShare: 1 } } } as unknown as ConductorDeps;
  const level = (kind: string, goal: string, more: object = {}) => scheduled(d, { id: 'BRIEF', kind, goal, attempts: 0, ...more } as unknown as GoalRow).level;
  const tagged = { isolationTags: ['verb:make', 'kind:code'] };
  const got = {
    repeated: level('implement', 'Remove the cause of the repeated failure «Host environment failed pregate» (x6).', tagged),
    fileOnly: level('implement', 'Change src/kit/part.ts.'), testOnly: level('implement', 'Make src/kit/part.test.ts pass.'),
    stepsOnly: level('implement', 'Fix it.\n1. Run src/kit/part.test.ts and edit src/kit/part.ts.'),
    both: level('implement', 'Change src/kit/part.ts, shown by src/kit/part.test.ts.'),
    listed: level('implement', 'Fix it.', { files: ['src/kit/part.ts', 'src/kit/part.test.ts'] }),
    document: level('implement', 'Change docs/a.md, shown by src/kit/a.test.ts.'), listedRoot: level('implement', 'Fix it.', { files: ['package.json', 'src/kit/a.test.ts'] }),
    webOnly: level('implement', 'Read https://example.com/a/b.html, shown by src/kit/a.test.ts.'),
    redTest: level('main-red', 'Test identifier "test/rules-contract.test.ts > a rule"'), redNothing: level('main-red', 'Something on main is red.'),
  };
  // A cell's name is not its kind of work: the goal text of a REVIEW- or CHEAP-CHECK- cell asks for code, so it needs a shell and counts in the share.
  const closed = { ...d, policy: { ...d.policy, yield: { ...d.policy.yield, subagentShare: 0 } } } as ConductorDeps;
  const named = 'Change src/kit/part.ts, shown by src/kit/part.test.ts.';
  const cells = ['review', 'cheap-check'].map(kind => [level(kind, named), level(kind, 'The reviewer spends rounds.'), scheduled(closed, { id: 'BRIEF', kind, goal: named, attempts: 0 } as unknown as GoalRow).level,
    p.templates[kind] === p.templates.implement].join()).join('|');
  // An earlier placement left its read-only tag and level on the row. The goal's own `verb` still counts.
  const placedBefore = { isolationTags: ['verb:verify'], isolationLevel: 'L1' };
  const again = [level('review', named, placedBefore), level('review', 'The reviewer spends rounds.', placedBefore), level('review', named, { ...placedBefore, verb: 'verify' })].join();
  // The same row with other tags beside it, at both ends of the share. A risk on the row still keeps the work on a child harness.
  const mixed = (tags: string[], open: ConductorDeps = d) => scheduled(open, { id: 'BRIEF', kind: 'review', goal: named, attempts: 0, isolationTags: tags, isolationLevel: 'L1' } as unknown as GoalRow).level;
  const beside = [mixed(['repo:read', 'verb:verify']), mixed(['repo:read', 'verb:verify'], closed), mixed(['verb:verify', 'risk:host-env'])].join();
  const want = { repeated: 'L3', fileOnly: 'L3', testOnly: 'L3', stepsOnly: 'L3', both: 'L2b', listed: 'L2b', document: 'L2b', listedRoot: 'L2b', webOnly: 'L3', redTest: 'L2b', redNothing: 'L3' };
  return { ok: JSON.stringify(got) === JSON.stringify(want) && cells === 'L2b,L3,L3,true|L2b,L3,L3,true' && again === 'L2b,L3,L1' && beside === 'L2b,L3,L3', got, cells, again, beside };
}
/** A board cell about reviews asks for code like any other: its name must not send it to a body that can only read. */
export async function reviewCellScene(root: string) {
  const open = await setOpsValue({ key: 'capsule-isolation.yaml#capsule.isolation.max_subagent_level', value: 3, by: 'OP', why: 'Synthetic ceiling' }, { stateRoot: root });
  if (!open.ok) throw Error(JSON.stringify(open));
  const policy = loadFleetConductorPolicy(), d = { dir: join(root, 'loop-agents', 'fleet-conductor'), policy } as unknown as ConductorDeps;
  const level = (id: string, more: object = {}) => scheduled(d, { id, kind: kindOf(id, policy), attempts: 0,
    goal: `${id} — implement board cell ${id} to its done-when in src/kit/part.ts, shown by src/kit/part.test.ts.`, ...more } as unknown as GoalRow).level;
  const got = { cell: level('REVIEW-THROUGHPUT-KPI'), check: level('CHEAP-CHECK-SPEED'), plain: level('THROUGHPUT-KPI'),
    refusedBefore: level('REVIEW-THROUGHPUT-KPI', { isolationLevel: 'L1', isolationTags: ['verb:verify'] }),
    asksToRead: level('REVIEW-THROUGHPUT-KPI', { verb: 'verify' }), asksToWatch: level('REVIEW-THROUGHPUT-KPI', { isolationTags: ['verb:watch'] }) };
  return { ok: JSON.stringify(got) === JSON.stringify({ cell: 'L3', check: 'L3', plain: 'L3', refusedBefore: 'L3', asksToRead: 'L1', asksToWatch: 'L0' }), got };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [...kindTagCases.map((name): SimWorldScenario => ({
  id: name === 'open' ? 'GOAL-SUBAGENT-CAPSULE-KIND-TAGS-PROOF' : name === 'ceiling-l1' ? 'SUBAGENT-CAPSULE-KIND-TAGS-CEILING' : 'SUBAGENT-CAPSULE-KIND-TAGS-UNMEASURED-HOST',
  title: `Untagged board goals: ${name}`,
  async run(ctx) {
    const r = await kindTagScene(ctx.universeRoot, name); ctx.recorder.event('kind-tags', r);
    return r.ok ? { ok: true as const } : { ok: false as const, reason: 'kind tags mismatch', diff: JSON.stringify(r) };
  },
})), { id: 'SUBAGENT-SHARE-AND-ORDER', title: 'Subagents take their share of writing work in board order',
  async run(ctx) {
    const r = await shareOrderScene(ctx.universeRoot); ctx.recorder.event('share-order', r);
    return r.ok ? { ok: true as const } : { ok: false as const, reason: 'share or order mismatch', diff: JSON.stringify(r) };
  } }, { id: 'SUBAGENT-BRIEF-NAMES-FILES', title: 'Only a goal that names its files and its test becomes subagent code work',
  async run(ctx) {
    const r = await namedBriefScene(ctx.universeRoot); ctx.recorder.event('named-brief', r);
    return r.ok ? { ok: true as const } : { ok: false as const, reason: 'named brief mismatch', diff: JSON.stringify(r) };
  } }, { id: 'SUBAGENT-REVIEW-CELL-CAN-WRITE', title: 'A cell named REVIEW- gets a body that can write, also when a reading body refused it before',
  async run(ctx) {
    const r = await reviewCellScene(ctx.universeRoot); ctx.recorder.event('review-cell', r);
    return r.ok ? { ok: true as const } : { ok: false as const, reason: 'review cell mismatch', diff: JSON.stringify(r) };
  } }];
