// RAIL-CARD-TO-OP-ONLY (#50510): an install card goes to the council seats (OP mail), not to the CEO's phone (telegram/push).
// Real: runLanding, DecisionLedger, decisionSurfaces, msg-store, git, main-status ledger. Fake: clock.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { runGitCommand } from '../../../git-fs/runner.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { recordGreen } from '../../../land-graph/train/main-red-state.js';
import { landingPolicy } from '../../../loops/rail-landing-policy.js';
import { runLanding } from '../../../loops/rail-landing-node.js';
import { triggerEventLedgerPath } from '../../../loops/trigger-events.js';
import { defaultMsgStorePath, openMsgStore } from '../../../msg/msg-store.js';
import { decisionSurfaces } from '../../../work-canvas/hitl.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const at = (m: number) => new Date(Date.UTC(2026, 11, 19, 0, m));

function setupWorld(root: string) {
  const repo = join(root, 'repo.git');
  const seat = join(root, 'seat');
  for (const dir of [repo, seat, join(root, 'loops')]) mkdirSync(dir, { recursive: true });
  const git = (...args: string[]) => {
    const r = runGitCommand(
      repo,
      ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
      { env: { ...process.env, GIT_AUTHOR_DATE: at(0).toISOString(), GIT_COMMITTER_DATE: at(0).toISOString() } },
    );
    if (r.status) throw new Error(r.stderr);
    return r.stdout.trim();
  };
  const land = (path: string, text: string) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
    git('add', '.');
    git('commit', '-qm', `${path} ${text}`);
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const sha = git('rev-parse', 'HEAD');
    recordGreen(root, sha, at(0), undefined);
    return sha;
  };
  git('init', '-qb', 'main');
  git('remote', 'add', 'origin', repo);
  const base = land('README.md', 'base');
  land('src/secret/a.ts', 'change');
  const io = { stateRoot: root, policy: loadIncidentPolicy().policy! };
  const tick = (m: number) =>
    runLanding(
      { stage: 'live', window: at(m).toISOString(), vars: { stateRoot: root, seatState: seat } } as unknown as Parameters<typeof runLanding>[0],
      at(m),
      { commit: base },
      io,
    );
  const ledger = () => new DecisionLedger({ stateDir: root, now: () => at(61), repoRoot: repo, releaseRoot: root });
  const sentCount = () =>
    existsSync(triggerEventLedgerPath(root))
      ? readFileSync(triggerEventLedgerPath(root), 'utf8').split('\n').filter(l => l.includes('rail.now')).length
      : 0;
  return { tick, ledger, sentCount };
}

function checkCore(root: string): string | null {
  const p = landingPolicy();
  const w = setupWorld(root);
  w.tick(61);
  const open = w.ledger().list({ status: 'open' });
  if (open.length !== 1) return `C1: expected 1 open install card, got ${open.length}`;
  const card = open[0]!;
  const surfaces = decisionSurfaces(w.ledger().show(card.id));
  if (surfaces.telegram || surfaces.push) {
    return `C1: install card ${card.id} routed to CEO phone (telegram=${surfaces.telegram}, push=${surfaces.push})`;
  }
  const store = openMsgStore(defaultMsgStorePath(root));
  try {
    const mailToOp = store.listByRecipient(p.handoff).some(m => m.body.includes(card.id));
    if (!mailToOp) return `C1: install card ${card.id} was not delivered to ${p.handoff} mail`;
  } finally {
    store.close();
  }
  w.ledger().decide(card.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'simulation' }, 'read src/secret/a.ts');
  w.tick(63);
  if (w.sentCount() !== 1) return `C1: approved card ${card.id} did not emit rail.now (${w.sentCount()})`;
  return null;
}

function checkEdge(root: string): string | null {
  const p = landingPolicy();
  const w = setupWorld(root);
  w.tick(61);
  const open = w.ledger().list({ status: 'open' });
  if (open.length !== 1) return `E1: expected 1 open install card, got ${open.length}`;
  const card = open[0]!;
  w.ledger().decide(card.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'simulation' }, 'lgtm');
  const res = w.tick(62);
  if (res.factsUnknown) return 'E1: landing facts are unknown';
  if ('decision' in res && res.decision) return `E1: expected no decision on incomplete approval, got ${res.decision}`;
  if (w.sentCount() !== 0) return `E1: incomplete approval emitted rail.now (${w.sentCount()})`;
  const surfaces = decisionSurfaces(w.ledger().show(card.id));
  if (surfaces.telegram || surfaces.push) {
    return `E1: install card ${card.id} routed to CEO phone (telegram=${surfaces.telegram}, push=${surfaces.push})`;
  }
  const store = openMsgStore(defaultMsgStorePath(root));
  try {
    const gapMail = store.listByRecipient(p.handoff).some(m => m.body.includes(card.id) && m.body.includes('not counted'));
    if (!gapMail) return `E1: expected gap notice in ${p.handoff} mail for ${card.id}`;
  } finally {
    store.close();
  }
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RAIL-CARD-TO-OP-ONLY',
    title: 'An install card goes to the council seats (OP mail), not to the CEO phone',
    async run(ctx) {
      const c1 = checkCore(join(ctx.universeRoot, 'c1'));
      if (c1) return simWorldFailure(c1);
      const e1 = checkEdge(join(ctx.universeRoot, 'e1'));
      if (e1) return simWorldFailure(e1);
      return { ok: true };
    },
  },
];
