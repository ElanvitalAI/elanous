import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { planAutoCell, type AutoCellPolicy } from '../../land-graph/auto-cell.js';
import { addItem, listChecklist, setItem } from '../../release-loop/checklist.js';
import { recordGateTimeoutOwnerCells } from '../../release-loop/gate-timeout-owner-cell.js';
import { placeCell } from '../../release-loop/placement.js';
import { dispatchChecklistAdd } from '../../skills/tools/ops-ledger.js';
import { lintPrinciples, loadPrinciplesPolicy } from './index.js';

const V = '9.9.9';
const tempDirs: string[] = [];
const prevTrack = process.env.ELANOUS_TRACK;
const prevConfigOverride = getElanousConfigDirOverride();

function setupUniverse(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  setElanousConfigDir(dir, 'programmatic');
  return dir;
}

afterEach(() => {
  resetElanousConfigDir();
  if (prevConfigOverride) setElanousConfigDir(prevConfigOverride, 'programmatic');
  if (prevTrack === undefined) delete process.env.ELANOUS_TRACK;
  else process.env.ELANOUS_TRACK = prevTrack;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('PR #40931 post-expiry Option 2: six generators carry doneProof without extending 2026-12-07 exceptions', () => {
  test('principles-lint.yaml has no cell-add exceptions and refuses all 6 writers without doneProof after 2026-12-07', () => {
    const policy = loadPrinciplesPolicy();
    expect(policy.problems).toEqual([]);
    expect(policy.exceptions.filter((e) => e.stage === 'cell-add')).toEqual([]);

    const now = new Date('2026-12-08T10:00:00.000Z');
    const generatorOrigins = ['land-graph', 'heal', 'gate-timeout', 'edge-creator'] as const;
    for (const generator of generatorOrigins) {
      const findings = lintPrinciples(
        'cell-add',
        { subject: 'cell', id: `TEST-${generator.toUpperCase()}`, origin: { by: 'generator', generator, purpose: 'work' } },
        policy,
        { now },
      );
      expect(findings.some((f) => f.rule === 'done-proof-required' && f.level === 'refuse')).toBe(true);
    }
    for (const via of ['placement', 'ops-ledger'] as const) {
      const findings = lintPrinciples(
        'cell-add',
        { subject: 'cell', id: `TEST-${via.toUpperCase()}`, origin: { by: 'hand', via } },
        policy,
        { now },
      );
      expect(findings.some((f) => f.rule === 'done-proof-required' && f.level === 'refuse')).toBe(true);
    }
  });

  test('land-graph planAutoCell attaches doneProof that passes cell-add door', () => {
    setupUniverse('proof-land-graph-');
    const autoPolicy: AutoCellPolicy = {
      scope: { excludePaths: [], excludeBranchPrefixes: [] },
      cell: { priority: 'P2', dispatchKind: 'ops', idMinLen: 4, idMaxLen: 48, titleSlugBranchPrefixes: [], maxTargetPaths: 10 },
      owner: { default: 'OP', branchPrefix: {}, bodyLineKeys: ['자리'] },
      digest: { to: 'OP' },
    };
    const plan = planAutoCell(
      { number: 40931, head: '42b028b357969c18d3644c78caeed76542e475f3', base: 'main', draft: false, state: 'MERGED', title: 'feat: land auto proof', body: '', headRef: 'feat/done-proof', author: 'dev', files: ['src/kit/principles-lint/index.ts'] },
      [],
      autoPolicy,
    );
    expect(plan.kind).toBe('register');
    if (plan.kind === 'register') {
      expect(plan.input.doneProof).toEqual({
        universe: 'ops-synthetic',
        command: 'gh pr view 40931 --json state,mergeCommit',
      });
      addItem(V, { ...plan.input, origin: { by: 'generator', generator: 'land-graph', purpose: 'work' } });
      expect(listChecklist(V).items.find((i) => i.id === plan.input.id)).toMatchObject({ disposition: 'block', doneProof: plan.input.doneProof });
    }
  });

  test('gate-timeout creates owner cell with real test doneProof', () => {
    const dir = setupUniverse('proof-gate-timeout-');
    mkdirSync(join(dir, 'release'), { recursive: true });
    writeFileSync(join(dir, 'schedules.json'), JSON.stringify([{ version: V, cut: '2026-12-10', landBy: '2026-12-10' }]));
    const commit = 'a'.repeat(40);
    const ledgerRoot = join(dir, 'ledger');
    mkdirSync(ledgerRoot, { recursive: true });

    recordGateTimeoutOwnerCells({ ledgerRoot, version: V, commit, unmeasurableIds: ['src/foo/bar.test.ts > slow test'], threshold: 2 });
    const res = recordGateTimeoutOwnerCells({ ledgerRoot, version: V, commit: 'b'.repeat(40), unmeasurableIds: ['src/foo/bar.test.ts > slow test'], threshold: 2 });
    expect(res).toHaveLength(1);
    const stored = listChecklist(V).items.find((i) => i.id === res[0]!.cellId);
    expect(stored?.doneProof).toEqual({ universe: 'test', command: 'bun test src/foo/bar.test.ts' });
  });

  test('gate-timeout owner cell for a test id with no file part still passes the cell door with a by-name proof (#43790 review)', () => {
    const dir = setupUniverse('proof-gate-timeout-noname-');
    mkdirSync(join(dir, 'release'), { recursive: true });
    writeFileSync(join(dir, 'schedules.json'), JSON.stringify([{ version: V, cut: '2026-12-10', landBy: '2026-12-10' }]));
    const ledgerRoot = join(dir, 'ledger');
    mkdirSync(ledgerRoot, { recursive: true });
    const id = " > it's slow";
    recordGateTimeoutOwnerCells({ ledgerRoot, version: V, commit: 'c'.repeat(40), unmeasurableIds: [id], threshold: 2 });
    const res = recordGateTimeoutOwnerCells({ ledgerRoot, version: V, commit: 'd'.repeat(40), unmeasurableIds: [id], threshold: 2 });
    expect(res[0]).toMatchObject({ created: true });
    const stored = listChecklist(V).items.find((i) => i.id === res[0]!.cellId);
    expect(stored?.doneProof).toEqual({ universe: 'test', command: "bun test -t ' > it'\\''s slow'" });
    expect(stored?.contract?.core[0]?.proof).toMatchObject({ kind: 'synthetic', ref: "bun test -t ' > it'\\''s slow'" });
  });

  test('gate-timeout treats a test id without « > » as a name, not a path (#43818 review)', () => {
    const dir = setupUniverse('proof-gate-timeout-bare-');
    mkdirSync(join(dir, 'release'), { recursive: true });
    writeFileSync(join(dir, 'schedules.json'), JSON.stringify([{ version: V, cut: '2026-12-10', landBy: '2026-12-10' }]));
    const ledgerRoot = join(dir, 'ledger');
    mkdirSync(ledgerRoot, { recursive: true });
    recordGateTimeoutOwnerCells({ ledgerRoot, version: V, commit: 'e'.repeat(40), unmeasurableIds: ['slow bare case'], threshold: 2 });
    const res = recordGateTimeoutOwnerCells({ ledgerRoot, version: V, commit: 'f'.repeat(40), unmeasurableIds: ['slow bare case'], threshold: 2 });
    const stored = listChecklist(V).items.find((i) => i.id === res[0]!.cellId);
    expect(stored?.doneProof).toEqual({ universe: 'test', command: "bun test -t 'slow bare case'" });
  });

  test('placement attaches explicit or default doneProof without cell-add exception', () => {
    setupUniverse('proof-placement-');
    const deps = {
      schedules: [{ version: V, cutAt: '2026-12-10T00:00:00Z', landBy: '2026-12-12T00:00:00Z', updatedAt: '2026-12-08T10:00:00Z', updatedBy: 'TEST' }],
      merged24h: 10,
      seatCap: { TC: 10 },
      checklist: listChecklist,
      now: new Date('2026-12-08T10:00:00.000Z'),
    };
    const decision = placeCell(
      {
        id: 'PLACE-PROOF-1',
        dispatchKind: 'ops',   // the doneProof path under test — a kind-less new cell is a code cell (CELL-DOOR-NO-KIND-MEANS-CODE)
        title: 'Place cell with proof',
        owner: 'TC',
        priority: 'P1',
        deadlineVersion: V,
        predecessors: [],
      },
      { ...deps, doneProof: { universe: 'test', command: 'bun test src/kit/principles-lint/generators-done-proof.test.ts' } },
    );
    expect(decision.version).toBe(V);
    expect(listChecklist(V).items.find((i) => i.id === 'PLACE-PROOF-1')?.doneProof).toEqual({
      universe: 'test',
      command: 'bun test src/kit/principles-lint/generators-done-proof.test.ts',
    });

    placeCell(
      {
        id: 'PLACE-PROOF-2',
        dispatchKind: 'ops',   // the doneProof path under test — a kind-less new cell is a code cell (CELL-DOOR-NO-KIND-MEANS-CODE)
        title: 'Place cell with default proof',
        owner: 'TC',
        priority: 'P1',
        deadlineVersion: V,
        predecessors: [],
      },
      deps,
    );
    expect(listChecklist(V).items.find((i) => i.id === 'PLACE-PROOF-2')).toMatchObject({
      disposition: 'block',
      doneProof: { universe: 'ops-synthetic', command: 'eln work who PLACE-PROOF-2' },
    });
  });

  test('ops-ledger ChecklistAdd forwards proofUniverse/proofCommand, fills fallback when omitted, and rejects partial proof', async () => {
    setupUniverse('proof-ops-ledger-');
    const fence = () => null;
    const explicit = await dispatchChecklistAdd({
      id: 'OPS-ADD-EXPLICIT',
      title: 'Explicit proof add',
      version: V,
      dispatchKind: 'ops',
      proofUniverse: 'sim',
      proofCommand: 'eln sim run supervisors/PRINCIPLES-DOOR --seeds 1..5',
    }, { fence });
    expect(explicit.ok).toBe(true);
    expect(explicit.item?.doneProof).toEqual({
      universe: 'sim',
      command: 'eln sim run supervisors/PRINCIPLES-DOOR --seeds 1..5',
    });

    const fallback = await dispatchChecklistAdd({
      id: 'OPS-ADD-FALLBACK',
      title: 'Default proof add',
      version: V,
      dispatchKind: 'ops',
    }, { fence });
    expect(fallback.ok).toBe(true);
    expect(fallback.item?.disposition).toBe('block');
    expect(fallback.item?.doneProof).toEqual({
      universe: 'ops-synthetic',
      command: 'eln work who OPS-ADD-FALLBACK',
    });

    // CELL-DOOR-NO-KIND-MEANS-CODE: no dispatchKind = a code cell — refused at add without a contract (the reason comes back to the tool)
    await expect(dispatchChecklistAdd({ id: 'OPS-ADD-NO-KIND', title: 'Kind-less add', version: V }, { fence })).rejects.toThrow(/core-edge-proof/);
    expect(listChecklist(V).items.some((i) => i.id === 'OPS-ADD-NO-KIND')).toBe(false);

    await expect(dispatchChecklistAdd({
      id: 'OPS-ADD-PARTIAL',
      title: 'Half proof should refuse',
      version: V,
      proofUniverse: 'test',
    }, { fence })).rejects.toThrow();
  });

  test('legacy cell-set distinguishes metadata/evidence updates from proof-less doneCriterion updates after 2026-12-07', () => {
    setupUniverse('proof-legacy-set-');
    addItem(V, { id: 'LEGACY-CELL', title: 'Legacy proof-less cell' });

    // Updating evidence/kind/owner does not require retroactive doneProof on an existing cell
    const updated = setItem(V, 'LEGACY-CELL', { origin: { by: 'hand', via: 'cli' }, evidence: 'existing proof-less cell update', kind: 'screen' }, 'OP');
    expect(updated.items.find((i) => i.id === 'LEGACY-CELL')?.evidence).toBe('existing proof-less cell update');
    expect(updated.items.find((i) => i.id === 'LEGACY-CELL')?.kind).toBe('screen');

    // Updating doneCriterion without doneProof after 2026-12-07 refuses cleanly
    expect(() => setItem(V, 'LEGACY-CELL', { origin: { by: 'hand', via: 'cli' }, doneCriterion: 'new criterion without proof' }, 'OP'))
      .toThrow(/done-proof-required/u);

    // Providing doneProof succeeds cleanly
    const fixed = setItem(
      V,
      'LEGACY-CELL',
      {
        origin: { by: 'hand', via: 'cli' },
        doneCriterion: 'verified criterion',
        doneProof: { universe: 'test', command: 'bun test src/kit/principles-lint/index.test.ts' },
      },
      'OP',
    );
    expect(fixed.items.find((i) => i.id === 'LEGACY-CELL')?.doneProof?.command).toBe('bun test src/kit/principles-lint/index.test.ts');
  });
});
