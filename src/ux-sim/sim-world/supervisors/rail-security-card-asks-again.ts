import { appendFileSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGitCommand } from '../../../git-fs/runner.js';
import { runLanding } from '../../../loops/rail-landing-node.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { liveFacts, liveRailInputs } from '../../../loops/trigger-facts.js';
import { defaultConditionProbes } from '../../../loops/trigger-conditions.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, setTriggerStage, tickTriggers } from '../../../loops/trigger-registry.js';
import { triggerEventLedgerPath } from '../../../loops/trigger-events.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { defaultMsgStorePath, openMsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const securityScenario: SimWorldScenario = {
  id: 'RAIL-SECURITY-CARD-ASKS-AGAIN', title: 'Security install questions require an answer',
  async run(ctx) {
    const root = ctx.universeRoot, repo = join(root, 'repo.git'), seat = join(root, 'seat');
    mkdirSync(repo, { recursive: true }); mkdirSync(seat, { recursive: true });
    const baseTime = Date.parse('2026-12-19T00:00:00Z');
    const time = (m: number) => new Date(baseTime + m * 60_000);
    let current = time(0);
    const git = (...args: string[]) => {
      const r = runGitCommand(repo, ['-c', 'user.name=Simulation', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
        { env: { ...process.env, GIT_AUTHOR_DATE: time(0).toISOString(), GIT_COMMITTER_DATE: time(0).toISOString() } });
      if (r.status !== 0) throw new Error(r.stderr);
      return r.stdout.trim();
    };
    git('init', '-qb', 'main'); writeFileSync(join(repo, 'README.md'), 'base'); git('add', '.'); git('commit', '-qm', 'base');
    const installed = git('rev-parse', 'HEAD');
    mkdirSync(join(repo, 'src/auth'), { recursive: true }); writeFileSync(join(repo, 'src/auth/access.ts'), 'change');
    git('add', '.'); git('commit', '-qm', 'security'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    mkdirSync(join(root, 'land-rail'), { recursive: true });
    writeFileSync(join(root, 'land-rail/main-status.json'), JSON.stringify({ status: 'green', head: git('rev-parse', 'HEAD'), checkedAt: time(0).toISOString(), failingChecks: [] }));
    mkdirSync(join(root, 'loops'), { recursive: true });
    const pair = `${installed}..${git('rev-parse', 'HEAD')}`;
    appendFileSync(join(root, 'loops/rail-on-landing.jsonl'), JSON.stringify({ pair, batch: pair, decision: 'council-timeout-default' }) + '\n');
    const vars = { stateRoot: root, seatState: seat }, info = { commit: installed };
    const io = { stateRoot: root, policy: loadIncidentPolicy().policy! };
    const packageRoot = join(import.meta.dir, '../../../..');
    const db = openTriggerRegistry(root, packageRoot);
    try {
      const decl = readTriggerDecl('graphs/triggers/rail-on-condition.yaml', packageRoot);
      registerTrigger(db, decl, { now: time(0), update: true, packageRoot });
      setTriggerStage(db, decl.graphId, 'live', time(0));
      const tick = async (m: number) => {
        const now = current = time(m), facts = () => liveFacts(root, seat, now, liveRailInputs(seat, info), () => null);
        await tickTriggers(db, { vars, now: () => now, probes: { ...defaultConditionProbes(), facts, now: () => now },
          runGraph: async (_decl, input, runId) => {
            runLanding(input, now, info, io);
            return { status: 'completed', runId };
          }, postCard: async () => 'sim', scheduleAction: async () => {} }, { only: 'rail-on-condition' });
      };
      writeFileSync(join(root, 'land-rail/main-status.json'), JSON.stringify({ status: 'unknown', head: git('rev-parse', 'HEAD'), checkedAt: time(0).toISOString(), failingChecks: [] }));
      await tick(60);
      if (new DecisionLedger({ stateDir: root }).list({ status: 'open' }).length || existsSync(triggerEventLedgerPath(root)))
        return simWorldFailure('unknown check released a decision', 'unknown main must not create a card or installation event');
      writeFileSync(join(root, 'land-rail/main-status.json'), JSON.stringify({ status: 'green', head: git('rev-parse', 'HEAD'), checkedAt: time(0).toISOString(), failingChecks: [] }));
      for (const m of [61, 75, 76, 76, 90, 91, 91]) await tick(m);
      const ledger = new DecisionLedger({ stateDir: root, repoRoot: repo, releaseRoot: root, now: () => current });
      const open = ledger.list({ status: 'open' });
      if (open.length !== 1) return simWorldFailure('missing security question', `expected 1 open card, got ${open.length}`);
      const path = triggerEventLedgerPath(root);
      const events = existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(x => x.includes('rail.now')).length : 0;
      const store = openMsgStore(defaultMsgStorePath(root));
      let reminders: number;
      try { reminders = store.list('OP', 0, 100, { includeAcked: true }).filter(m => m.body.includes('Security install question reminder')).length; }
      finally { store.close(); }
      ctx.recorder.event('observed', { installs: events, reminders });
      if (events !== 0 || reminders !== 2) return simWorldFailure('security question expired', `expected installs=0 reminders=2; observed installs=${events} reminders=${reminders}`);
      git('revert', '--no-edit', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      writeFileSync(join(root, 'land-rail/main-status.json'), JSON.stringify({ status: 'green', head: git('rev-parse', 'HEAD'), checkedAt: time(91).toISOString(), failingChecks: [] }));
      await tick(93);
      const replacement = ledger.list({ status: 'open' });
      if (replacement.length !== 1 || replacement[0]!.id === open[0]!.id || ledger.show(open[0]!.id).status !== 'withdrawn')
        return simWorldFailure('security question not replaced', `expected one replacement for ${open[0]!.id}, got ${replacement.map(c => c.id).join(', ')}`);
      await tick(108);
      const remindersStore = openMsgStore(defaultMsgStorePath(root));
      try {
        const reminders = remindersStore.list('OP', 0, 100, { includeAcked: true }).filter(m => m.body.includes('Security install question reminder') && m.body.includes(replacement[0]!.id));
        if (reminders.length !== 1 || !reminders[0]!.body.includes('reminder 1:'))
          return simWorldFailure('replacement reminder missing', `expected first reminder for ${replacement[0]!.id}, got ${reminders.length}`);
      } finally { remindersStore.close(); }
      await tick(123);
      const secondStore = openMsgStore(defaultMsgStorePath(root));
      try {
        const reminders = secondStore.list('OP', 0, 100, { includeAcked: true }).filter(m => m.body.includes('Security install question reminder') && m.body.includes(replacement[0]!.id));
        if (reminders.length !== 2 || !reminders.some(m => m.body.includes('reminder 2:')))
          return simWorldFailure('second replacement reminder missing', `expected two reminders for ${replacement[0]!.id}, got ${reminders.length}`);
      } finally { secondStore.close(); }
      const before = existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(x => x.includes('rail.now')).length : 0;
      if (before !== 0) return simWorldFailure('unanswered question installed', `expected 0 authorizations, got ${before}`);
      ledger.decide(replacement[0]!.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'simulation' }, 'read src/auth/access.ts');
      await tick(124);
      const after = existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(x => x.includes('rail.now')).length : 0;
      if (after !== 1) return simWorldFailure('answered question did not install', `expected 1 authorization, got ${after}`);
    } finally { db.close(); }
    return { ok: true };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [securityScenario,
  { ...securityScenario, id: 'GOAL-LAND-REPAIR-51578-PROOF' }];
