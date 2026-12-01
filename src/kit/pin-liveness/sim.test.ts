// PIN-LIVENESS-ONE — sim world (판정식): 8 pin kinds through ONE kit (judge · executor) — overlap map node · draft PR · work
// block · cell lease · registry row · worktree · branch · special ref. Real git in a temp repository for the git kinds; an
// in-memory board for the rest. Each kind gets an abandoned pin (A) and a resuming pin (R); faults are injected on the way:
// evidence read failure · archive write failure · resume racing the expiry · a crash between archive and removal.
// Every observation is printed as one `PIN-SIM {json}` line (the raw output) — expectations are literals (rule 11).
//
// run: bun test src/kit/pin-liveness/sim.test.ts
import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { judgePin, parseLivenessPolicy, ruleOf, type PinSpec, type PinVerdict } from './index.js';
import { dirFence, disposePin, fileJournal, needsDispose, SimCrash, unevidencedPins, unfinished, type DisposePort, type DisposeResult, type ExecPlan } from './dispose.js';
import { archiveRefOf, readRefFacts, readWorktreeFacts, realGit, refPort, worktreePort, type GitRefFacts, type GitRunner, type GitWorktreeFacts, type PrFacts, type WorktreeOwnerFacts } from './git.js';
import { cellLeaseSpec, draftPrSpec, planCellLease, planDraftPr, planRegistryRow, planWorkBlock, registryRowSpec, workBlockSpec, type CellLeaseFacts, type DraftPrFacts, type RegistryRowFacts, type WorkBlockFacts } from './kinds.js';
import { nodeSpec, type FeatureNode } from '../feature-overlap/index.js';

const out = (event: string, data: Record<string, unknown>): void => console.log(`PIN-SIM ${JSON.stringify({ event, ...data })}`);

// one rule shape per kind, small numbers so the sim runs in minutes of sim time (literals · not the shipped policy)
const POLICY = parseLivenessPolicy(`schema: pin-liveness-policy/1
kinds:
  overlap.wip:  { grace_min: 60, half_life_min: 60, suspect_below: 0.25, unknown_weight: 0.5 }
  draft-pr:     { grace_min: 60, half_life_min: 60, suspect_below: 0.25, unknown_weight: 1 }
  work-block:   { grace_min: 45, half_life_min: 45, suspect_below: 0.25, unknown_weight: 1, expire_min: 90 }
  cell-lease:   { grace_min: 45, half_life_min: 45, suspect_below: 0.25, unknown_weight: 1, expire_min: 45 }
  registry-row: { grace_min: 60, half_life_min: 60, suspect_below: 0.25, unknown_weight: 1, expire_min: 360, expire_strict: true }
  worktree:     { grace_min: 60, half_life_min: 60, suspect_below: 0.25, unknown_weight: 1 }
  branch:       { grace_min: 60, half_life_min: 60, suspect_below: 0.25, unknown_weight: 1 }
  ref:          { grace_min: 60, half_life_min: 60, suspect_below: 0.25, unknown_weight: 1 }
`);
const MIN = 60_000;
const T0 = Math.floor(Date.now() / 1000) * 1000; // sim clock starts at the wall clock: git mtimes are real
const T_MID = T0 + 100 * MIN; // decaying
const T1 = T0 + 600 * MIN;    // abandoned pins are long past every rule
const ROOT = mkdtempSync(join(tmpdir(), 'pin-sim-'));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

// ── real git world ──────────────────────────────────────────────────────────────────────────────────────────────────

const REPO = join(ROOT, 'repo'); const WTS = join(ROOT, 'wts');
const dated = (ms: number): Record<string, string> => { const d = `${Math.floor(ms / 1000)} +0000`; return { GIT_AUTHOR_DATE: d, GIT_COMMITTER_DATE: d, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid' }; };
const sh = (cwd: string, args: string[], env: Record<string, string> = dated(T0 - 10 * MIN)): string => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return String(r.stdout).trim();
};
const commit = (cwd: string, file: string, body: string, atMs = T0 - 10 * MIN): string => { writeFileSync(join(cwd, file), body); sh(cwd, ['add', '-A'], dated(atMs)); sh(cwd, ['commit', '-qm', file], dated(atMs)); return sh(cwd, ['rev-parse', 'HEAD']); };

mkdirSync(REPO, { recursive: true }); mkdirSync(WTS);
sh(REPO, ['init', '-q', '-b', 'main']); commit(REPO, 'README', 'main\n');
// branches: B-landed (0 own commits, in main) · B-own (2 own commits · unpushed) · B-arch-fail (own commit · archive write fails)
//           B-out (checked out in worktree W-A · freed when W-A is removed) · B-R (resumes)
sh(REPO, ['branch', 'b-landed']);
for (const b of ['b-own', 'b-arch-fail', 'b-r']) { sh(REPO, ['checkout', '-qb', b, 'main']); commit(REPO, `${b}.txt`, `${b} 1\n`); if (b === 'b-own') commit(REPO, `${b}.txt`, `${b} 2\n`); }
const ownOid = sh(REPO, ['rev-parse', 'refs/heads/b-own']);
sh(REPO, ['checkout', '-q', 'main']);
// special ref named by a draft PR (refs/train-manager/pr/7) with one own commit
sh(REPO, ['checkout', '-qb', 'tmp-pr7', 'main']); const pr7Oid = commit(REPO, 'pr7.txt', 'pr7\n'); sh(REPO, ['checkout', '-q', 'main']);
sh(REPO, ['update-ref', 'refs/train-manager/pr/7', pr7Oid]); sh(REPO, ['branch', '-D', 'tmp-pr7']);
// worktrees: W-A (dirty + untracked + 1 unpushed · branch b-out) · W-CRASH (dirty · crashes between archive and removal) · W-R (resumes)
const W_A = join(WTS, 'w-a'); const W_CRASH = join(WTS, 'w-crash'); const W_R = join(WTS, 'w-r');
sh(REPO, ['worktree', 'add', '-q', '-b', 'b-out', W_A, 'main']); commit(W_A, 'wa.txt', 'committed\n');
writeFileSync(join(W_A, 'wa.txt'), 'edited, not committed\n'); writeFileSync(join(W_A, 'untracked.txt'), 'only here\n');
sh(REPO, ['worktree', 'add', '-q', '-b', 'b-crash', W_CRASH, 'main']); writeFileSync(join(W_CRASH, 'c.txt'), 'crash work\n');
sh(REPO, ['worktree', 'add', '-q', '-b', 'b-wr', W_R, 'main']);

const GIT_DIR = join(REPO, '.git');
const faults = { archiveFail: new Set<string>(), readFail: new Set<string>() };
const baseGit = realGit(GIT_DIR);
/** The world's git with fault injection: an archive write naming a faulted ref fails like a full disk would. */
const git: GitRunner = (args, opts) => {
  if (args[0] === 'update-ref' && opts?.input && [...faults.archiveFail].some((f) => opts.input!.includes(`create refs/pin-archive/`) && opts.input!.includes(f)))
    return { ok: false, out: '', err: 'fatal: sim: cannot write archive ref (injected)' };
  return baseGit(args, opts);
};

// owner tabs / PRs (what gh and the tab ledger would say)
const tabs = new Map<string, number | null>([[W_A, T0], [W_CRASH, T0], [W_R, T0]]);
const prs = new Map<string, PrFacts>([['refs/train-manager/pr/7', { openPrUpdatedMs: T0, prClosed: false }]]);
const ownerOf = (path: string): WorktreeOwnerFacts => { if (faults.readFail.has(path)) throw new Error('sim: tab ledger unreadable (injected)'); return { owner: 'SIM-H-01', ownerTabAtMs: tabs.get(path) ?? null, openPrUpdatedMs: null, released: false }; };
const prOf = (full: string): PrFacts => { if (faults.readFail.has(full)) throw new Error('sim: gh unreadable (injected)'); return prs.get(full) ?? { openPrUpdatedMs: null, prClosed: false }; };

// ── in-memory world (board · PRs · registry · overlap map) ──────────────────────────────────────────────────────────

const doors: Array<{ door: string; id: string }> = [];
interface Mem<T> { items: Map<string, T>; spec: PinSpec<T>; plan: (t: T, v: PinVerdict) => ExecPlan & { door: string } }
function memPort<T>(m: Mem<T>, end: (t: T) => T): DisposePort<T, ExecPlan & { door: string }> {
  return {
    spec: m.spec,
    recheck: (t) => { const id = m.spec.id(t); if (faults.readFail.has(id)) throw new Error('sim: ledger unreadable (injected)'); const now = m.items.get(id); if (!now) throw new Error('gone'); return now; },
    plan: m.plan,
    dispose: (t, p) => { const id = m.spec.id(t); doors.push({ door: p.door, id }); m.items.set(id, end(t)); return { door: p.door }; },
  };
}
const by = <T>(spec: PinSpec<T>, list: T[]): Map<string, T> => new Map(list.map((t) => [spec.id(t), t]));

const overlap: Mem<FeatureNode> = {
  spec: nodeSpec,
  items: by(nodeSpec, [
    { id: 'cell:SIM-A', stage: 'wip', files: ['a.ts'], evidence: [{ source: 'diff', atMs: T0 }] },
    { id: 'cell:SIM-R', stage: 'wip', files: ['r.ts'], evidence: [{ source: 'diff', atMs: T0 }] },
  ]),
  plan: (n, v) => ({ id: v.id, door: 'overlap-fade', destructive: false, why: `node faded · ${v.basis}` }),
};
const drafts: Mem<DraftPrFacts> = {
  spec: draftPrSpec,
  items: by(draftPrSpec, [7, 8, 9].map((n) => ({ number: n, updatedMs: T0, headCommitMs: T0, claimActivityMs: T0, merged: false, closed: false, ready: false }))),
  plan: (p, v) => planDraftPr(p, v),
};
const blocks: Mem<WorkBlockFacts> = {
  spec: workBlockSpec,
  items: by(workBlockSpec, [{ cell: 'SIM-A', on: 'SIM-TC', blockedMs: T0, answered: false, ownerTouchMs: null }, { cell: 'SIM-R', on: 'SIM-TC', blockedMs: T0, answered: false, ownerTouchMs: null }]),
  plan: (b, v) => planWorkBlock(b, v),
};
const leases: Mem<CellLeaseFacts> = {
  spec: cellLeaseSpec,
  items: by(cellLeaseSpec, ['SIM-A', 'SIM-R', 'SIM-RACE'].map((c) => ({ cell: c, seat: 'SIM-H-02', claimMs: T0, cellChangeMs: null, activityMs: null, prUpdatedMs: null, closed: false }))),
  plan: (l, v) => planCellLease(l, v),
};
const rows: Mem<RegistryRowFacts> = {
  spec: registryRowSpec,
  items: by(registryRowSpec, [{ seat: 'SIM-H-03', lastSeenMs: T0, retired: false }, { seat: 'SIM-H-04', lastSeenMs: T0, retired: false }, { seat: 'SIM-H-05', lastSeenMs: null, retired: false }]),
  plan: (r, v) => planRegistryRow(r, v),
};

// ── one place that lists every pin of the world, read fresh ─────────────────────────────────────────────────────────

const gitRefs = ['refs/heads/b-landed', 'refs/heads/b-own', 'refs/heads/b-arch-fail', 'refs/heads/b-out', 'refs/heads/b-r', 'refs/train-manager/pr/7'];
const exists = (full: string): boolean => git(['rev-parse', '--verify', '--quiet', full]).ok;
type Entry = { port: DisposePort<unknown, ExecPlan>; item: unknown; kind: string };
const P = <T, Q extends ExecPlan>(port: DisposePort<T, Q>): DisposePort<unknown, ExecPlan> => port as unknown as DisposePort<unknown, ExecPlan>;
const portOverlap = P(memPort(overlap, (n) => ({ ...n, ended: 'faded' })));
const portDraft = P(memPort(drafts, (p) => ({ ...p, closed: true })));
const portBlock = P(memPort(blocks, (b) => ({ ...b, answered: true })));
const portLease = P(memPort(leases, (l) => ({ ...l, closed: true })));
const portRow = P(memPort(rows, (r) => ({ ...r, retired: true })));
const portWt = P(worktreePort(git, ownerOf));
const portRef = P(refPort(git, 'refs/heads/main', prOf));

function world(): Entry[] {
  const e: Entry[] = [];
  const mem = <T>(m: Mem<T>, port: DisposePort<unknown, ExecPlan>): void => { for (const t of m.items.values()) e.push({ port, item: t, kind: m.spec.kind(t) }); };
  mem(overlap, portOverlap); mem(drafts, portDraft); mem(blocks, portBlock); mem(leases, portLease); mem(rows, portRow);
  for (const w of [W_A, W_CRASH, W_R]) if (existsSync(w)) {
    try { e.push({ port: portWt, item: readWorktreeFacts(git, w, ownerOf(w)), kind: 'worktree' }); }
    catch { e.push({ port: portWt, item: { path: w, unreadable: true }, kind: 'worktree' }); }
  }
  for (const r of gitRefs) if (exists(r)) {
    try { e.push({ port: portRef, item: readRefFacts(git, r, 'refs/heads/main', prOf(r)), kind: r.startsWith('refs/heads/') ? 'branch' : 'ref' }); }
    catch { e.push({ port: portRef, item: { ref: r, full: r, kind: 'ref', unreadable: true }, kind: 'ref' }); }
  }
  return e;
}
const judge = (x: Entry, now: number): PinVerdict => {
  if ((x.item as { unreadable?: boolean }).unreadable) { const id = x.port.spec.id(x.item); return { kind: x.kind, id, state: 'unknown', weight: 1, idleMin: null, basis: 'evidence unreadable' }; }
  return judgePin(x.item, x.port.spec, POLICY, now);
};
const census = (now: number, label: string): PinVerdict[] => {
  const vs = world().map((x) => judge(x, now));
  out('census', { label, at: new Date(now).toISOString(), pins: vs.map((v) => ({ kind: v.kind, id: v.id, state: v.state, weight: Number(v.weight.toFixed(3)), idleMin: v.idleMin === null ? null : Math.round(v.idleMin), basis: v.basis })) });
  return vs;
};
const kpi = (now: number, label: string): { suspect: number; unknown: number } => { const k = unevidencedPins(census(now, label)); out('kpi', { label, unevidencedPins: k.suspect, unknownPins: k.unknown }); return k; };

const deadPid = (): number => { const r = spawnSync('true'); return r.pid!; };
const FENCE = join(ROOT, 'fence'); const JOURNAL = fileJournal(join(ROOT, 'journal.jsonl'));
/** One disposal round: every suspect of the world through the executor under its kind's rule. */
function round(now: number, approve: boolean, label: string, opts: { fence?: ReturnType<typeof dirFence>; only?: (id: string) => boolean } = {}): DisposeResult[] {
  const results: DisposeResult[] = [];
  for (const x of world()) {
    const v = judge(x, now);
    if (!needsDispose(v, x.port) || (opts.only && !opts.only(v.id))) continue;
    const r = disposePin(x.item, x.port, { rule: ruleOf(POLICY, x.kind), nowMs: now, fence: opts.fence ?? dirFence(FENCE), journal: JOURNAL, approve: () => approve });
    results.push(r);
    out('dispose', { round: label, kind: x.kind, id: r.id, outcome: r.outcome, archived: r.archived, why: r.why });
  }
  return results;
}
const outcome = (rs: DisposeResult[], id: string): string | undefined => rs.find((r) => r.id === id)?.outcome;

// ── the scenario ────────────────────────────────────────────────────────────────────────────────────────────────────

describe('PIN-LIVENESS-ONE sim world — 8 kinds · one kit', () => {
  out('run', { command: 'bun test src/kit/pin-liveness/sim.test.ts', host: hostname(), t0: new Date(T0).toISOString() });

  test('t0: every pin is live · t+100 min: the idle ones decay (and the deadline kinds have their own boundary)', () => {
    const v0 = census(T0, 't0');
    expect(new Set(v0.map((v) => v.kind))).toEqual(new Set(['overlap.wip', 'draft-pr', 'work-block', 'cell-lease', 'registry-row', 'worktree', 'branch', 'ref']));
    expect(v0.filter((v) => v.state !== 'live').map((v) => `${v.id}:${v.state}`)).toEqual(['registry-row:SIM-H-05:unknown', 'branch:b-landed:ended']);
    const mid = new Map(census(T_MID, 't+100').map((v) => [v.id, v]));
    expect(mid.get('cell:SIM-A')!.state).toBe('decaying');
    expect(mid.get('draft-pr:#8')!.state).toBe('decaying');
    expect(mid.get('work-block:SIM-A')!.state).toBe('suspect'); // past expire_min 90
    expect(mid.get('cell-lease:SIM-A')!.state).toBe('suspect'); // past expire_min 45
    expect(mid.get('registry-row:SIM-H-03')!.state).toBe('decaying'); // fading, but the 360 min strict deadline is not reached
  });

  test('resume → recovery: R pins get fresh evidence and return to full weight', () => {
    const r = T1 - 5 * MIN;
    overlap.items.set('cell:SIM-R', { ...overlap.items.get('cell:SIM-R')!, evidence: [{ source: 'diff', atMs: r }] });
    drafts.items.set('draft-pr:#9', { ...drafts.items.get('draft-pr:#9')!, headCommitMs: r });
    blocks.items.set('work-block:SIM-R', { ...blocks.items.get('work-block:SIM-R')!, ownerTouchMs: r });
    leases.items.set('cell-lease:SIM-R', { ...leases.items.get('cell-lease:SIM-R')!, activityMs: r });
    rows.items.set('registry-row:SIM-H-04', { ...rows.items.get('registry-row:SIM-H-04')!, lastSeenMs: r });
    tabs.set(W_R, r);
    sh(REPO, ['checkout', '-q', 'b-r']); commit(REPO, 'b-r.txt', 'b-r resumed\n', r); sh(REPO, ['checkout', '-q', 'main']);
    const v = new Map(census(T1, 't1-after-resume').map((x) => [x.id, x]));
    for (const id of ['cell:SIM-R', 'draft-pr:#9', 'work-block:SIM-R', 'cell-lease:SIM-R', 'registry-row:SIM-H-04', `worktree:${W_R}`, 'branch:b-r'])
      expect([id, v.get(id)!.state, v.get(id)!.weight]).toEqual([id, 'live', 1]);
    out('recovery', { ids: ['cell:SIM-R', 'draft-pr:#9', 'work-block:SIM-R', 'cell-lease:SIM-R', 'registry-row:SIM-H-04', `worktree:${W_R}`, 'branch:b-r'], state: 'live' });
  });

  test('KPI before · round 1 without approval: non-destructive kinds disposed · destructive ones archived and only PROPOSED · every injected fault keeps its pin', () => {
    tabs.set(W_A, T0); tabs.set(W_CRASH, T0);
    const before = kpi(T1, 'before');
    // suspect: overlap A · draft #7 #8 · block A · lease A · lease RACE · row H-03 · W-A · W-CRASH · b-own · b-arch-fail · b-out · pr/7
    expect(before).toEqual({ suspect: 13, unknown: 1 });
    // faults: draft #8's ledger unreadable · b-arch-fail's archive write fails · lease SIM-RACE resumes after the sweep, before the fence
    faults.readFail.add('draft-pr:#8'); faults.archiveFail.add('b-arch-fail');
    const racePort = portLease.recheck;
    portLease.recheck = (t) => {
      const l = racePort(t) as CellLeaseFacts;
      if (l.cell !== 'SIM-RACE') return l;
      const resumed = { ...l, activityMs: T1 }; leases.items.set('cell-lease:SIM-RACE', resumed); return resumed; // the owner came back just now
    };
    const r1 = round(T1, false, 'r1-no-approval');
    portLease.recheck = racePort;
    const wtA = readdirSync(WTS);
    expect({
      overlap: outcome(r1, 'cell:SIM-A'), block: outcome(r1, 'work-block:SIM-A'), lease: outcome(r1, 'cell-lease:SIM-A'), race: outcome(r1, 'cell-lease:SIM-RACE'),
      draft7: outcome(r1, 'draft-pr:#7'), draft8: outcome(r1, 'draft-pr:#8'), row3: outcome(r1, 'registry-row:SIM-H-03'),
      wtA: outcome(r1, `worktree:${W_A}`), wtCrash: outcome(r1, `worktree:${W_CRASH}`),
      landed: outcome(r1, 'branch:b-landed'), own: outcome(r1, 'branch:b-own'), archFail: outcome(r1, 'branch:b-arch-fail'), out: outcome(r1, 'branch:b-out'), pr7: outcome(r1, 'ref:train-manager/pr/7'),
    }).toEqual({
      overlap: 'disposed', block: 'disposed', lease: 'disposed', race: 'recovered',
      draft7: 'proposed', draft8: 'kept-read-failed', row3: 'proposed',
      wtA: 'proposed', wtCrash: 'proposed',
      landed: 'proposed', own: 'proposed', archFail: 'kept-archive-failed', out: 'kept-plan', pr7: 'kept-plan',
    });
    expect(wtA.sort()).toEqual(['w-a', 'w-crash', 'w-r']); // nothing removed without approval
    expect(exists('refs/heads/b-arch-fail') && !exists(archiveRefOf('refs/heads/b-arch-fail'))).toBe(true); // original kept, no archive
    expect(exists(archiveRefOf('refs/heads/b-own')) && exists('refs/heads/b-own')).toBe(true); // archived first, not deleted
    expect(doors.map((d) => d.door).sort()).toEqual(['block-resume', 'lease-return', 'overlap-fade']);
  });

  test('round 2 with approval · a crash between archive and removal (W-CRASH) · restart: the stale fence is recovered and the same archive reused', () => {
    // «process 1» = a dead pid on this host: its fence and journal stay as it died
    const dead = dirFence(FENCE, { pid: deadPid(), host: hostname(), at: new Date(T1).toISOString() });
    const crashPort = portWt.dispose;
    portWt.dispose = (t, p, a) => { if ((t as GitWorktreeFacts).path === W_CRASH) throw new SimCrash('worktree removal'); return crashPort(t, p, a); };
    expect(() => round(T1, true, 'r2-crash', { fence: dead, only: (id) => id === `worktree:${W_CRASH}` })).toThrow(/sim crash/);
    portWt.dispose = crashPort;
    const pending = unfinished(JOURNAL).map((r) => [r.id, r.step]);
    out('restart', { unfinished: pending });
    expect(pending).toEqual([[`worktree:${W_CRASH}`, 'disposing']]);
    expect(existsSync(W_CRASH)).toBe(true);
    // a live process on another host holding a pin is never stolen
    const foreign = dirFence(join(ROOT, 'fence-foreign'), { pid: process.pid, host: 'other-host', at: '' });
    expect(foreign.acquire('x')).toBe(true);
    expect(dirFence(join(ROOT, 'fence-foreign')).acquire('x')).toBe(false);
    // «process 2»: the real pid · approval given
    faults.readFail.clear();
    const r2 = round(T1, true, 'r2-approved');
    expect({
      crash: outcome(r2, `worktree:${W_CRASH}`), wtA: outcome(r2, `worktree:${W_A}`), draft7: outcome(r2, 'draft-pr:#7'), draft8: outcome(r2, 'draft-pr:#8'), row3: outcome(r2, 'registry-row:SIM-H-03'),
      landed: outcome(r2, 'branch:b-landed'), own: outcome(r2, 'branch:b-own'), archFail: outcome(r2, 'branch:b-arch-fail'), out: outcome(r2, 'branch:b-out'),
    // b-out: W-A was removed earlier in this round, so the branch is no longer checked out → archived and deleted
    }).toEqual({ crash: 'disposed', wtA: 'disposed', draft7: 'disposed', draft8: 'disposed', row3: 'disposed', landed: 'disposed', own: 'disposed', archFail: 'kept-archive-failed', out: 'disposed' });
    const crashArch = r2.find((r) => r.id === `worktree:${W_CRASH}`)!.archived!;
    expect(crashArch.includes('@')).toBe(false); // the archive from before the crash, not a second one
    expect(sh(REPO, ['show', `${crashArch}:c.txt`])).toBe('crash work');
    // W-A's unsaved edit AND its untracked file survive in the archive · its unpushed commit too
    const aArch = r2.find((r) => r.id === `worktree:${W_A}`)!.archived!;
    expect([sh(REPO, ['show', `${aArch}:wa.txt`]), sh(REPO, ['show', `${aArch}:untracked.txt`]), sh(REPO, ['show', `${aArch}~1:wa.txt`])]).toEqual(['edited, not committed', 'only here', 'committed']);
    expect(sh(REPO, ['rev-parse', archiveRefOf('refs/heads/b-own')])).toBe(ownOid); // both own commits kept
    expect(exists('refs/heads/b-own') || exists('refs/heads/b-landed')).toBe(false);
    out('archives', { refs: sh(REPO, ['for-each-ref', '--format=%(refname) %(objectname:short)', 'refs/pin-archive']).split('\n') });
  });

  test('falsification: a ref that moved after its facts were read is never deleted (compare-and-swap)', () => {
    sh(REPO, ['branch', 'b-moving', 'main']);
    const facts = readRefFacts(git, 'refs/heads/b-moving', 'refs/heads/main', { openPrUpdatedMs: null, prClosed: true });
    sh(REPO, ['checkout', '-q', 'b-moving']); commit(REPO, 'mv.txt', 'moved\n'); sh(REPO, ['checkout', '-q', 'main']);
    const port = refPort(git, 'refs/heads/main', () => ({ openPrUpdatedMs: null, prClosed: true }));
    expect(() => port.dispose(facts as GitRefFacts, { id: 'x', destructive: true, why: '', action: 'delete' }, null)).toThrow(/delete refs\/heads\/b-moving/);
    expect(exists('refs/heads/b-moving')).toBe(true);
    out('falsify', { case: 'cas-moved-ref', deleted: false });
  });

  test('repair round 3 (archive fault cleared · draft #7 closed → its ref pr/7 is no longer protected) · KPI after = 0', () => {
    faults.archiveFail.clear();
    prs.set('refs/train-manager/pr/7', { openPrUpdatedMs: null, prClosed: true });
    const r3 = round(T1, true, 'r3-repair');
    expect({ archFail: outcome(r3, 'branch:b-arch-fail'), pr7: outcome(r3, 'ref:train-manager/pr/7'), row5: outcome(r3, 'registry-row:SIM-H-05') })
      .toEqual({ archFail: 'disposed', pr7: 'disposed', row5: undefined });
    expect(sh(REPO, ['rev-parse', 'refs/pin-archive/train-manager/pr/7'])).toBe(pr7Oid);
    // the unknown row (never seen) stays unknown — a read gap is reported, never disposed
    const after = kpi(T1, 'after');
    expect(after).toEqual({ suspect: 0, unknown: 1 });
    // every R pin is still there and live
    const live = census(T1, 'after-live').filter((v) => v.state === 'live').map((v) => v.id).sort();
    expect(live).toEqual(['branch:b-r', 'cell-lease:SIM-R', 'cell-lease:SIM-RACE', 'cell:SIM-R', 'draft-pr:#9', 'registry-row:SIM-H-04', `worktree:${W_R}`, 'work-block:SIM-R'].sort());
  });
});
