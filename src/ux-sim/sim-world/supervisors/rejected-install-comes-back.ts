// Real landing, council ledger, trigger events and git. Only the clock, main checks and canary devices are played.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { runGitCommand } from '../../../git-fs/runner.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { recordGreen } from '../../../land-graph/train/main-red-state.js';
import { runLanding } from '../../../loops/rail-landing-node.js';
import { decidedMain } from '../../../loops/rail-landing.js';
import { appendTriggerEvent, triggerEventLedgerPath } from '../../../loops/trigger-events.js';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const at = (minutes: number) => new Date(Date.UTC(2026, 11, 24, 23, 0, 0) + minutes * 60_000);
function world(root: string) {
  const repo = join(root, 'repo.git'), seat = join(root, 'seat');
  mkdirSync(repo, { recursive: true }); mkdirSync(seat, { recursive: true });
  const git = (...args: string[]) => {
    const r = runGitCommand(repo, ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
      { env: { ...process.env, GIT_AUTHOR_DATE: at(-30).toISOString(), GIT_COMMITTER_DATE: at(-30).toISOString() } });
    if (r.status !== 0) throw new Error(r.stderr);
    return r.stdout.trim();
  };
  git('init', '-qb', 'main'); git('remote', 'add', 'origin', repo);
  const land = (path: string, text: string) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text);
    git('add', '.'); git('commit', '-qm', text); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const sha = git('rev-parse', 'HEAD'); recordGreen(root, sha, at(-30), undefined); return sha;
  };
  const base = land('README.md', 'base');
  const head = land('src/secret/a.ts', 'security');
  const db = canaryLedger(root);
  try { db.query("INSERT INTO installs VALUES (?, ?, 'pending', 'probe', 0)").run(base, at(-100).toISOString()); } finally { db.close(); }
  const green = () => { const d = canaryLedger(root); try { d.query("INSERT INTO results VALUES (?, 'probe', '{\"reason\":\"ok\"}')").run(base); } finally { d.close(); } };
  const ledger = () => new DecisionLedger({ stateDir: root, now: () => at(9), repoRoot: repo, releaseRoot: root });
  const tick = (m: number) => runLanding({ stage: 'live', window: at(m).toISOString(), vars: { stateRoot: root, seatState: seat } } as Parameters<typeof runLanding>[0],
    at(m), { commit: base, installedAt: at(-60).toISOString() }, { stateRoot: root, policy: loadIncidentPolicy().policy! });
  const events = () => existsSync(triggerEventLedgerPath(root)) ? readFileSync(triggerEventLedgerPath(root), 'utf8').split('\n').filter(s => s.includes('"topic":"rail.now"')).length : 0;
  const reject = () => {
    tick(0);
    const card = ledger().list({ status: 'open' })[0];
    if (!card) throw new Error('missing first question');
    ledger().decide(card.id, 'b', { kind: 'auto', agent: 'OP', delegation: 'simulation' }, undefined, at(9).toISOString());
    tick(9);
    return card.id;
  };
  return { root, repo, base, head, land, tick, ledger, green, events, reject };
}
function assert(value: boolean, message: string) { if (!value) throw new Error(message); }
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REJECTED-INSTALL-COMES-BACK', title: 'A rejection holds the same install reason until the next regular time',
  async run(ctx) {
    try {
      const a = world(join(ctx.universeRoot, 'same'));
      const card = a.reject();
      a.land('src/worker/new.ts', 'nonsecurity'); a.green();
      a.tick(10.8); a.tick(11); a.tick(59.99);
      assert(a.events() === 0 && a.ledger().list({ status: 'open' }).length === 0, 'C1/U1: rejection authorized or asked again before midnight after canary green');
      a.tick(60);
      const next = a.ledger().list({ status: 'open' });
      assert(next.length === 1 && next[0]!.id !== card, 'C1: next regular time did not produce a fresh question');
      a.ledger().decide(next[0]!.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'simulation' }, 'read src/secret/a.ts', at(60).toISOString());
      a.tick(61);
      assert(a.events() === 1, 'C1: next regular question could not authorize install');
      const same = world(join(ctx.universeRoot, 'exact'));
      const exactCard = same.reject(); same.green(); same.tick(10.8); same.tick(59.99);
      assert(same.events() === 0 && same.ledger().list({ status: 'open' }).length === 0, 'C1: the exact rejected range came back early');
      assert(decidedMain(same.root, same.repo, same.base, same.head, undefined, false, +at(10.8)) === same.base, 'C1: regular rail bypassed rejection');
      same.tick(60); same.tick(200);
      assert(same.events() === 0 && same.ledger().list({ status: 'open' }).length === 0, 'C1: the rejected commit was asked about again without a new reason');
      assert(decidedMain(same.root, same.repo, same.base, same.head, undefined, false, +at(200)) === same.base, 'C1: regular rail took the rejected commit after the boundary');
      same.land('src/worker/later.ts', 'a new commit'); same.tick(201);
      const exactNext = same.ledger().list({ status: 'open' });
      assert(exactNext.length === 1 && exactNext[0]!.id !== exactCard, 'C1: a newer commit did not get a fresh question after the boundary');
      const b = world(join(ctx.universeRoot, 'security'));
      const old = b.reject(); b.land('src/auth/new.ts', 'new security'); b.green(); b.tick(11);
      const changed = b.ledger().list({ status: 'open' });
      assert(changed.length === 1 && changed[0]!.id !== old && changed[0]!.scqa.c.includes('src/auth/new.ts'), 'E1: new security file did not get its own question');
      const c = world(join(ctx.universeRoot, 'named'));
      const first = c.reject(); c.green();
      appendTriggerEvent(triggerEventLedgerPath(c.root), 'rail.now', { actor: 'OP', why: 'install named commit', expected_sha: c.head }, at(10));
      c.tick(11);
      const named = c.ledger().list({ status: 'open' });
      assert(named.length === 1 && named[0]!.id !== first, 'E2: named commit did not get an immediate new question');
      c.ledger().decide(named[0]!.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'simulation' }, 'read src/secret/a.ts', at(11).toISOString());
      c.tick(11.5);
      assert(c.events() === 2, 'E2: approved named commit did not authorize immediately');
      const d = world(join(ctx.universeRoot, 'answered-ask'));
      const ask = (minute: number) => appendTriggerEvent(triggerEventLedgerPath(d.root), 'rail.now', { actor: 'OP', why: 'install named commit', expected_sha: d.head }, at(minute));
      ask(-1); d.reject(); d.green(); d.tick(11); d.tick(61);
      assert(d.ledger().list({ status: 'open' }).length === 0 && d.events() === 1, 'E2: the ask that was rejected brought the same commit back');
      assert(decidedMain(d.root, d.repo, d.base, d.head, undefined, false, +at(61)) === d.base, 'E2: the regular rail followed the ask that was rejected');
      ask(62); d.tick(63);
      assert(d.ledger().list({ status: 'open' }).length === 1, 'E2: a new ask after the rejection got no question');
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
