import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createDecideSlashHandler } from '../../../decisions/decide-slash.js';
import { renderCardText } from '../../../decisions/decision-cards.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { runGitCommand } from '../../../git-fs/runner.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { approvalGap } from '../../../loops/rail-council.js';
import { runLanding } from '../../../loops/rail-landing-node.js';
import { defaultConditionProbes } from '../../../loops/trigger-conditions.js';
import { triggerEventLedgerPath } from '../../../loops/trigger-events.js';
import { liveFacts, liveRailInputs } from '../../../loops/trigger-facts.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, setTriggerStage, tickTriggers } from '../../../loops/trigger-registry.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

const PACKAGE_ROOT = resolve(import.meta.dir, '../../../..');
const FILES = ['src/auth/a.ts', 'src/auth/b.ts'] as const;

function setupLandingWorld(root: string) {
  const repo = join(root, 'repo.git'), seat = join(root, 'seat');
  mkdirSync(repo, { recursive: true }); mkdirSync(seat, { recursive: true });
  const baseTime = Date.parse('2026-12-19T00:00:00Z');
  const time = (m: number) => new Date(baseTime + m * 60_000);
  let current = time(0);
  const git = (...args: string[]) => {
    const r = runGitCommand(repo, ['-c', 'user.name=Simulation', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
      { env: { ...process.env, GIT_AUTHOR_DATE: time(0).toISOString(), GIT_COMMITTER_DATE: time(0).toISOString() } });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git('init', '-qb', 'main');
  writeFileSync(join(repo, 'README.md'), 'base');
  git('add', '.'); git('commit', '-qm', 'base');
  const installed = git('rev-parse', 'HEAD');
  for (const file of FILES) {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), 'change');
  }
  git('add', '.'); git('commit', '-qm', 'security');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const head = git('rev-parse', 'HEAD');
  mkdirSync(join(root, 'land-rail'), { recursive: true });
  writeFileSync(join(root, 'land-rail/main-status.json'), JSON.stringify({ status: 'green', head, checkedAt: time(0).toISOString(), failingChecks: [] }));
  mkdirSync(join(root, 'loops'), { recursive: true });
  const vars = { stateRoot: root, seatState: seat }, info = { commit: installed };
  const io = { stateRoot: root, policy: loadIncidentPolicy().policy! };
  const db = openTriggerRegistry(root, PACKAGE_ROOT);
  const decl = readTriggerDecl('graphs/triggers/rail-on-condition.yaml', PACKAGE_ROOT);
  registerTrigger(db, decl, { now: time(0), update: true, packageRoot: PACKAGE_ROOT });
  setTriggerStage(db, decl.graphId, 'live', time(0));
  const tick = async (m: number) => {
    const now = current = time(m);
    const facts = () => liveFacts(root, seat, now, liveRailInputs(seat, info), () => null);
    await tickTriggers(db, {
      vars, now: () => now, probes: { ...defaultConditionProbes(), facts, now: () => now },
      runGraph: async (_decl, input, runId) => { runLanding(input, now, info, io); return { status: 'completed', runId }; },
      postCard: async () => 'sim', scheduleAction: async () => {},
    }, { only: 'rail-on-condition' });
  };
  const ledger = new DecisionLedger({ stateDir: root, repoRoot: repo, releaseRoot: root, now: () => current });
  const asked = () => {
    const path = triggerEventLedgerPath(root);
    return existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(x => x.includes('rail.now')) : [];
  };
  const run = (args: string[]) => simCli(['decisions', ...args], { mode: 'spawn', stateRoot: root, allowPaths: [['decisions']] });
  return { head, tick, ledger, asked, run, time, close: () => db.close() };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPROVAL-NOT-COUNTED-SAYS-SO',
  title: 'An incomplete security approval is refused at the reply door and complete resubmission installs',
  async run(ctx) {
    // 1. Landing node raises a security card with every required path visible; incomplete «a» is refused and installs nothing.
    const approveWorld = setupLandingWorld(join(ctx.universeRoot, 'approve'));
    try {
      await approveWorld.tick(61);
      const open = approveWorld.ledger.list({ status: 'open' });
      assert.equal(open.length, 1);
      const card = open[0]!;
      assert.deepEqual(card.answerCheck, { kind: 'council-approval', option: 'a', files: [...FILES] });
      assert.equal(approveWorld.asked().length, 0);

      const shown = await approveWorld.run(['show', card.id]);
      assert.equal(shown.exitCode, 0);
      const cardText = renderCardText(card);
      for (const file of FILES) {
        assert.ok(shown.stdout.includes(file), `decisions show missing ${file}`);
        assert.ok(cardText.includes(file), `card text missing ${file}`);
      }

      const rejected = await approveWorld.run(['decide', card.id, 'a', '--auto', '--agent', 'OP', '--delegation', 'sim', '--note', FILES[0]]);
      assert.notEqual(rejected.exitCode, 0);
      assert.ok(rejected.stderr.includes(FILES[1]), `expected missing path ${FILES[1]} in stderr: ${rejected.stderr}`);
      assert.equal(approveWorld.ledger.show(card.id).status, 'open');

      const nonSeat = await approveWorld.run(['decide', card.id, 'a', '--auto', '--agent', 'NOT-A-SEAT', '--delegation', 'sim', '--note', FILES.join(' ')]);
      assert.notEqual(nonSeat.exitCode, 0);
      assert.ok(nonSeat.stderr.includes('not a council seat'), `expected non-seat refusal in stderr: ${nonSeat.stderr}`);
      assert.equal(approveWorld.ledger.show(card.id).status, 'open');

      await approveWorld.tick(62);
      assert.equal(approveWorld.asked().length, 0, 'refused approval must not permit installation');

      const accepted = await approveWorld.run(['decide', card.id, 'a', '--auto', '--agent', 'OP', '--delegation', 'sim', '--note', FILES.join(' ')]);
      assert.equal(accepted.exitCode, 0, accepted.stderr);
      const decided = approveWorld.ledger.show(card.id);
      assert.equal(decided.status, 'decided');
      assert.equal(decided.choice, 'a');
      assert.equal(approvalGap(decided, FILES), null);

      await approveWorld.tick(63);
      const installs = approveWorld.asked();
      assert.equal(installs.length, 1, 'complete resubmission must permit installation');
      assert.ok(installs[0]!.includes(approveWorld.head));
    } finally {
      approveWorld.close();
    }

    // 2. «b» (reject) and human-facing /decide reply retain immediate acceptance without requiring file paths.
    const holdWorld = setupLandingWorld(join(ctx.universeRoot, 'hold'));
    try {
      await holdWorld.tick(61);
      const holdCard = holdWorld.ledger.list({ status: 'open' })[0]!;
      const held = await holdWorld.run(['decide', holdCard.id, 'b', '--auto', '--agent', 'OP', '--delegation', 'sim']);
      assert.equal(held.exitCode, 0, held.stderr);
      assert.equal(holdWorld.ledger.show(holdCard.id).choice, 'b');
      await holdWorld.tick(62);
      assert.equal(holdWorld.asked().length, 0, 'rejected card must not install');
    } finally {
      holdWorld.close();
    }

    const humanWorld = setupLandingWorld(join(ctx.universeRoot, 'human'));
    try {
      await humanWorld.tick(61);
      const humanCard = humanWorld.ledger.list({ status: 'open' })[0]!;
      const slash = createDecideSlashHandler(humanWorld.ledger, () => humanWorld.time(61));
      const listOut = slash([]);
      assert.ok(listOut.includes(humanCard.title));
      const replyOut = slash(['1', 'a']);
      assert.ok(replyOut.startsWith('✓ '), replyOut);
      const decided = humanWorld.ledger.show(humanCard.id);
      assert.equal(decided.status, 'decided');
      assert.equal(decided.choice, 'a');
      assert.equal(decided.decidedBy?.kind, 'human');
      assert.equal(approvalGap(decided, FILES), null);
      await humanWorld.tick(62);
      assert.equal(humanWorld.asked().length, 1, 'human approval must permit installation');
    } finally {
      humanWorld.close();
    }

    ctx.recorder.event('approval.reply', { rejected: true, missing: FILES[1], resubmitted: true, installed: true, humanAccepted: true, holdAccepted: true });
    return { ok: true };
  },
}];
