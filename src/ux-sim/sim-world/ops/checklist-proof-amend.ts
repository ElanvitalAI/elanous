// CHECKLIST-PROOF-AMEND (0.4.17 P1) — one door amends a registered cell's proof command and contract, and an evidence
// command that spans two packages runs once per package.
// 12-16 OP: a contract claim added after registration never reached the stored copy. Atelier supervisor 11: four landed
// cells store an evidence command spanning two packages, and the only correction was remove-and-add, which loses history.
// The scene drives the REAL doors against an isolated checklist store and a fake repo under ctx.universeRoot:
//   C1  `set` with a proof command and a contract replaces both; the history rows keep the old value and name who and why.
//   E1  amending a green cell's proof reopens it to yellow until the judge signs again.
//   C2  `evidence run` of a command spanning the repo root and apps/desktop executes one run per package and passes
//       only when every part exits 0.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { addItem, listChecklist, setItem, setItemIfSnapshot, type ChecklistItem } from '../../../release-loop/checklist.js';
import { runChecklistEvidence, type ChecklistEvidenceRunDeps } from '../../../cli/release-checklist-read-cli.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import type { SimWorldScenario } from '../types.js';

const V = '9.9.17';
const CELL = 'SIM-PROOF-AMEND';
const OLD_COMMAND = 'bun test src/old.test.ts apps/desktop/src/old.test.ts';
const NEW_COMMAND = 'bun test src/new.test.ts';
const WHY = 'the stored command spans two packages';
const ROOT_TEST = 'src/root.test.ts';
const DESKTOP_TEST = 'apps/desktop/src/main.test.ts';
const SPANNING = `bun test ${ROOT_TEST} ${DESKTOP_TEST}`;

const PROOF = { kind: 'sim', ref: 'ops/CHECKLIST-PROOF-AMEND', status: 'exists' } as const;
const storedContract = (): GoalContract => ({
  contract: 'goal-contract@1', goal: 'CHECKLIST-PROOF-AMEND', sim: { device: 'ops', status: 'exists' },
  core: [{ id: 'C1', claim: 'The claim written at registration', security4: 'none', proof: PROOF }],
  edges: [{ id: 'E1', case: 'Amending a green cell reopens it', expect: 'pinned', proof: PROOF }],
  universe: [{ id: 'U1', universe: 'test', event: 'A two-package evidence command runs once per package', proof: PROOF }],
});

function sign(item: ChecklistItem): void {
  setItemIfSnapshot(V, item.id, { status: 'green', evidence: 'judge signed' }, 'JUDGE-BUTLER',
    { title: item.title, status: item.status, evidence: item.evidence, contract: item.contract, doneProof: item.doneProof, doneCriterion: item.doneCriterion });
}

/** A fake repo: the root and apps/desktop each carry their own package.json, so the package walk has two owners. */
function fakeRepo(root: string): void {
  for (const path of ['package.json', `apps/desktop/package.json`, ROOT_TEST, DESKTOP_TEST]) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), path.endsWith('.json') ? '{}' : '');
  }
}

export function proofAmendScene(configRoot: string, repoRoot: string) {
  const before = getElanousConfigDirOverride(); const beforeSource = getElanousConfigDirOverrideSource();
  const track = process.env.ELANOUS_TRACK;
  setElanousConfigDir(configRoot);
  process.env.ELANOUS_TRACK = 'OP';
  try {
    const stored = storedContract();
    addItem(V, { id: CELL, title: 'Registered cell', owner: 'OP', priority: 'P1', dispatchKind: 'code',
      doneCriterion: 'Registered criterion', doneProof: { universe: 'test', command: OLD_COMMAND }, contract: stored });
    sign(listChecklist(V).items.find((row) => row.id === CELL)!);

    // C1: one door replaces the stored proof command and the stored contract; the old values stay in history.
    const added: GoalContract = { ...stored, core: [...stored.core, { id: 'C2', claim: 'A claim added after registration', security4: 'none', proof: PROOF }] };
    setItem(V, CELL, { status: 'yellow' }, 'OP');
    setItem(V, CELL, { contract: added, reason: 'a claim added after registration' }, 'OP');
    sign(listChecklist(V).items.find((row) => row.id === CELL)!);
    setItem(V, CELL, { doneProof: { universe: 'test', command: NEW_COMMAND }, reason: WHY }, 'OP');
    const board = listChecklist(V);
    const item = board.items.find((row) => row.id === CELL)!;
    const proofRow = board.history.filter((row) => row.id === CELL && row.field === 'doneProof').at(-1)!;
    const contractRow = board.history.filter((row) => row.id === CELL && row.field === 'contract').at(-1)!;

    // C2: the real evidence run over a command spanning the root and apps/desktop — one execute per package.
    fakeRepo(repoRoot);
    const spanCell: ChecklistItem = { ...item, doneProof: { universe: 'test', command: SPANNING } };
    const executed: { argv: readonly string[]; cwd: string }[] = [];
    const depsFor = (rootRc: number): ChecklistEvidenceRunDeps => ({
      hqWriteAllowed: () => true,
      readItem: () => spanCell,
      localHost: () => 'sim-hq',
      execute: (argv, cwd) => { executed.push({ argv, cwd }); return { status: cwd === repoRoot ? rootRc : 0 }; },
      log: () => {},
      appendEvidence: () => {},
      now: () => new Date('2026-12-16T00:00:00.000Z'),
      runId: () => 'sim-proof-amend-run',
      cwd: repoRoot,
      registryHosts: () => [],
      headSha: () => null,
      dispatch: () => ({ kind: 'unreachable', reason: 'sim has no test host' }),
      logDispatch: () => {},
      remoteEventObserved: () => false,
      localTreeRunsTests: () => true,
    });
    const passed = runChecklistEvidence(V, CELL, depsFor(0));
    const passedRuns = executed.splice(0);
    const failed = runChecklistEvidence(V, CELL, depsFor(1));

    const observed = {
      proof: item.doneProof,
      contractCores: item.contract?.core.map((row) => row.id) ?? [],
      status: item.status,
      proofHistory: { from: (proofRow.from as { command?: string }).command ?? null, to: (proofRow.to as { command?: string }).command ?? null, by: proofRow.by, reason: proofRow.reason ?? null },
      contractHistory: { from: (contractRow.from as GoalContract).core.map((row) => row.id), to: (contractRow.to as GoalContract).core.map((row) => row.id), by: contractRow.by, reason: contractRow.reason ?? null },
      passed: { rc: passed.rc, parts: passed.parts ?? [], runs: passedRuns.map((row) => ({ argv: [...row.argv], cwd: row.cwd === repoRoot ? 'root' : 'apps/desktop' })) },
      failed: { rc: failed.rc, parts: failed.parts ?? [], ran: executed.length },
    };
    const expected = {
      proof: { universe: 'test', command: NEW_COMMAND },
      contractCores: ['C1', 'C2'],
      status: 'yellow',
      proofHistory: { from: OLD_COMMAND, to: NEW_COMMAND, by: 'OP', reason: WHY },
      contractHistory: { from: ['C1'], to: ['C1', 'C2'], by: 'OP', reason: 'a claim added after registration' },
      passed: {
        rc: 0,
        parts: [{ rc: 0 }, { cwd: 'apps/desktop', rc: 0 }],
        runs: [
          { argv: ['bun', 'test', `./${ROOT_TEST}`], cwd: 'root' },
          { argv: ['bun', 'test', './src/main.test.ts'], cwd: 'apps/desktop' },
        ],
      },
      failed: { rc: 1, parts: [{ rc: 1 }, { cwd: 'apps/desktop', rc: 0 }], ran: 2 },
    };
    return { observed, expected };
  } finally {
    if (track === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = track;
    if (before) setElanousConfigDir(before, beforeSource); else resetElanousConfigDir();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHECKLIST-PROOF-AMEND',
  title: "A registered cell's proof command and contract are amended through one door, and a two-package evidence command runs once per package",
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), `proof-amend-s${ctx.seed}-`));
    try {
      const { observed, expected } = proofAmendScene(join(root, 'config'), join(root, 'repo'));
      ctx.recorder.event('checklist.proof-amend', { observed });
      const keys = Object.keys(expected) as (keyof typeof expected)[];
      const wrong = keys.filter((key) => JSON.stringify(observed[key]) !== JSON.stringify(expected[key]));
      if (wrong.length) return { ok: false, reason: 'observed ≠ expected', diff: wrong.map((key) => `${key}=${JSON.stringify(observed[key])} (want ${JSON.stringify(expected[key])})`).join(' · ').slice(0, 1500) };
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
