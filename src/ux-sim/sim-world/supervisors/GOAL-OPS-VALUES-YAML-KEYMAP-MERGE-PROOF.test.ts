import { smartMergeHandlers } from '../../../land-graph/smart-merge/body.js';
import { kitKnownPatterns, loadSmartMergeGraphPolicy } from '../../../land-graph/smart-merge/live.js';
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runLadderSync } from '../../../kit/smart-merge/conflict-ladder.js';
import { mergeRegistry, registryFiles } from '../../../kit/smart-merge/registry-merge.js';
import { loadFleetConductorPolicy, nodePlace, readLedger, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { runFleetBatch, type BatchFleet } from '../../../worker/fleet-batch.js';
import { batchFileDoor } from '../../../worker/fleet-file-lanes.js';
import { host, POLICY } from '../../../worker/fixtures/fleet-batch-policy.js';

const path = 'graphs/policies/ops-values.yaml';
const base = '# header\nkeys:\n  x.yaml#a: { min: 1, max: 8 } # keep\n  x.yaml#b: { min: 2 }\n';
function ladder(ours: string, theirs: string) {
  const dir = mkdtempSync(join(tmpdir(), 'key-map-'));
  try {
    const file = join(dir, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, '<<<<<<< ours\n=======\n>>>>>>> main\n');
    const stages = [base, ours, theirs];
    const result = runLadderSync(args => ({
      status: 0, stderr: '', stdout: args[0] === 'diff' ? path + '\0' : args[0] === 'show' ? stages[Number(args[1]![1]) - 1]! : '',
    }), dir);
    return { ...result, text: readFileSync(file, 'utf8') };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('two ops PRs append different keys with comments without churn discovery', () => {
  expect(registryFiles({ churn: () => [] })).toContain(path);
  const a = '  # first\n  x.yaml#c: { min: 3 }\n';
  const b = '  x.yaml#d: { min: 4 } # second\n';
  const r = ladder(base + a, base + b);
  expect(r.resolved).toEqual([{ path, rule: 'registry-structural' }]);
  expect(r.text).toBe(base + b + a);
});

test('adjacent edits merge but divergent edits inside one entry go aside', () => {
  const ours = base.replace('min: 1', 'min: 3');
  expect(ladder(ours, base.replace('min: 2', 'min: 4')).text).toBe(ours.replace('min: 2', 'min: 4'));
  for (const theirs of [base.replace('max: 8', 'max: 9'), base.replace('min: 1', 'min: 5')]) {
    const r = ladder(ours, theirs);
    expect(r.resolved).toHaveLength(0);
    expect(r.remaining[0]?.clash?.keys).toContain('.keys.x.yaml#a');
  }
  expect(ladder(base + '  new: 1\n', base + '  new: 2\n').remaining[0]?.clash?.keys).toContain('.keys.new');
});

test('other policy records have the same atomic boundary', () => {
  for (const [name, section] of [['liaison-map', 'actors'], ['tick-spawn', 'stage_shares'], ['stage-slots', 'stages'], ['resource-readiness', 'placement:\n  actions']] as const) {
    const file = `graphs/policies/${name}.yaml`;
    expect(registryFiles({ churn: () => [] })).toContain(file);
    const b = `${section}:\n    slot: { a: 1, b: 2 }\n`;
    expect(mergeRegistry(file, b, b.replace('1', '3'), b.replace('2', '4'))).toMatchObject({ ok: false, semantic: true });
  }
});

test('conductor defers open PR and earlier batch files, then retries the verified goal', () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'file-lane-'));
  const dir = join(stateRoot, 'fleet', 'conductor');
  mkdirSync(dir, { recursive: true });
  try {
    const now = new Date();
    const at = now.toISOString();
    const row: GoalRow = { id: 'OPS-PIN', version: '0.4.23', kind: 'implement', world: 'ops', priority: 'P0', title: 'pin', done: 'done',
      route: 'goal', why: 'sim', status: 'verified', attempts: 0, at, goal: 'pin', triedHosts: [], files: [path] };
    const ledger = join(dir, 'ledger.json');
    const seed = (running: boolean) => writeFileSync(ledger, JSON.stringify({ goals: { [row.id]: row, OLD: { ...row, id: 'OLD', status: 'placed' } },
      batches: running ? { earlier: { id: 'earlier', host: 'other', state: 'placed', goals: ['OLD'], at } } : {} }));
    let state = 'OPEN';
    const sent: string[] = [];
    const unexpected = () => { throw new Error('unexpected port'); };
    const ports: ConductorPorts = {
      boards: unexpected, throughput: unexpected, boardList: unexpected, boardSet: unexpected, brain: unexpected, readBatch: unexpected,
      pregateStart: unexpected, pregatePoll: unexpected, prView: () => null, prReady: unexpected, mail: unexpected,
      hosts: () => [host(16).hostname], accountPin: () => ({ account: null, why: 'sim' }),
      openPrs: () => [{ number: 17, state, files: [{ path }] }],
      launch: (_h, _b, goals) => { sent.push(...goals.map(g => g.id)); return { ok: true, detail: 'ok' }; },
    };
    const deps = { now, dir, policy: loadFleetConductorPolicy(), ports, runId: 'sim' };
    seed(false);
    expect(nodePlace(deps).outcome).toBe('none');
    expect(readLedger({ dir }).goals[row.id]?.status).toBe('verified');
    state = 'CLOSED';
    seed(true);
    expect(nodePlace(deps).outcome).toBe('none');
    expect(sent).toEqual([]);
    seed(false);
    expect(nodePlace(deps).outcome).toBe('placed');
    expect(sent).toEqual([row.id]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});

test('independent batch runners wait on a live claim and an open PR before spawning', async () => {
  const root = mkdtempSync(join(tmpdir(), 'batch-lane-'));
  try {
    const goals = [{ goal: 'pin', files: [path] }];
    const release = await batchFileDoor(root, () => []).enter(goals);
    if (typeof release !== 'function') throw new Error(release);
    const events: string[] = [];
    const fleet: BatchFleet = {
      spawn: async () => { events.push('spawn'); return { ok: false, refused: 'sim', selection: null }; },
      collect: async () => ({ refused: 'sim' }), stop: async () => ({ ok: false, refused: 'sim' }),
    };
    let open = true;
    const fileDoor = batchFileDoor(root, () => open ? [{ number: 17, files: [{ path }] }] : []);
    const result = await runFleetBatch({ kind: 'child-harness', host: host(16), goals, fleet, fileDoor,
      policy: { ...POLICY, slotWait: { maxMin: 1, remeasureSec: 1 } },
      sleep: async () => {
        if (events.length === 0) { release(); events.push('released'); }
        else { open = false; events.push('closed'); }
      } });
    expect(result.plan.lanes[0]?.serial).toBe(true);
    expect(events).toEqual(['released', 'closed', 'spawn']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a repair can use its own PR even when another open PR owns the file', async () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-lane-'));
  try {
    const prs = [{ number: 17, files: [{ path }] }, { number: 18, files: [{ path }] }];
    const door = batchFileDoor(root, () => prs);
    const goal = { files: [path], pr: 17 };
    // #51576 (7a7462a466) deliberately replaced the old foreign-owner block:
    // repairs pass open PRs, even #18, but still wait for actual running work.
    // New work remains blocked by either open owner.
    expect(door.snapshot()(goal)).toBeUndefined();
    prs.push({ number: 18, files: [{ path }] });
    expect(door.snapshot()(goal)).toBeUndefined();
    expect(await door.enter([{ files: [path] }])).toBe('graphs/policies/ops-values.yaml · open PR #17');
    prs.shift();
    expect(await door.enter([{ files: [path] }])).toBe('graphs/policies/ops-values.yaml · open PR #18');
    const release = await door.enter([goal]);
    if (typeof release !== 'function') throw new Error(release);
    try {
      expect(await door.enter([goal])).toBe('PR #17 · running batch');
      expect(door.snapshot()({ files: [path], pr: 18 })).toBe('graphs/policies/ops-values.yaml · running batch');
      expect(await batchFileDoor(root, () => prs).enter([{ files: [path], pr: 18 }])).toBe('graphs/policies/ops-values.yaml · running batch');
    } finally { release(); }
    const again = await door.enter([goal]);
    if (typeof again !== 'function') throw new Error(again);
    again();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('repairs bypass open PR owners but still serialize running work', async () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-lane-'));
  try {
    const prs = [{ number: 17, files: [{ path }] }, { number: 18, files: [{ path }] }];
    const door = batchFileDoor(root, () => prs);
    const goal = { files: [path], pr: 17 };
    // #51576 (7a7462a466) deliberately replaced the old foreign-owner block:
    // repairs pass open PRs, even #18, but still wait for actual running work.
    // New work remains blocked by either open owner.
    expect(door.snapshot()(goal)).toBeUndefined();
    prs.push({ number: 18, files: [{ path }] });
    expect(door.snapshot()(goal)).toBeUndefined();
    expect(await door.enter([{ files: [path] }])).toBe('graphs/policies/ops-values.yaml · open PR #17');
    prs.shift();
    expect(await door.enter([{ files: [path] }])).toBe('graphs/policies/ops-values.yaml · open PR #18');
    const release = await door.enter([goal]);
    if (typeof release !== 'function') throw new Error(release);
    try {
      expect(await door.enter([goal])).toBe('PR #17 · running batch');
      expect(door.snapshot()({ files: [path], pr: 18 })).toBe('graphs/policies/ops-values.yaml · running batch');
      expect(await batchFileDoor(root, () => prs).enter([{ files: [path], pr: 18 }])).toBe('graphs/policies/ops-values.yaml · running batch');
    } finally { release(); }
    const again = await door.enter([goal]);
    if (typeof again !== 'function') throw new Error(again);
    again();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('land graph sends the key clash to failure before any LLM choice', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ledger-graph-'));
  try {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), '<<<<<<< ours\n=======\n>>>>>>> main\n');
    const stages = [base, base + '  new: 1\n', base + '  new: 2\n'];
    const unexpected = () => { throw new Error('unexpected port'); };
    const handlers = smartMergeHandlers(1, { repo: dir, remote: 'origin', mainBranch: 'main', landDir: dir, ...kitKnownPatterns() }, {
      resolvePr: unexpected, brain: unexpected, checks: unexpected, exec: unexpected, card: unexpected, lesson: unexpected, now: Date.now,
    }, loadSmartMergeGraphPolicy(), {
      worktree: dir, git: args => ({ status: 0, stderr: '', stdout: args[0] === 'diff' ? path + '\0' : stages[Number(args[1]![1]) - 1]! }),
      conflicted: [path], headMarkers: [], shared: [], resolutions: [], llmTries: 0, mainMoves: 0, moved: 0,
      checks: 'green', checksDetail: '', outcome: 'unstarted', intent: '', intentFrom: [], unresolved: [], ownerAsked: false, fixupTried: false,
    });
    expect(await handlers['smart-merge-known']!({} as never)).toMatchObject({
      outcome: 'fail', result: { cls: 'merge-conflict', detail: expect.stringContaining('.keys.new') },
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
