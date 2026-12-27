import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGitCommand } from '../../../git-fs/runner.js';
import { runLanding } from '../../../loops/rail-landing-node.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { liveFacts, liveRailInputs } from '../../../loops/trigger-facts.js';
import { defaultConditionProbes } from '../../../loops/trigger-conditions.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, setTriggerStage, tickTriggers } from '../../../loops/trigger-registry.js';
import { triggerEventLedgerPath } from '../../../loops/trigger-events.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const scenario: SimWorldScenario = {
  id: 'APPROVAL-SURVIVES-A-LATER-LANDING', title: 'A yes to an install holds when main moves on',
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
      const ledger = new DecisionLedger({ stateDir: root, repoRoot: repo, releaseRoot: root, now: () => current });
      const open = () => ledger.list({ status: 'open' });
      const asked = () => { const path = triggerEventLedgerPath(root); return existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(x => x.includes('rail.now')) : []; };
      const land = (text: string, m: number) => {
        writeFileSync(join(repo, 'src/auth/access.ts'), text); git('add', '.'); git('commit', '-qm', text); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
        writeFileSync(join(root, 'land-rail/main-status.json'), JSON.stringify({ status: 'green', head: git('rev-parse', 'HEAD'), checkedAt: time(m).toISOString(), failingChecks: [] }));
      };
      await tick(61);
      const first = open()[0];
      if (!first || asked().length) return simWorldFailure('no question', 'a risky range asks once and installs nothing');
      // Nobody answered yet: a later change of a read file asks again.
      land('second', 62); await tick(63);
      const second = open()[0];
      if (!second || second.id === first.id) return simWorldFailure('unanswered question kept', 'a later change of a read file replaces an unanswered question');
      const approved = git('rev-parse', 'HEAD');
      ledger.decide(second.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'simulation' }, 'read src/auth/access.ts');
      // Answered: what lands afterwards waits for the next install.
      land('third', 64); await tick(65);
      const events = asked();
      ctx.recorder.event('observed', { installs: events.length, questions: open().length });
      if (open().length) return simWorldFailure('approved install asked again', `the yes to ${second.id} was dropped for ${open()[0]!.id}`);
      if (events.length !== 1 || !events[0]!.includes(approved)) return simWorldFailure('approved install did not start', `expected one request for ${approved}, got ${events.length}`);
      await tick(67);
      if (asked().length !== 1) return simWorldFailure('installed twice', `expected 1 request, got ${asked().length}`);
    } finally { db.close(); }
    return { ok: true };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [scenario];
