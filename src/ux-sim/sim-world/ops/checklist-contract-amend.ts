// CHECKLIST-CONTRACT-AMEND (0.4.19 P1 · 대표 12-18 08:2x «등록된 칸을 바꿀 방법») — a registered cell's goal-contract@1 is amended in
// place instead of rm → add. 12-18: a review said «the cell contract proves one direction only», and the hands re-made nine COEVO
// cells with rm → add — evidence, history, lease, land link and creation time were cut, and rm is a dangerous door.
// The scene drives the REAL entry the installed `eln release checklist set` routes to — the light leaf
// (graphs/policies/cli-lazy-import.yaml route release-set · src/cli/release-checklist-set-cli.ts) — against an isolated checklist
// and an isolated HQ lease (12-18 root cause: that leaf had no --contract, so the store-level door was unreachable):
//   C1  amending a yellow cell's contract keeps id · evidence · owner · lease row · prior history and writes one
//       «계약 개정 rev N · core/edges id diff · by · 사유» row; a done-when projected from the old contract follows the new one.
//   E1  a contract the principles-lint cell door refuses (core-edge-proof · the same function `add` runs) leaves the stored
//       contract, status and history untouched (atomic).
//   E2  amending a signed (green) cell's core reopens it to yellow — the signature judged the old contract — and without a
//       reason (blank = none) the signed cell stays the judge's door whatever rides along — a table of field combinations (r1/r1b).
//   E3  `set --contract` on a registered contract without --reason is refused before any write.
import { Command } from 'commander';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { addItem, claimItem, listChecklist, setItem, setItemIfSnapshot, setWriterIf, type ChecklistItem } from '../../../release-loop/checklist.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { registerReleaseChecklistSetCommand } from '../../../cli/release-checklist-set-cli.js';
import type { HqDeps } from '../../../hq/hq.js';
import { fileLeaseStore, serializeLease } from '../../../hq/lease.js';
import { stringify } from 'yaml';
import type { SimWorldScenario } from '../types.js';

const V = '9.9.19';
const CELL = 'SIM-CONTRACT-AMEND';
const SIGNED = 'SIM-CONTRACT-AMEND-SIGNED';
const PROOF = { kind: 'sim', ref: 'ops/CHECKLIST-CONTRACT-AMEND', status: 'exists' } as const;
const WHY = 'review: the contract proves one direction only';

const registered = (goal: string): GoalContract => ({
  contract: 'goal-contract@1', goal, sim: { device: 'ops', status: 'exists' },
  core: [{ id: 'C1', claim: 'A to B is proved', security4: 'none', proof: PROOF }],
  edges: [{ id: 'E1', case: 'B missing', expect: 'pinned', proof: PROOF }],
  universe: [{ id: 'U1', universe: 'test', event: 'A synthetic A→B event', proof: PROOF }],
});
const bothWays = (goal: string): GoalContract => {
  const base = registered(goal);
  return {
    ...base,
    core: [...base.core, { id: 'C2', claim: 'B to A is proved too', security4: 'none', proof: PROOF }],
    // the cell's own first edge stays: only `release checklist rows` changes it
    edges: [...base.edges, { ...base.edges[0]!, id: 'E2', case: 'A or B missing' }],
  };
};
/** core-edge-proof refuses this: the proof scene does not exist. */
const refused = (goal: string): GoalContract => ({ ...registered(goal), core: [{ id: 'C1', claim: 'A to B', security4: 'none', proof: { kind: 'sim', ref: 'ops/NO-SUCH-SCENE-CONTRACT-AMEND', status: 'exists' } }] });

const read = (id: string): ChecklistItem => listChecklist(V).items.find((row) => row.id === id)!;
const historyOf = (id: string) => listChecklist(V).history.filter((row) => row.id === id);

const snapshotOf = (id: string) => JSON.stringify({ item: read(id), history: historyOf(id) });
const revisions = (id: string) => historyOf(id).filter((row) => row.field === 'contract-rev')
  .map(({ from, to, by, reason }) => ({ from, to, by, reason }));

function sign(id: string): void {
  const item = read(id);
  setItemIfSnapshot(V, id, { status: 'green', evidence: `${item.evidence}\njudge signed` }, 'JUDGE-BUTLER',
    { title: item.title, status: item.status, evidence: item.evidence, contract: item.contract, doneProof: item.doneProof, doneCriterion: item.doneCriterion });
}

async function attempt(fn: () => unknown): Promise<string | null> {
  try { await fn(); return null; } catch (error) { return error instanceof Error ? error.message.split('\n')[0]! : String(error); }
}

/** The installed `release checklist set` leaf on an isolated HQ lease (this host holds it) — stderr lines are collected. */
function leafRunner(root: string, stderr: string[]) {
  const store = fileLeaseStore(join(root, 'hq', 'lease.json'), () => 100);
  store.cas(null, serializeLease({ holder: 'hq-sim', generation: 1, acquiredAt: 100, renewedAt: 100, ttlSeconds: 1500 }));
  const hq: HqDeps = {
    store, config: { hostName: 'hq-sim', standby: '' }, hostPath: join(root, 'missing-host'),
    localPath: join(root, 'hq', 'local.json'), seenPath: join(root, 'hq', 'seen-generation'), now: () => 100,
    log: (() => {}) as unknown as NonNullable<HqDeps['log']>,
  };
  let n = 0;
  return async (contract: GoalContract, reason?: string, id = CELL): Promise<void> => {
    const file = join(root, `contract-${++n}.yaml`);
    writeFileSync(file, stringify(contract));
    const cli = new Command().exitOverride();
    registerReleaseChecklistSetCommand(cli, { hq });
    const log = console.log; const err = console.error;
    console.log = () => {}; console.error = (line: unknown) => { stderr.push(String(line)); };
    try { await cli.parseAsync(['release', 'checklist', 'set', id, '--contract', file, ...(reason ? ['--reason', reason] : []), '--version', V], { from: 'user' }); }
    finally { console.log = log; console.error = err; }
  };
}

export async function contractAmendScene(configRoot: string) {
  const before = getElanousConfigDirOverride(); const beforeSource = getElanousConfigDirOverrideSource();
  const track = process.env.ELANOUS_TRACK;
  setElanousConfigDir(configRoot);
  process.env.ELANOUS_TRACK = 'OP';
  mkdirSync(configRoot, { recursive: true });
  const stderr: string[] = [];
  const leaf = leafRunner(configRoot, stderr);
  try {
    // C1 — a yellow cell with evidence, a lease (claim) and history; its done-when is the registered contract's projection.
    addItem(V, { id: CELL, title: 'Registered cell', priority: 'P1', dispatchKind: 'code', contract: registered(CELL) });
    claimItem(V, CELL, 'TC', { actor: 'OP' });
    setItem(V, CELL, { evidence: 'PR #1 landed' }, 'TC');
    setWriterIf(V, CELL, { expectedOwner: 'TC', expectedWriter: null, to: 'UX', actor: 'TC', reason: 'Verify the reverse direction' });
    const prior = read(CELL);
    const beforeNoReason = snapshotOf(CELL);
    const createdAt = historyOf(CELL)[0]?.at ?? null;
    const priorRows = historyOf(CELL).length;
    const priorHistory = JSON.stringify(historyOf(CELL));
    // E3 — no reason: refused before any write.
    const noReasonLeaf = await attempt(() => leaf(bothWays(CELL)));
    const unchangedByNoReason = snapshotOf(CELL) === beforeNoReason;
    await leaf(bothWays(CELL), WHY);
    const amended = read(CELL);
    const rows = historyOf(CELL);

    // E1 — a refused contract changes nothing.
    const snapshot = snapshotOf(CELL);
    const refusal = await attempt(() => leaf(refused(CELL), 'a broken contract'));
    const untouched = snapshotOf(CELL) === snapshot;

    // E2 — a signed cell: no reason = still the judge's door; with a reason = amended and reopened to yellow.
    addItem(V, { id: SIGNED, title: 'Signed cell', priority: 'P1', dispatchKind: 'code', contract: registered(SIGNED) });
    sign(SIGNED);
    const signedBefore = read(SIGNED).status;
    // r1 must1 · r1b must2 (목자25): ONE condition — on a signed cell a contract change without a non-empty reason is refused
    // whatever else rides in the same write. Every combination below must be refused and leave the cell and history untouched.
    const signedSnapshot = snapshotOf(SIGNED);
    const combos: [string, Parameters<typeof setItem>[2]][] = [
      ['contract', { contract: bothWays(SIGNED) }],
      ['contract+doneProof', { contract: bothWays(SIGNED), doneProof: { universe: 'test', command: 'bun test src/other.test.ts' } }],
      ['contract+status:yellow', { contract: bothWays(SIGNED), status: 'yellow' }],
      ['contract+status:red', { contract: bothWays(SIGNED), status: 'red' }],
      ['contract+owner', { contract: bothWays(SIGNED), owner: 'TC' }],
      ['contract+body', { contract: bothWays(SIGNED), body: 'other text' }],
      ['contract+blank reason', { contract: bothWays(SIGNED), reason: '   ' }],
      ['contract+status:yellow+blank reason', { contract: bothWays(SIGNED), status: 'yellow', reason: '   ' }],
      ['contract cleared', { contract: null }],
    ];
    const comboResults: Record<string, boolean> = {};
    for (const [name, patch] of combos) comboResults[name] = (await attempt(() => setItem(V, SIGNED, patch, 'OP')))?.includes('judge-butler signature') ?? false;
    const noReason = comboResults['contract'] ? 'judge-butler signature' : null;
    const signedUntouched = snapshotOf(SIGNED) === signedSnapshot;
    const statusAfterNoReason = read(SIGNED).status;
    await leaf(bothWays(SIGNED), WHY, SIGNED);
    const statusAfterAmend = read(SIGNED).status;
    // a second amendment is rev 3
    await leaf(registered(SIGNED), 'back to one direction', SIGNED);
    const signedRevisions = revisions(SIGNED);

    const observed = {
      amend: {
        id: amended.id, owner: amended.owner ?? null, evidence: amended.evidence, status: amended.status,
        cores: amended.contract?.core.map((row) => row.id) ?? [],
        createdKept: historyOf(CELL)[0]?.at === createdAt,
        priorRowsKept: priorRows > 0 && JSON.stringify(rows.slice(0, priorRows)) === priorHistory,
        leaseRowKept: rows.some((row) => row.field === 'claim' && row.to === 'TC'),
        doneCriterionFollows: amended.doneCriterion?.includes('B to A') ?? false,
        writerKept: prior.writer?.seat === 'UX' && JSON.stringify(amended.writer) === JSON.stringify(prior.writer),
        edgeCase: amended.contract?.edges.map((e) => e.case).join(' · '),
        revisions: revisions(CELL),
      },
      refused: { refused: refusal !== null && refusal.includes('NO-SUCH-SCENE'), untouched },
      noReason: { refused: noReasonLeaf?.includes('계약 개정은 사유가 필요하다') ?? false, untouched: unchangedByNoReason },
      report: { revLine: stderr.some((line) => line.includes(`${CELL} 계약 개정 rev 2`)), reopenLine: stderr.some((line) => line.startsWith(`⚠ ${SIGNED}:`) && line.includes('yellow')) },
      signed: {
        before: signedBefore, noReasonRefused: noReason?.includes('judge-butler signature') ?? false,
        combos: comboResults, untouched: signedUntouched, statusAfterNoReason, after: statusAfterAmend,
        revisions: signedRevisions, transitions: revisions(SIGNED).map(({ from, to }) => [from, to]),
      },
    };
    const expected = {
      amend: {
        id: 'SIM-CONTRACT-AMEND', owner: 'TC', evidence: 'PR #1 landed', status: 'yellow', cores: ['C1', 'C2'],
        createdKept: true, priorRowsKept: true, leaseRowKept: true, doneCriterionFollows: true,
        writerKept: true, edgeCase: 'B missing · A or B missing',
        revisions: [{ from: 1, to: 2, by: 'OP', reason: '계약 개정 rev 2 · core +C2 · edges +E2 · by OP · 사유: review: the contract proves one direction only' }],
      },
      refused: { refused: true, untouched: true },
      noReason: { refused: true, untouched: true },
      report: { revLine: true, reopenLine: true },
      signed: {
        before: 'green', noReasonRefused: true,
        combos: Object.fromEntries(combos.map(([name]) => [name, true])), untouched: true, statusAfterNoReason: 'green', after: 'yellow',
        revisions: [
          { from: 1, to: 2, by: 'OP', reason: '계약 개정 rev 2 · core +C2 · edges +E2 · 서명 무효 → yellow · by OP · 사유: review: the contract proves one direction only' },
          { from: 2, to: 3, by: 'OP', reason: '계약 개정 rev 3 · core −C2 · edges −E2 · by OP · 사유: back to one direction' },
        ],
        transitions: [[1, 2], [2, 3]],
      },
    };
    return { observed, expected };
  } finally {
    if (track === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = track;
    if (before) setElanousConfigDir(before, beforeSource); else resetElanousConfigDir();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHECKLIST-CONTRACT-AMEND',
  title: "A registered cell's contract is amended in place — id, evidence, history, lease kept · lint refusal is atomic · a signed cell reopens",
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), `contract-amend-s${ctx.seed}-`));
    try {
      const { observed, expected } = await contractAmendScene(join(root, 'config'));
      ctx.recorder.event('checklist.contract-amend', { observed });
      const keys = Object.keys(expected) as (keyof typeof expected)[];
      const wrong = keys.filter((key) => JSON.stringify(observed[key]) !== JSON.stringify(expected[key]));
      if (wrong.length) return { ok: false, reason: 'observed ≠ expected', diff: wrong.map((key) => `${key}=${JSON.stringify(observed[key])} (want ${JSON.stringify(expected[key])})`).join(' · ').slice(0, 1500) };
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
