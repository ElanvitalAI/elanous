// FLEET-CANDIDATES-TRUTH (12-22: ten PRs built a proof scene main already had; case and folder of the name differed, so nothing saw it).
// The real read → route → write → verify → place nodes and the live scene reader, which fetches from a real git remote.
// Stand-ins: board, launch, brain.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import { loadCellBusyPolicy } from '../../../kit/cell-busy/index.js';
import { liveMainScenes, loadFleetConductorPolicy, nodeHarvest, nodePlace, nodeRead, nodeRoute, nodeVerify, nodeWrite, readLedger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { BoardItem } from '../../../kit/fleet-conductor/index.js';
import { simCellContract } from './cell-contract.js';

const V = '0.4.24', NOW = new Date('2026-12-22T08:00:00Z');
const world = () => {
  const root = mkdtempSync(join(tmpdir(), 'built-on-main-')), repo = join(root, 'remote'), hq = join(root, 'hq'), dir = join(root, 'conductor');
  mkdirSync(repo); mkdirSync(hq); mkdirSync(dir);
  const git = gitAt(repo);
  const run = (...args: string[]) => { const r = git(['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...args]); if (r.status !== 0) throw new Error(args.join(' ')); };
  run('init', '-q', '-b', 'main'); run('init', '-q', hq); run('-C', hq, 'remote', 'add', 'origin', repo);
  /** land one scene on the remote's main, as another PR does: its pack line and what main expects of it (none = no expect file) */
  const land = (pack: string, id: string, expectation: 'green' | 'red' | 'none' = 'green') => {
    const files = { [`src/ux-sim/worlds/packs/${pack}/${id.toLowerCase()}.yaml`]: `schema: 1\nworld: ${pack}\nscenarios:\n  - id: ${id}\n    module: x.ts\n`,
      [`src/ux-sim/worlds/expect/${pack}/${id.toLowerCase()}.json`]: JSON.stringify({ schema: 1, entries: { [`${pack}/${id}`]: { reason: 'sim', expect: expectation } } }, null, 2) };
    if (expectation === 'none') delete files[`src/ux-sim/worlds/expect/${pack}/${id.toLowerCase()}.json`];
    for (const [file, text] of Object.entries(files)) { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), text); }
    run('add', '-A'); run('commit', '-qm', id);
  };
  const scenes = () => liveMainScenes(hq, loadFleetConductorPolicy());
  const launched: string[] = [];
  const tick = async (ids: string[], between: () => void = () => {}, contract: typeof simCellContract = simCellContract, evidence: Record<string, string> = {}) => {
    const board: BoardItem[] = ids.map(id => ({ id, title: `${id} title`, status: 'yellow', priority: 'P0', doneCriterion: `${id} works`, owner: 'OP', dispatchKind: 'code', contract: contract(id), ...(evidence[id] ? { evidence: evidence[id] } : {}) }));
    const ports = { boards: () => [V], throughput: () => ({ lands: 9, target: 30 }), boardList: () => board, boardSet: () => true, brain: async () => null,
      hosts: (purpose: string) => purpose === 'ta-launch' ? ['spot-1', 'spot-2', 'spot-3'] : [], preemptible: () => true, accountPin: () => ({ account: null, why: 'sim' }),
      launch: (_h: string, _b: string, goals: ReadonlyArray<{ id: string }>) => { launched.push(...goals.map(g => g.id)); return { ok: true, detail: 'sim' }; },
      readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prView: () => null, prReady: () => false, mail: () => false,
      openPrs: () => [], mainScenes: scenes, mergedOnMain: (pr: number) => pr === 70001 } as unknown as ConductorPorts;
    const d: ConductorDeps = { now: NOW, dir, runId: 'sim-built', policy: loadFleetConductorPolicy(), ports, cellBusy: loadCellBusyPolicy() };
    await nodeRead(d); nodeRoute(d); await nodeWrite(d); nodeVerify(d); between(); nodePlace(d);
    const rows = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x) as { kind?: string; skipped?: Record<string, string>; dropped?: Record<string, string> });
    return Object.assign({}, ...rows.filter(r => r.kind === 'cell-busy-skip').flatMap(r => [r.skipped ?? {}, r.dropped ?? {}])) as Record<string, string>;
  };
  return { land, tick, launched, scenes, close: () => rmSync(root, { recursive: true, force: true }) };
};

test('C1 · a cell whose proof scene main has under another folder and case is not built again and names the scene to run there · E1 a scene main expects red, or expects nothing of, is work left', async () => {
  const w = world();
  try {
    w.land('ops', 'sim-built-before'); w.land('fleet', 'SIM-SCENE-FIRST', 'red'); w.land('fleet', 'SIM-NO-EXPECT', 'none');
    const why = await w.tick(['SIM-BUILT-BEFORE', 'SIM-SCENE-FIRST', 'SIM-NO-EXPECT', 'SIM-NEW-WORK']);
    expect(why).toEqual({ 'SIM-BUILT-BEFORE': 'already on main, check it: run ops/sim-built-before and close the cell with its result' });
    expect(w.launched.sort()).toEqual(['SIM-NEW-WORK', 'SIM-NO-EXPECT', 'SIM-SCENE-FIRST']);
  } finally { w.close(); }
});

test('C2 · a scene that lands between the read and the launch takes its goal off the queue', async () => {
  const w = world();
  try {
    w.land('ops', 'SIM-OTHER');
    const why = await w.tick(['SIM-LANDS-MEANWHILE', 'SIM-NEW-WORK'], () => w.land('supervisors', 'sim-lands-meanwhile'));
    expect(Object.keys(why)).toEqual(['SIM-LANDS-MEANWHILE']);
    expect(w.launched).toEqual(['SIM-NEW-WORK']);
  } finally { w.close(); }
});

test('E4 · a green scene of the same name in another world does not stand for the one that is not green', async () => {
  const w = world();
  try {
    w.land('fleet', 'SIM-TWO-WORLDS', 'none'); w.land('ops', 'SIM-TWO-WORLDS', 'green');
    expect(await w.tick(['SIM-TWO-WORLDS'])).toEqual({});
    expect(w.launched).toEqual(['SIM-TWO-WORLDS']);
  } finally { w.close(); }
});

test('E3 · a contract that asks for no new scene is work left, even when main has a scene of the cell\'s name', async () => {
  const w = world();
  try {
    w.land('fleet', 'SIM-SCENE-EXISTS');
    const asked = (id: string) => JSON.parse(JSON.stringify(simCellContract(id)).replaceAll('"status":"new"', '"status":"exists"')) as ReturnType<typeof simCellContract>;
    expect(await w.tick(['SIM-SCENE-EXISTS'], () => {}, asked)).toEqual({});
    expect(w.launched).toEqual(['SIM-SCENE-EXISTS']);
  } finally { w.close(); }
});

test('E2 · main unreadable holds nothing back', async () => {
  const w = world();
  try {
    expect(w.scenes()).toBeNull(); // the remote has no main yet, so the fetch fails
    expect(await w.tick(['SIM-NEW-WORK'])).toEqual({});
    expect(w.launched).toEqual(['SIM-NEW-WORK']);
  } finally { w.close(); }
});

// 12-22 18-19h: 24 of 48 finished goals had built what main already had. The board named the landed pull request, and the scene was there as
// GOAL-<cell>-PROOF while the contract said <cell>.
test('C3 · a landed pull request and its scene under the other name take the cell off · E5 without a landed one, or with the scene not green, it is work left', async () => {
  const w = world();
  try {
    for (const id of ['SIM-RENAMED', 'SIM-OPEN-ONLY', 'SIM-NO-PR']) w.land('supervisors', `GOAL-${id}-PROOF`);
    w.land('supervisors', 'GOAL-SIM-RED-PROOF', 'red');
    const ids = ['SIM-RENAMED', 'SIM-OPEN-ONLY', 'SIM-NO-PR', 'SIM-RED', 'SIM-LANDED-NO-SCENE'];
    const why = await w.tick(ids, () => {}, simCellContract, { 'SIM-RENAMED': '#70001', 'SIM-OPEN-ONLY': '#70002', 'SIM-RED': '#70001', 'SIM-LANDED-NO-SCENE': '#70001' });
    expect(why).toEqual({ 'SIM-RENAMED': 'already on main, check it: run supervisors/GOAL-SIM-RENAMED-PROOF and close the cell with its result' });
    expect(w.launched.sort()).toEqual(['SIM-LANDED-NO-SCENE', 'SIM-NO-PR', 'SIM-OPEN-ONLY', 'SIM-RED']);
  } finally { w.close(); }
});

// The goal text tells a worker to change nothing when a green scene on main already drives the work. That answer goes to the judge once.
// It is not a failure to try again, and it is not green.
test('C4 · a worker that found the work on main hands the cell to the judge: no retry, no card · E6 a scene main does not have green, a board that takes no line, or a main or a board that cannot be read is no such answer, and the goals beside it are still harvested', async () => {
  const w = world();
  try {
    w.land('supervisors', 'GOAL-SIM-FOUND-PROOF'); w.land('supervisors', 'GOAL-SIM-QUIET-PROOF'); w.land('supervisors', 'SIM-RED-SCENE', 'red');
    const none = `CAPSULE_NO_CHANGE {id} base=${'a'.repeat(40)}`;
    const says: Record<string, string> = {
      'SIM-FOUND': 'CHILD_RESULT {id} pr=none already-on-main supervisors/GOAL-SIM-FOUND-PROOF',
      'SIM-QUIET': none,
      'SIM-UNPROVED': none,
      'SIM-CLAIMS-RED': 'CHILD_RESULT {id} pr=none already-on-main supervisors/SIM-RED-SCENE',
      'SIM-NOT-WRITTEN': 'CHILD_RESULT {id} pr=none already-on-main supervisors/GOAL-SIM-FOUND-PROOF',
      // ONLY-THE-WORK-IS-COMMITTED: a light body whose folder holds only its logs ends well and says «no change».
      'SIM-ONLY-LOGS': `started-from=${'a'.repeat(40)}\nBLOCKED: not a git repository\nL2b CoW (copy) complete (no changes)\n${none}`,
    };
    const ids = Object.keys(says), dir = mkdtempSync(join(tmpdir(), 'told-built-')), at = '2026-12-22T07:00:00.000Z';
    const row = (id: string) => ({ id, title: id, version: V, kind: 'implement', world: 'fleet', priority: 'P0', done: '', route: 'goal', why: '', status: 'placed', attempts: 0, at, triedHosts: [], goal: id, batch: 'b', contract: simCellContract(id) });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ pregates: {}, goals: Object.fromEntries(ids.map(id => [id, row(id)])),
      batches: { b: { id: 'b', host: 'pad', goals: ids, at, state: 'placed', account: null, executionPath: 'capsule', hostClass: 'local', explored: [], goalKinds: {} } } }));
    writeFileSync(join(dir, 'cell-evidence.json'), JSON.stringify({ prs: { 'SIM-QUIET': [70001] } }));
    const placed = readFileSync(join(dir, 'ledger.json'), 'utf8'), board: string[] = [], mails: string[] = [];
    const broken = (): never => { throw Error('git: cannot read'); };
    const harvest = (ports: object = {}) => { nodeHarvest({ dir, now: NOW, runId: 'sim', policy: loadFleetConductorPolicy(), ports: { mail: (key: string) => { mails.push(key); return true; }, mainScenes: w.scenes, mergedOnMain: (pr: number) => pr === 70001,
      evidenceAdd: (_v: string, cell: string, line: string) => { if (cell === 'SIM-NOT-WRITTEN') return false; board.push(`${cell} ${/supervisors\/\S+/.exec(line)?.[0]}`); return true; },
      readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: ids.map(id => ({ id, state: id === 'SIM-ONLY-LOGS' ? 'done' : 'failed', summary: says[id]!.replace('{id}', id), measurement: { minutes: 12 } })) }), ...ports } as unknown as ConductorPorts });
      const l = readLedger({ dir }); return { l, got: Object.fromEntries(ids.map((id): [string, string] => [id, l.goals[id]!.status])) }; };
    const { l, got } = harvest();
    expect(got).toEqual({ 'SIM-FOUND': 'done', 'SIM-QUIET': 'done', 'SIM-UNPROVED': 'autopsy', 'SIM-CLAIMS-RED': 'autopsy', 'SIM-NOT-WRITTEN': 'autopsy', 'SIM-ONLY-LOGS': 'autopsy' });
    expect(board.sort()).toEqual(['SIM-FOUND supervisors/GOAL-SIM-FOUND-PROOF', 'SIM-QUIET supervisors/GOAL-SIM-QUIET-PROOF']);
    expect([l.goals['SIM-FOUND']!.attempts, l.goals['SIM-FOUND']!.pr ?? null, mails.filter(m => /SIM-FOUND|SIM-QUIET/.test(m)).length]).toEqual([0, null, 0]);
    const all = Object.fromEntries(ids.map(id => [id, 'autopsy']));
    for (const [ports, want] of [[{ mainScenes: broken }, all], [{ evidenceAdd: broken }, all], [{ mergedOnMain: broken }, { ...got, 'SIM-QUIET': 'autopsy' }]] as const) {
      writeFileSync(join(dir, 'ledger.json'), placed); expect(harvest(ports).got).toEqual(want);
    }
    rmSync(dir, { recursive: true, force: true });
  } finally { w.close(); }
});
