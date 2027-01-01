// SIM-WORLD elan · ELAN-BODY-NO-GIT-WORKDIR — the single-machine user's path (12-04 installed build aws2: from a plain folder every demo
// and research-brief body was refused «run inside a git checkout», and the same refusal spent all 10 runs without telling anyone).
//   ELAN-BODY-NO-GIT: a document Elan in a plain folder (no .git anywhere) grows its body in its own contract dir on the real
//     child-harness driver — git is never called, the envelope is delivered; only a code (PR) body still needs a checkout.
//   DOOR-PERMANENT-REFUSAL: the door refuses a part permanently (a code body outside a checkout) → the captain raises ONE owner card
//     for the reason however often the door refuses, spends no run on it, and «stop» ends the organ undelivered.
// Faked boundaries only: the brain's reply (a stand-in `eln graph run` process (HETERO-M1-WORKGRAPH-RUNTIME)) · git (every call is recorded and throws) · the door's
// answer and the owner's answer. The driver, the body selector, the workdir contract, the organ tick and the live driver are real.
import { mkdtempSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { bodyNeedsCheckout, loadChildHarnessEngineSettings } from '../../../worker/child-harness-graph.js';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { workerFleetPolicyPath, type FleetDriverPolicy } from '../../../worker/fleet.js';
import { resolveCurrentElanWorkdir } from '../../../worker/workdir-contract.js';
import { shippedVerbCatalog } from '../../../graph-runner/verb-catalog.js';
import type { ElanBrain } from '../../../kit/elan-organ/brain.js';
import { driveLiveOrgan, type LiveOrganDeps, type OrganHumanAsk } from '../../../kit/elan-organ/live.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { emptyBoard, organTick, type OrganState } from '../../../kit/elan-organ/tick.js';
import type { SimWorldScenario } from '../types.js';
import { execFileSync } from 'node:child_process';
import { gitRepoOf } from '../../../loop-agent/v5/elan-cli.js';
import { askWorldBlocked, readBlockedRows, type BlockedAskPorts } from '../../../kit/elan-organ/blocked-route.js';

const REPO = resolve(import.meta.dir, '../../../..');

const DELIVERS = `
const { mkdirSync, writeFileSync, existsSync } = require('node:fs');
if (!process.argv[2] || !existsSync(process.argv[2])) throw new Error('work graph missing');
const { join } = require('node:path');
const dir = process.env.ELANOUS_ELAN_ARTIFACTS;
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, 'report.brief.md'), '# Brief\\n3 organs\\n');
writeFileSync(join(dir, 'report.brief.artifact.json'), JSON.stringify({ apiVersion: 'elanous/elan-artifact@1', id: 'report.brief',
  kind: 'doc', title: 'brief', path: 'report.brief.md', producedBy: { elan: 'sim', template: 'report-writer', role: 'writer' },
  version: 1, facts: { headline_value: 3 } }));
process.stdout.write(JSON.stringify({ graphId: 'work-run-research', runId: 'r-sim', status: 'done', path: ['make-doc', 'verify', 'done'] }) + '\\n');
`;

export async function bodyNoGit(): Promise<{ ok: boolean; reason?: string; observed: Record<string, unknown> }> {
  const dir = mkdtempSync(join(tmpdir(), 'elan-no-git-'));
  try {
    const plain = join(dir, 'kd-plain'); // the person's plain folder: no .git here or above (tmpdir)
    const brain = join(dir, 'brain.cjs'); writeFileSync(brain, DELIVERS);
    const settings = loadChildHarnessEngineSettings(workerFleetPolicyPath());
    const needs = { document: bodyNeedsCheckout(settings, 'document'), data: bodyNeedsCheckout(settings, 'data'), code: bodyNeedsCheckout(settings, 'code') };
    const gitCalls: string[] = [];
    const host = { ...realChildHarnessHost, git: (cwd: string, args: readonly string[]): string => { gitCalls.push(`${cwd}: git ${args.join(' ')}`); throw new Error('no git here (plain folder)'); } };
    const policy: FleetDriverPolicy = {
      id: 'child-harness', label: 'child harness', contractKind: 'cli', receives: [], operations: ['spawn', 'collect', 'stop'],
      collectTailLines: 5, defaultRuntime: 'graph',
      runtimes: { graph: ['false'], 'work-graph': [process.execPath, brain, '{work_graph}', '{work_input}'] },
      cost: { rssMb: null, minutes: null, source: 'sim' }, workspaceDir: '.worktrees/capsule', salvageDir: '.worktrees/capsule-salvage',
    };
    const d = createChildHarnessFleetDriver(host, { afterDone: null });
    const workdir = resolveCurrentElanWorkdir({ run: `sim-no-git-${process.pid}-${Date.now()}`, repo: plain });
    let result: { ok: boolean } | null = null;
    const s = await d.spawn({ goal: 'Write the brief', owner: 'sim', params: { repo: plain, deliverable: 'document', workdir } }, policy,
      (e) => { if (e.kind === 'result') result = { ok: e.ok }; });
    for (let i = 0; i < 200 && !result; i++) await new Promise(r => setTimeout(r, 25));
    const end = d.end(s.ref);
    const cleaned = await d.cleanup?.(s.ref, policy);
    let files: string[] = [];
    try { for (const b of readdirSync(join(workdir.runDir, 'bodies'))) files.push(...readdirSync(join(workdir.runDir, 'bodies', b, workdir.layout.artifacts))); } catch { /* none */ }
    rmSync(workdir.runDir, { recursive: true, force: true });
    const observed = { needs, end: end ? { state: end.state, reason: end.reason } : null, gitCalls, files: files.sort(), cleaned, plainTouched: existsSync(plain) };
    if (needs.document || needs.data || !needs.code) return { ok: false, reason: `checkout rule wrong: ${JSON.stringify(needs)}`, observed };
    if (end?.state !== 'done') return { ok: false, reason: `the plain body did not deliver: ${end?.state} ${end?.reason}`, observed };
    if (gitCalls.length) return { ok: false, reason: `git was called in a plain folder: ${gitCalls[0]}`, observed };
    if (!files.includes('report.brief.artifact.json')) return { ok: false, reason: 'no envelope in the body artifacts dir', observed };
    return { ok: true, observed };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export async function doorPermanentRefusal(): Promise<{ ok: boolean; reason?: string; observed: Record<string, unknown> }> {
  const organ = loadOrgans(REPO, shippedVerbCatalog().catalog, []).find(o => o.name === 'event-prep');
  if (!organ?.spec) return { ok: false, reason: 'event-prep did not load', observed: {} };
  const sp = organ.spec;
  let state: OrganState | null = null; let board = emptyBoard(); let clock = Date.parse('2026-12-04T00:00:00.000Z');
  const brain = { declared: null, grade: null, route: 'sim-brain', family: 'sim', channel: 'native', model: 'sim:model' } as unknown as ElanBrain;
  const WHY = 'a code Elan works in a worktree of a git repo — /home/me/kd-plain is not a git checkout';
  const asks: OrganHumanAsk[] = []; let doorCalls = 0; let starts = 0; let answerAfter = 6;
  const events: { type: string; [k: string]: unknown }[] = [];
  const deps: LiveOrganDeps = {
    door: { async open() { doorCalls += 1; return { refused: `backend-failed: fleet sim: ${WHY}`, permanent: true }; }, release() { /* no lease store */ } },
    async start() { starts += 1; return { refused: 'never reached' }; },
    brainOf: () => brain,
    async tick(facts, now, tdeps) { const r = await organTick(sp, state, facts, board, now, tdeps); state = r.state; board = r.board; return r; },
    emit: (l) => { events.push(l as unknown as { type: string }); },
    now: () => new Date(clock += 30_000),
    sleep: (ms) => new Promise(r => setTimeout(r, Math.min(ms, 2))),
    human: { ask: (q) => { asks.push(q); return { id: `D-${asks.length}`, options: q.choices }; }, answer: () => (--answerAfter <= 0 ? { choice: 'stop', by: 'sim-owner' } : null) },
  };
  const units = [{ id: 'requirements', role: 'mice', goal: 'requirements table' }, { id: 'budget', role: 'admin', goal: 'budget sheet' }];
  const r = await driveLiveOrgan({ spec: sp, units, maxTicks: 60, tickEveryMs: 2 }, deps);
  const runs = events.filter(e => e.type === 'assign').map(e => String(e.text ?? '')).filter(t => /\(run \d+\/\d+\)/u.test(t));
  const lastRun = Math.max(0, ...runs.map(t => Number(/\(run (\d+)\//u.exec(t)?.[1] ?? 0)));
  const observed = { doorCalls, starts, asks: asks.map(a => `${a.node}:${a.problem}`), cards: events.filter(e => e.type === 'human.needed').length,
    stopped: events.some(e => e.type === 'organ.stopped'), delivered: r.delivered, note: r.note?.reason ?? null, lastRun };
  if (doorCalls < 3) return { ok: false, reason: `the door was asked only ${doorCalls} time(s) — the scene needs repeated refusals`, observed };
  if (asks.length !== 1) return { ok: false, reason: `${asks.length} owner card(s) for one refusal reason (want exactly 1)`, observed };
  if (asks[0]!.node !== 'world-blocked' || !asks[0]!.problem.includes('not a git checkout')) return { ok: false, reason: `the card does not name the refusal: ${asks[0]!.problem}`, observed };
  if (`${asks[0]!.situation} ${asks[0]!.problem}`.length > 240) return { ok: false, reason: 'the card overflows the decision ledger SCQA limit', observed };
  if (/budget/u.test(observed.note ?? '')) return { ok: false, reason: `the refusal spent the run budget: ${observed.note}`, observed };
  if (!observed.stopped || r.delivered) return { ok: false, reason: `«stop» did not end the organ undelivered (stopped ${observed.stopped} · delivered ${r.delivered})`, observed };
  return { ok: true, observed };
}

/** ORGAN-BARE-REPO (12-06 HQ: land-repair ran from ~/elanous-hq/repo.git — a git dir with no work tree — and every code part was
 *  refused «not a git checkout», six crown cards in a day). A git dir (a `--bare` clone · the HQ shape: a moved `.git` dir with
 *  core.bare=false) or a dir inside one IS a repo a body branches from: real git adds a detached worktree from it. A plain folder
 *  is still no repo (ELAN-BODY-NO-GIT stays). */
export async function bareRepoBase(): Promise<{ ok: boolean; reason?: string; observed: Record<string, unknown> }> {
  const dir = mkdtempSync(join(tmpdir(), 'elan-bare-repo-'));
  const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@sim', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@sim' } });
  try {
    const src = join(dir, 'src'); execFileSync('git', ['init', '-q', src]);
    writeFileSync(join(src, 'a.txt'), 'a\n'); git(src, 'add', '.'); git(src, 'commit', '-q', '-m', 'one');
    const bare = join(dir, 'bare.git'); execFileSync('git', ['clone', '-q', '--bare', src, bare]);
    // the HQ shape: a repo's .git dir moved out on its own (core.bare=false · no work tree) — `rev-parse --show-toplevel` fails there
    const hq = join(dir, 'hq-repo.git'); execFileSync('git', ['clone', '-q', src, join(dir, 'tmp')]); execFileSync('mv', [join(dir, 'tmp', '.git'), hq]);
    const plain = join(dir, 'plain');
    execFileSync('mkdir', ['-p', plain, join(hq, 'sub')]);
    // Test preload may relocate TMPDIR inside a checkout. A plain folder then belongs to that enclosing checkout;
    // only a temp root with no enclosing repository should produce null.
    const enclosing = gitRepoOf(dir);
    const seen = { bare: gitRepoOf(bare), hq: gitRepoOf(hq), hqSub: gitRepoOf(join(hq, 'sub')), checkout: gitRepoOf(src), plain: gitRepoOf(plain) };
    const added: string[] = [];
    for (const [name, repo] of [['bare', bare], ['hq', hq]] as const) {
      const wt = join(dir, `wt-${name}`);
      const sha = realChildHarnessHost.git(repo, ['rev-parse', '--verify', 'HEAD^{commit}']).trim();
      realChildHarnessHost.git(repo, ['worktree', 'add', '--detach', '-q', wt, sha]);
      if (existsSync(join(wt, 'a.txt'))) added.push(name);
      realChildHarnessHost.git(repo, ['worktree', 'remove', '--force', wt]);
    }
    const observed = { seen, added };
    if (seen.bare?.kind !== 'gitdir' || seen.hq?.kind !== 'gitdir' || seen.hqSub?.root !== resolve(hq)) return { ok: false, reason: `a git dir was not taken as a repo: ${JSON.stringify(seen)}`, observed };
    if (seen.checkout?.kind !== 'checkout') return { ok: false, reason: 'a checkout lost its kind', observed };
    if (enclosing === null && seen.plain !== null) return { ok: false, reason: 'a plain folder was taken as a repo', observed };
    if (enclosing !== null && (seen.plain?.root !== enclosing.root || seen.plain?.kind !== enclosing.kind)) return { ok: false, reason: 'a plain folder did not resolve to its enclosing repo', observed };
    if (added.length !== 2) return { ok: false, reason: `worktree add from a git dir failed: ${added.join(',')}`, observed };
    return { ok: true, observed };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** ORGAN-BLOCKED-ROUTE (12-06: D-20261206-01…06 — the same land-repair refusal raised a NEW crown card every 30-min run, because
 *  «once per reason» lived in one run's memory). Six runs over three hours see the same permanent refusal: the routed owner
 *  (RUN-DOCTOR) gets ONE mail, no card inside its deadline, then ONE card that every later run re-uses; an answered card and the
 *  same refusal again = a new episode (one more mail). A different reason is its own row. */
export async function blockedRouteDedupe(): Promise<{ ok: boolean; reason?: string; observed: Record<string, unknown> }> {
  const dir = mkdtempSync(join(tmpdir(), 'elan-blocked-route-'));
  try {
    let clock = Date.parse('2026-12-06T07:09:00.000Z');
    const mails: string[] = []; const cards = new Map<string, { id: string; status: 'open' | 'decided' }>();
    const ports: BlockedAskPorts = {
      statePath: join(dir, 'organs', 'land-repair', 'blocked-asks.json'),
      route: () => ({ to: 'RUN-DOCTOR', dueMin: 60, tier: 'delegated' }),
      cardStatus: (id) => [...cards.values()].find(c => c.id === id)?.status ?? null,
      mail: (to, ref) => { mails.push(`${to}:${ref}`); return mails.length; },
      raiseCard: (ref) => { const c = cards.get(ref) ?? { id: `D-${cards.size + 1}`, status: 'open' as const }; cards.set(ref, c); return { id: c.id }; },
      now: () => clock,
    };
    const q = { organ: 'land-repair', title: '착지 수리 기관 — the world refuses a part', situation: 'land-repair cannot start its repairer part here and spends no run on it.',
      problem: 'backend-failed: fleet acp:claude: a code Elan works in a worktree of a git repo — /x/repo.git is not a git checkout' };
    const answers: string[] = [];
    for (let run = 0; run < 6; run++) { answers.push(JSON.stringify(askWorldBlocked(q, ports))); clock += 30 * 60_000; }
    const firstEpisode = { mails: mails.length, cards: cards.size };
    // the card is answered «retry» — the refusal comes back: a new episode tells the owner once more (no second card yet)
    for (const c of cards.values()) c.status = 'decided';
    answers.push(JSON.stringify(askWorldBlocked(q, ports)));
    askWorldBlocked({ ...q, problem: 'no template land-repair-task' }, ports);
    const rows = Object.values(readBlockedRows(ports.statePath));
    const observed = { firstEpisode, mails, cards: [...cards.keys()], answers, rows: rows.map(r => `${r.key}#e${r.episode}`) };
    if (firstEpisode.mails !== 1) return { ok: false, reason: `${firstEpisode.mails} owner mails for one reason in one episode (want 1)`, observed };
    if (firstEpisode.cards !== 1) return { ok: false, reason: `${firstEpisode.cards} cards for one reason across six runs (want 1)`, observed };
    if (!answers[0]!.includes('delegated') || !answers[1]!.includes('delegated')) return { ok: false, reason: 'the first runs did not delegate to the owner', observed };
    if (!answers.slice(2, 6).every(a => a.includes('"id":"D-1"'))) return { ok: false, reason: 'the past-deadline runs did not re-use one card', observed };
    if (mails.length !== 3 || !mails[1]!.endsWith('#e2')) return { ok: false, reason: `the answered card did not open one new episode (+ one mail per new reason): ${mails.join(' · ')}`, observed };
    if (rows.length !== 2) return { ok: false, reason: `want two rows (two reasons), got ${rows.length}`, observed };
    return { ok: true, observed };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-BODY-NO-GIT',
  title: 'A document Elan in a plain folder delivers from its own contract dir — git is never called',
  async run(ctx) {
    const r = await bodyNoGit();
    ctx.recorder.event('body-no-git.end', r.observed);
    return r.ok ? { ok: true } : { ok: false, reason: r.reason!, diff: JSON.stringify(r.observed) };
  },
}, {
  id: 'DOOR-PERMANENT-REFUSAL',
  title: 'A permanent door refusal raises one owner card and spends no run — «stop» ends the organ undelivered',
  async run(ctx) {
    const r = await doorPermanentRefusal();
    ctx.recorder.event('door-permanent.end', r.observed);
    return r.ok ? { ok: true } : { ok: false, reason: r.reason!, diff: JSON.stringify(r.observed) };
  },
}, {
  id: 'ORGAN-BARE-REPO',
  title: 'A code body branches from a git dir (bare · the HQ repo.git) — a plain folder is still no repo',
  async run(ctx) {
    const r = await bareRepoBase();
    ctx.recorder.event('organ-bare-repo.end', r.observed);
    return r.ok ? { ok: true } : { ok: false, reason: r.reason!, diff: JSON.stringify(r.observed) };
  },
}, {
  id: 'ORGAN-BLOCKED-ROUTE',
  title: 'A permanent part refusal goes to its owner once across runs — one card only past the deadline, re-used',
  async run(ctx) {
    const r = await blockedRouteDedupe();
    ctx.recorder.event('organ-blocked-route.end', r.observed);
    return r.ok ? { ok: true } : { ok: false, reason: r.reason!, diff: JSON.stringify(r.observed) };
  },
}];
