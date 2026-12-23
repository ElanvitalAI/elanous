// RAIL-CUTS-ONLY-AT-GREEN · RAIL-APPROVED-RANGE-FIRST · OLD-APPROVAL-ENDS-WITH-CARD — 12-23 18:05: a card asked about 1a1898c3 and was approved within a minute, but the rail
// had already sent off the part before the first security file. That part ended at 51d47879, a commit the main check had read as RED.
// Real: the landing node, its ledgers, the decision ledger, git, the writer of the main check's record. Replaced: the clock.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { runGitCommand } from '../../../git-fs/runner.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { recordGreen, saveIncident } from '../../../land-graph/train/main-red-state.js';
import { decidedMain, decisions, inspectLanding } from '../../../loops/rail-landing.js';
import { runLanding } from '../../../loops/rail-landing-node.js';
import { triggerEventLedgerPath } from '../../../loops/trigger-events.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const at = (m: number) => new Date(Date.UTC(2026, 11, 19, 0, m));

/** main: base, ops change `first`, ops change `second` (GREEN or RED), a security file (GREEN). */
export function world(root: string, second: 'green' | 'red') {
  const repo = join(root, 'repo.git'), seat = join(root, 'seat');
  for (const dir of [repo, seat, join(root, 'loops')]) mkdirSync(dir, { recursive: true });
  const git = (...args: string[]) => {
    const r = runGitCommand(repo, ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
      { env: { ...process.env, GIT_AUTHOR_DATE: at(0).toISOString(), GIT_COMMITTER_DATE: at(0).toISOString() } });
    if (r.status) throw new Error(r.stderr);
    return r.stdout.trim();
  };
  const land = (path: string, text: string, status: 'green' | 'red') => {
    mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text);
    git('add', '.'); git('commit', '-qm', `${path} ${text}`); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const sha = git('rev-parse', 'HEAD');
    if (status === 'green') recordGreen(root, sha, at(0), undefined);
    else saveIncident(root, { status: 'red', head: sha, checkedAt: at(0).toISOString(), failingChecks: ['ratchet'], ratchetNames: ['one new failure'] });
    return sha;
  };
  git('init', '-qb', 'main'); git('remote', 'add', 'origin', repo);
  const base = land('README.md', 'base', 'green'), first = land('src/kit/brain-supply/live.ts', '1', 'green'),
    middle = land('src/kit/brain-supply/live.ts', '2', second), end = land('src/auth/access.ts', '1', 'green');
  const io = { stateRoot: root, policy: loadIncidentPolicy().policy! };
  const tick = (m: number) => runLanding({ stage: 'live', window: at(m).toISOString(), vars: { stateRoot: root, seatState: seat } } as unknown as Parameters<typeof runLanding>[0], at(m), { commit: base }, io);
  const sent = () => existsSync(triggerEventLedgerPath(root)) ? readFileSync(triggerEventLedgerPath(root), 'utf8').split('\n').filter(l => l.includes('rail.now')).length : 0;
  const installs = () => decidedMain(root, repo, base, end);
  const card = () => new DecisionLedger({ stateDir: root, now: () => at(62), repoRoot: repo, releaseRoot: root });
  /** What the rail of before wrote in the tick that asked the question. */
  const approvedBefore = (sha: string, m: number) => { const { pair, batch } = inspectLanding(repo, base, sha);
    appendFileSync(decisions(root), JSON.stringify({ at: at(m).toISOString(), pair, batch, decision: 'auto' }) + '\n'); };
  return { first, middle, end, tick, sent, installs, card, approvedBefore };
}

export function cutsAtGreen(root: string): string | null {
  const w = world(root, 'red');
  w.tick(61); w.tick(77);
  if (w.sent() !== 1) return `past the deadline the part before the security file goes alone: ${w.sent()} requests`;
  const sha = w.installs();
  return sha === w.first ? null : sha === w.middle ? 'the install stops at a commit the main check read as RED' : `unexpected ${sha}`;
}

export function approvedFirst(root: string): string | null {
  const w = world(root, 'green');
  w.tick(61);
  const open = w.card().list({ status: 'open' });
  if (open.length !== 1) return `${open.length} cards`;
  if (w.sent()) return 'a part of the asked range was sent off before the answer';
  w.card().decide(open[0]!.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'simulation' }, 'read src/auth/access.ts');
  w.tick(62);
  if (w.sent() !== 1) return `the approved range was not sent off: ${w.sent()} requests`;
  return w.installs() === w.end ? null : 'the install stops before the end of the approved range';
}

/** 12-23 18:40: somebody else's request arrives while the question is open. */
export function oldApprovalEnds(root: string): string | null {
  const w = world(root, 'green');
  w.tick(61); w.approvedBefore(w.first, 61);
  const id = w.card().list({ status: 'open' })[0]!.id;
  let said = '';
  try { said = `installs ${w.installs() === w.first ? 'the old part' : 'something'} while ${id} is open`; }
  catch (error) { if (!String(error).includes(id)) said = `the refusal does not name the question: ${String(error)}`; }
  if (said) return said;
  w.card().decide(id, 'a', { kind: 'auto', agent: 'OP', delegation: 'simulation' }, 'read src/auth/access.ts');
  w.tick(62);
  return w.installs() === w.end ? null : 'the answered range is not installed';
}

const scenario = (id: string, title: string, red: (root: string) => string | null): SimWorldScenario => ({ id, title,
  async run(ctx) { const why = red(ctx.universeRoot); return why ? simWorldFailure(why) : { ok: true }; } });
export const simWorldScenarios: readonly SimWorldScenario[] = [
  scenario('RAIL-CUTS-ONLY-AT-GREEN', 'An install that stops before a security file stops at a commit measured GREEN', cutsAtGreen),
  scenario('RAIL-APPROVED-RANGE-FIRST', 'While a question is fresh nothing smaller goes, and the approved range is installed to its end', approvedFirst),
  scenario('OLD-APPROVAL-ENDS-WITH-CARD', 'A request of anybody installs nothing the rail approved by itself before the open question', oldApprovalEnds),
];
