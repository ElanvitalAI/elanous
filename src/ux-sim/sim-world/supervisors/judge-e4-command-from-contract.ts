// SIM-WORLD supervisors · JUDGE-E4-COMMAND-FROM-CONTRACT (0.4.18 P0 · JUDGE-SIGN-MERGED-BACKLOG FU · 12-17 09:2x).
// Done-when: a yellow cell with a contract whose evidence command does not resolve (none declared · or outside the allow-list —
// `bun bin/elanous.mjs sim run … --seeds`, `-t …`) gets the command its OWN contract proves (first registered sim scene of its proof
// rows · else its test files that exist) through one door (release checklist contract-intake --e4-command · undo row first · --max);
// a cell whose scene is not registered gets nothing (stays [judge-sign-blocked]); the judge butler only reads doneProof.
//
// S: 12-17 08:54 judge-butler tick — E4 tried 1 · noCommand 40 · greens 5/h (target 10); of 213 merged-yellow 0.4.18 cells 41 had
//    no resolvable command — 8 of them because the hand spelled a registered scene as `bun bin/elanous.mjs sim run X --seeds 1..3`.
// Drives the REAL store (checklist setItems in an isolated config dir), the REAL resolver the judge butler's E4 plan uses
// (evidenceCommandResolution → parseEvidenceRunCommand ⊕ the SimKit registry), the REAL E4-tree check (evidenceTreeHas · git at the
// run's commit) and the REAL door (kit/contract-intake runE4Command).
//   C1  RED: a cell with a registered contract scene but a refused doneProof spelling → judge resolver null (= E4 noCommand)
//   C2  --e4-command dry-run: derived (registered core scene · `eln sim run <ref> --cell <id>`) · core scene absent → core test the
//       E4 tree holds · unregistered core scene → none core-proof-absent · an edge row's registered scene never stands in ·
//       a core scene unregistered is never replaced by a core test · a live declaration is left to its owner · a cell already
//       resolving → left alone
//   C3  --apply --max 1: one applied (undo row first · before = the refused proof) · one capped · GREEN: the judge resolver now
//       returns the derived command (source doneProof) · the unregistered cell still null (no invented command)
//   E1  --undo restores the cell exactly · a later hand edit is never clobbered (changed)
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { evidenceTreeHas } from '../../../cli/release-checklist-read-cli.js';
import { e4UndoPath, runE4Command } from '../../../kit/contract-intake/e4-command.js';
import * as store from '../../../release-loop/feature-store.js';
import { evidenceCommandResolution, listChecklist, setItems } from '../../../release-loop/checklist.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const V = '9.18.0';
const NOW = Date.parse('2026-12-17T09:20:00Z');
const REPO = resolve(import.meta.dir, '../../../..');
// a scene the SimKit registry holds (this world's own) · a test file the E4 tree (this checkout's commit) holds
const REGISTERED = 'supervisors/GOAL-CONTRACT-AT-REGISTRATION';
const TEST_FILE = 'src/kit/contract-intake/e4-command.test.ts';

export interface E4CommandResult {
  readonly redResolved: string | null;
  readonly dry: Record<string, string>;
  readonly applied: string[];
  readonly capped: number;
  readonly undoBefore: string | null;
  readonly greenResolved: string | null;
  readonly greenSource: string | null;
  readonly unregisteredResolved: string | null;
  readonly undone: string | null;
  readonly undoGuard: string[];
}

// a complete contract (the set door re-checks it on every write): a ref the repo does not hold yet is declared `new`
const contract = (rows: { id: string; kind: 'sim' | 'test'; ref: string; status?: 'new' }[]) => {
  const proof = (r: (typeof rows)[number]) => ({ kind: r.kind, ref: r.ref, status: r.status ?? 'exists' });
  const last = rows.find(r => r.kind === 'sim' && !r.ref.endsWith('/BUILD-SIM-DEVICE')) ?? { id: 'X', kind: 'sim' as const, ref: 'supervisors/GOAL-E4-EDGE-PROOF', status: 'new' as const };
  return {
    contract: 'goal-contract@1', goal: 'x',
    core: rows.map(r => ({ id: r.id, claim: `proof ${r.id}`, security4: 'none', proof: proof(r) })),
    edges: [{ id: 'E1', case: 'boundary', expect: 'pinned', proof: proof(last) }],
    sim: { device: 'supervisors', status: 'exists' },
    universe: [{ id: 'U1', universe: 'test', event: 'synthetic event', proof: proof(last) }],
  };
};

export function runE4CommandScene(root: string): E4CommandResult {
  const old = getElanousConfigDirOverride();
  const home = join(root, 'judge-e4-command-from-contract');
  setElanousConfigDir(home, 'programmatic');
  try {
    const at = new Date(NOW).toISOString();
    store.mutate(V, store.releasedVersion(), V + '-dev.0', (data) => {
      const cell = (id: string, extra: object) => ({ id, title: `칸 ${id}`, status: 'yellow', priority: 'P0', doneCriterion: '장면 GREEN', updatedAt: at, updatedBy: 'sim', ...extra }) as never;
      data.items.push(
        // the 0.4.18 shape: registered scene in the contract · doneProof spelled outside the allow-list
        cell('E4-SPELLED', { contract: contract([{ id: 'C0', kind: 'sim', ref: 'supervisors/BUILD-SIM-DEVICE' }, { id: 'C1', kind: 'sim', ref: REGISTERED }]), doneProof: { universe: 'sim', command: `bun bin/elanous.mjs sim run ${REGISTERED} --seeds 1..3` } }),
        cell('E4-TESTONLY', { contract: contract([{ id: 'C2', kind: 'test', ref: TEST_FILE }]) }),
        // core scene unregistered ⊕ a core test file that exists → the test never stands in (r1b must)
        cell('E4-SIMTEST', { contract: contract([{ id: 'C1', kind: 'sim', ref: 'supervisors/NOT-A-SCENE-E4', status: 'new' }, { id: 'C2', kind: 'test', ref: TEST_FILE }]) }),
        // a live declaration outside the allow-list → left to its owner
        cell('E4-LIVE', { contract: contract([{ id: 'C1', kind: 'sim', ref: REGISTERED }]), doneProof: { universe: 'live', command: 'eln fed kpi --live' } }),
        cell('E4-UNREG', { contract: contract([{ id: 'C1', kind: 'sim', ref: 'supervisors/GOAL-E4-UNREG-PROOF', status: 'new' }]), doneProof: { universe: 'sim', command: "eln sim run 'supervisors/GOAL-E4-UNREG-PROOF'" } }),
        // core scene not registered · the edge row names a registered scene → never stands in
        cell('E4-EDGEONLY', { contract: { ...contract([{ id: 'C1', kind: 'sim', ref: 'supervisors/GOAL-E4-EDGEONLY-PROOF', status: 'new' }]), edges: [{ id: 'E1', case: 'boundary', expect: 'pinned', proof: { kind: 'sim', ref: REGISTERED, status: 'exists' } }] } }),
        cell('E4-OK', { contract: contract([{ id: 'C1', kind: 'test', ref: TEST_FILE }, { id: 'C2', kind: 'sim', ref: REGISTERED }]), doneProof: { universe: 'test', command: `bun test ${TEST_FILE}` } }),
      );
      return true;
    });
    const one = (id: string) => listChecklist(V).items.find(x => x.id === id)!;
    const run = (o: { cells?: string[]; apply?: boolean; undo?: boolean; max?: number }) => runE4Command({
      version: V, items: listChecklist(V).items, stateRoot: home, actor: 'BRD', now: new Date(NOW),
      ...(o.cells ? { cells: o.cells } : {}), apply: !!o.apply, undo: !!o.undo, max: o.max ?? 30,
      exists: evidenceTreeHas(REPO),
      read: id => one(id),
      set: (id, patch) => { setItems(V, [id], { ...patch, reason: 'sim' } as Parameters<typeof setItems>[2], 'BRD'); },
    });
    const redResolved = evidenceCommandResolution(one('E4-SPELLED')).command;
    const dryOut = run({});
    const dry = Object.fromEntries(dryOut.rows.map(r => [r.id, r.outcome === 'derived' ? `derived ${r.command}` : r.outcome === 'none' ? `none ${r.reason}` : r.outcome]));
    const a = run({ cells: ['E4-SPELLED', 'E4-TESTONLY', 'E4-UNREG'], apply: true, max: 1 });
    const undoRows = readFileSync(e4UndoPath(home), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { cell: string; before: { command: string } | null });
    const green = evidenceCommandResolution(one('E4-SPELLED'));
    const unregisteredResolved = evidenceCommandResolution(one('E4-UNREG')).command;
    run({ cells: ['E4-SPELLED'], undo: true });
    const undone = one('E4-SPELLED').doneProof?.command ?? null;
    // a hand edits the written proof afterwards → the undo leaves it alone
    run({ cells: ['E4-TESTONLY'], apply: true });
    setItems(V, ['E4-TESTONLY'], { doneProof: { universe: 'test', command: `bun test ${TEST_FILE} src/kit/contract-intake/contract-intake-cli.test.ts` }, reason: 'sim hand edit' } as Parameters<typeof setItems>[2], 'OP');
    const guard = run({ cells: ['E4-TESTONLY'], undo: true });
    return {
      redResolved, dry, applied: a.applied, capped: a.capped,
      undoBefore: undoRows.find(r => r.cell === 'E4-SPELLED')?.before?.command ?? null,
      greenResolved: green.command, greenSource: green.source, unregisteredResolved, undone, undoGuard: guard.changed ?? [],
    };
  } finally {
    if (old) setElanousConfigDir(old, 'programmatic'); else resetElanousConfigDir();
  }
}

export const EXPECTED: E4CommandResult = {
  redResolved: null,
  dry: {
    'E4-SPELLED': `derived eln sim run ${REGISTERED} --cell E4-SPELLED`,
    'E4-TESTONLY': `derived bun test ${TEST_FILE}`,
    'E4-SIMTEST': 'none core-proof-absent: core scene not registered supervisors/NOT-A-SCENE-E4',
    'E4-LIVE': 'none declared universe live — left to its owner',
    'E4-UNREG': 'none core-proof-absent: core scene not registered supervisors/GOAL-E4-UNREG-PROOF',
    'E4-EDGEONLY': 'none core-proof-absent: core scene not registered supervisors/GOAL-E4-EDGEONLY-PROOF',
    'E4-OK': 'has-command',
  },
  applied: ['E4-SPELLED'],
  capped: 1,
  undoBefore: `bun bin/elanous.mjs sim run ${REGISTERED} --seeds 1..3`,
  greenResolved: `eln sim run ${REGISTERED} --cell E4-SPELLED`,
  greenSource: 'doneProof',
  unregisteredResolved: null,
  undone: `bun bin/elanous.mjs sim run ${REGISTERED} --seeds 1..3`,
  undoGuard: ['E4-TESTONLY'],
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-E4-COMMAND-FROM-CONTRACT',
  title: 'A contracted yellow cell whose evidence command does not resolve gets the command its own contract proves (registered scene · existing tests) through one reversible door · unregistered scenes get nothing',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const got = runE4CommandScene(ctx.universeRoot);
    ctx.recorder.event('judge-e4-command-from-contract', { ...got });
    return JSON.stringify(got) === JSON.stringify(EXPECTED)
      ? { ok: true }
      : { ok: false, reason: 'judge e4 command from contract', diff: `expected ${JSON.stringify(EXPECTED)} got ${JSON.stringify(got)}` };
  },
}];
