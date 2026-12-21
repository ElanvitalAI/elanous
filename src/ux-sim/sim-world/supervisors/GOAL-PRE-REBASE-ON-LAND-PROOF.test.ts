import { fileQueueStore } from '../../../land-graph/train/queue.js';
import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { loadRepairPolicy, repairPr, readRepairRows } from '../../../kit/smart-merge/repair-lane.js';
import { appendLedger, type PrInfo } from '../../../land-graph/land-graph.js';
import { repairRun, type RepairRunDeps } from '../../../land-graph/repair-run.js';
import { readOutOfTrainPolicy, runOutOfTrainMergeDetect } from '../../../loop-agent/v3/out-of-train-merge-door.js';

const at = '2026-12-21T10:00:00Z';
const now = new Date('2026-12-21T10:05:00Z');
const policy = loadRepairPolicy()!;
const pr = (number: number, head: string, files = ['f.ts']): PrInfo => ({
  number, head, headRef: 'peer-' + number, files, title: '', author: '', base: 'main', draft: false, state: 'OPEN',
});

test('GOAL-PRE-REBASE-ON-LAND-PROOF · A lands, B and C contain main, D stays unchanged', async () => {
  const w = new GitWorld({ 'f.ts': 'first\nanchor\nlast\n' });
  try {
    const a = w.onBranch('A', { 'f.ts': 'A\nanchor\nlast\n' }, 'A', 'main');
    const peers = [2,3].map(n => pr(n, w.onBranch('peer-' + n, { 'f.ts': 'first\nanchor\n' + n + '\n' }, 'peer', 'main')));
    const d = pr(4, w.onBranch('peer-4', { 'd.ts': 'D' }, 'D', 'main'), ['d.ts']);
    const main = w.squashLand('A');
    appendLedger(w.root, { at, pr: 1, head: a, event: 'landed', mode: 'live', synthetic: true, landedFiles: w.changed(main + '^', main) });
    const tick = () => repairRun({ stateRoot: w.root, now, synthetic: true, policy, incident: null, prs: [...peers, d],
      post() {}, behind: () => 1, repair: t => repairPr({ repo: w.land, pr: t.pr, head: t.head, branch: t.branch,
        lockDir: w.lockDir, stillOpen: () => true, handBusyCheck: () => null }, policy, {
        exec: () => ({ ok: false, out: 'unexpected' }), focused: () => ({ ok: true, why: '' }),
      }) });
    const result = await tick();
    expect(result.outcomes.map(o => [o.pr, o.result])).toEqual([[2, 'repaired'], [3, 'repaired']]);
    for (const p of peers) {
      p.head = w.remoteHead(p.headRef!);
      expect(w.show(p.head, 'f.ts')).toBe('A\nanchor\n' + p.number);
      expect(w.l(['merge-base', main, p.head])).toBe(main);
    }
    expect(w.remoteHead('peer-4')).toBe(d.head);
    expect(result.board.preRebase).toEqual({ samples: 2, p50Minutes: 5 });
    expect((await tick()).targets).toEqual([]);
  } finally { w.dispose(); }
});

test('force land wakes before grace expires · cap, map, capsule and repair handoff', async () => {
  const w = new GitWorld();
  try {
    mkdirSync(join(w.root, 'land-graph'));
    writeFileSync(join(w.root, 'land-graph/ledger.jsonl'), '');
    const sha = 'a'.repeat(40);
    runOutOfTrainMergeDetect(readOutOfTrainPolicy().policy!.carrier, {
      stateRoot: w.root, home: w.root, post: () => false,
      git: args => ({ ok: true, lines: args[0] === 'rev-parse' ? [sha] : args[0] === 'diff' ? ['f.ts', 'g.ts'] :
        [sha + '\t' + Date.parse(at)/1000 + '\tchange (#1)'] }),
    }, now);
    const prs = [2,3,4,5,6].map(n => pr(n, String(n).repeat(40), []));
    const calls: number[] = [];
    const deps: RepairRunDeps = { stateRoot: w.root, now, policy, incident: null, prs, post() {}, behind: () => 1,
      overlap: () => prs.map(p => ({ pr: p.number, head: p.head, stage: 'pr-opened', files: ['f.ts','g.ts'] })),
      repair: t => ({ ...t, result: t.pr === 2 ? 'rework' : 'up-to-date', why: 'deterministic' }),
      capsule: async t => { calls.push(t.pr); return { ...t, result: 'rework', why: 'semantic conflict' }; } };
    expect((await repairRun(deps)).targets.map(t => t.pr)).toEqual([2,3,4,5]);
    expect(calls).toEqual([2]);
    expect(readRepairRows(w.root).find(r => r.pr === 2)?.preRebase?.source).toBe(1);
    expect((await repairRun(deps)).targets.map(t => t.pr)).toEqual([6]);
  } finally { w.dispose(); }
});

test('ready disjoint peers share the train and stay off the repair lane on replay', async () => {
  const w = new GitWorld();
  try {
    const queue = fileQueueStore(join(w.root, 'queue'));
    const prs = [pr(2, 'b'.repeat(40)), pr(3, 'c'.repeat(40), ['g.ts'])];
    appendLedger(w.root, { at, pr: 1, head: 'a'.repeat(40), event: 'landed', mode: 'live', synthetic: true, landedFiles: ['f.ts','g.ts'] });
    const tick = () => repairRun({ stateRoot: w.root, now, policy, incident: null, prs, queue, synthetic: true,
      post() {}, behind: () => 1, classify: () => ({ cls: 'mechanical', why: 'clean' }),
      overlap: () => prs.map(p => ({ pr: p.number, head: p.head, stage: 'ready', files: p.files })),
      repair: () => { throw Error('unexpected individual repair'); } });
    expect((await tick()).targets).toEqual([]);
    expect((await tick()).targets).toEqual([]);
    expect(queue.read().map(p => p.pr)).toEqual([2,3]);
  } finally { w.dispose(); }
});

test('no remote room leaves a retry and allows the next file batch to run', async () => {
  const w = new GitWorld();
  try {
    appendLedger(w.root, { at, pr: 1, head: 'a'.repeat(40), event: 'landed', mode: 'live', synthetic: true, landedFiles: ['f.ts','g.ts'] });
    const tick = () => repairRun({ stateRoot: w.root, now, policy: { ...policy, perTickMax: 1 }, incident: null,
      prs: [pr(2, 'b'.repeat(40)), pr(3, 'c'.repeat(40), ['g.ts'])], synthetic: true, post() {}, behind: () => 1,
      repair: t => ({ ...t, result: t.pr === 2 ? 'transient' : 'up-to-date', why: 'room probe' }) });
    expect((await tick()).targets.map(t => t.pr)).toEqual([2]);
    expect((await tick()).targets.map(t => t.pr)).toEqual([3]);
    expect((await tick()).targets.map(t => t.pr)).toEqual([2]);
  } finally { w.dispose(); }
});
