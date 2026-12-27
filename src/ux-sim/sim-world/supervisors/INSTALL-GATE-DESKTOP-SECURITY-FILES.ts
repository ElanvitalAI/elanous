import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { runGitCommand } from '../../../git-fs/runner.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { healthyRailHandlers } from '../../../kit/ops-work/rail-fixture.js';
import { inspectLanding, decisions as landingDecisionsPath } from '../../../loops/rail-landing.js';
import { runLanding } from '../../../loops/rail-landing-node.js';
import { landingPolicy } from '../../../loops/rail-landing-policy.js';
import { triggerEventLedgerPath } from '../../../loops/trigger-events.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TEST_FILE = 'src/ux-sim/sim-world/supervisors/GOAL-RAIL-COUNCIL-ANSWER-KEPT-PROOF.test.ts';
const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const RAIL_CONDITION_GRAPH = resolve(REPO_ROOT, 'graphs/triggers/rail-on-condition.yaml');

const atMin = (m: number) => new Date(Date.UTC(2026, 11, 23, 0, m));

function createSyntheticRepo(universeRoot: string, prefix: string) {
  const baseDir = isInsideOpsRoot(universeRoot) ? '/tmp' : universeRoot;
  mkdirSync(baseDir, { recursive: true });
  const root = mkdtempSync(join(baseDir, prefix));
  const repo = join(root, 'repo.git');
  const seatState = join(root, 'seat');
  mkdirSync(repo, { recursive: true });
  mkdirSync(seatState, { recursive: true });

  let now = atMin(-1);
  const git = (...args: string[]) => {
    const r = runGitCommand(repo, ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
      { env: { ...process.env, GIT_COMMITTER_DATE: now.toISOString(), GIT_AUTHOR_DATE: now.toISOString() } });
    if (r.status) throw new Error(r.stderr);
    return r.stdout.trim();
  };
  const land = (m: number, ...paths: string[]) => {
    now = atMin(m);
    for (const file of paths) {
      mkdirSync(dirname(join(repo, file)), { recursive: true });
      writeFileSync(join(repo, file), String(m));
    }
    git('add', ...paths);
    git('commit', '-qm', paths.join(', '));
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const head = git('rev-parse', 'HEAD');
    mkdirSync(join(root, 'land-rail'), { recursive: true });
    writeFileSync(join(root, 'land-rail/main-status.json'), JSON.stringify({ status: 'green', head, checkedAt: '2026-12-23T00:00:00Z', failingChecks: [], fixPr: 7 }));
    const installablePath = join(root, 'land-rail/installable-main.json');
    const passed: string[] = existsSync(installablePath) ? JSON.parse(readFileSync(installablePath, 'utf8')).passed : [];
    writeFileSync(installablePath, JSON.stringify({ head, at: '2026-12-23T00:00:00Z', since: {}, passed: [...passed, head] }));
    return head;
  };

  git('init', '-qb', 'main');
  git('remote', 'add', 'origin', repo);
  const base = land(-1, 'README.md');
  const done = join(root, 'ops-graphs/rail.done');
  mkdirSync(dirname(done), { recursive: true });
  writeFileSync(done, '');
  utimesSync(done, atMin(-150), atMin(-150));

  const readJsonl = (file: string) => existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(s => JSON.parse(s)) : [];
  const io = { stateRoot: root, policy: loadIncidentPolicy().policy! };

  return {
    root,
    repo,
    seatState,
    base,
    io,
    land,
    head: () => git('rev-parse', 'HEAD'),
    decisions: () => readJsonl(landingDecisionsPath(root)).map((r: { decision?: string }) => r.decision).filter(Boolean),
    railEvents: () => readJsonl(triggerEventLedgerPath(root)).filter((r: { topic?: string }) => r.topic === 'rail.now'),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

/** The scenes run the real rail-on-condition node; it detaches process groups, so they run as their own test file. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'INSTALL-GATE-DESKTOP-SECURITY-FILES',
  title: 'an install that carries a vault page, screen input or update signing file asks the council first',
  async run(ctx) {
    const run = spawnSync('bun', ['test', TEST_FILE, '-t', 'desktop security'], { encoding: 'utf8', timeout: 240_000 });
    const out = (run.stdout ?? '') + (run.stderr ?? ''), pass = Number(/^\s*(\d+) pass$/m.exec(out)?.[1] ?? 0);
    ctx.recorder.event('council-scenes', { file: TEST_FILE, status: run.status, pass });

    const graphId = ctx.scenarioId;
    const policy = landingPolicy();

    // C1: vault-page, password-fill/display, and screen-input approval files all count as security files and wait for an answer.
    for (const [kind, file] of [
      ['vault-page', 'apps/desktop/src/browser-pane.ts'],
      ['password-fill-display', 'src/browser-shared/autofill-canary-sweep.ts'],
      ['screen-input-approval', 'apps/desktop/src/supervised-hand.ts'],
    ] as const) {
      const s = createSyntheticRepo(ctx.universeRoot, `desktop-sec-c1-${kind}-`);
      try {
        s.land(0, file);
        const input = { graphId, stage: 'live' as const, window: `c1-ask-${kind}`, attempt: 1, shadowDir: s.root, vars: { stateRoot: s.root, seatState: s.seatState } };
        const ask = runLanding(input, atMin(policy.spacing_min), { commit: s.base }, s.io);
        assert.ok('card' in ask && ask.card, `C1 (${kind}): expected council card for ${file}, got ${JSON.stringify(ask)}`);
        assert.ok(!('decision' in ask && ask.decision), `C1 (${kind}): expected no install decision before answer for ${file}`);

        const ledger = new DecisionLedger({ stateDir: s.root, now: () => atMin(policy.spacing_min), repoRoot: s.repo, releaseRoot: s.root });
        const openCards = ledger.list({ status: 'open' });
        assert.equal(openCards.length, 1, `C1 (${kind}): expected 1 open card, got ${openCards.length}`);
        const card = ledger.show(openCards[0]!.id);
        assert.ok(card.scqa.c.includes(file), `C1 (${kind}): expected card.scqa.c to mention ${file}`);
        assert.ok(card.answerCheck?.files?.includes(file), `C1 (${kind}): expected card.answerCheck.files to include ${file}`);

        // Past deadline without an answer: still waits, never auto-installs.
        runLanding({ ...input, window: `c1-deadline-${kind}` }, atMin(policy.spacing_min + policy.council.deadline_min), { commit: s.base }, s.io);
        assert.deepEqual(s.decisions(), [], `C1 (${kind}): expected no install decision after deadline without answer`);
        assert.deepEqual(s.railEvents(), [], `C1 (${kind}): expected no rail.now install event before answer`);
        ctx.recorder.event('c1-waits-for-answer', { kind, file, cardId: card.id });
      } finally {
        s.cleanup();
      }
    }

    // C2: one policy list (rail-on-landing.yaml risky.security4_extra) is read by both the landing check and the install card, and every named path exists.
    {
      const extra = policy.risky.security4_extra ?? [];
      assert.ok(extra.length > 0, 'C2: expected non-empty risky.security4_extra policy list');
      const tracked = runGitCommand(REPO_ROOT, ['ls-files', 'apps', 'src', 'graphs']);
      assert.equal(tracked.status, 0, `C2: git ls-files failed: ${tracked.stderr}`);
      const trackedFiles = tracked.stdout.split('\n').filter(Boolean);
      const named = extra
        .filter(g => !g.startsWith('{') && !g.includes('**/*') && /^(apps|src|graphs)\//.test(g))
        .flatMap(g => {
          const braces = /\{(.*)\}/.exec(g);
          return braces ? braces[1]!.split(',').map(n => g.replace(braces[0], n)) : [g];
        });
      const missing = named.filter(g => !trackedFiles.some(f => new Bun.Glob(g).match(f)));
      assert.deepEqual(missing, [], `C2: policy paths missing from repo: ${missing.join(', ')}`);

      const s = createSyntheticRepo(ctx.universeRoot, 'desktop-sec-c2-shared-');
      try {
        const head = s.land(0, 'apps/desktop/src/browser-pane.ts', 'src/browser-shared/autofill-canary-sweep.ts');
        const landing = inspectLanding(s.repo, s.base, head);
        assert.ok(landing.risks.includes('security4'), `C2: expected landing check to classify range as security4, got ${JSON.stringify(landing.risks)}`);
        assert.ok(landing.riskFiles?.includes('apps/desktop/src/browser-pane.ts'), 'C2: expected landing.riskFiles to include browser-pane.ts');
        assert.ok(landing.riskFiles?.includes('src/browser-shared/autofill-canary-sweep.ts'), 'C2: expected landing.riskFiles to include autofill-canary-sweep.ts');

        const ask = runLanding({ graphId, stage: 'live', window: 'c2-shared', attempt: 1, shadowDir: s.root, vars: { stateRoot: s.root, seatState: s.seatState } },
          atMin(policy.spacing_min), { commit: s.base }, s.io);
        assert.ok('card' in ask && ask.card, 'C2: expected install card to be raised');
        const card = new DecisionLedger({ stateDir: s.root }).show(ask.card);
        assert.deepEqual([...(card.answerCheck?.files ?? [])].sort(), [...(landing.riskFiles ?? [])].sort(),
          'C2: expected install card answerCheck.files to match landing check riskFiles from the same policy list');
        ctx.recorder.event('c2-shared-policy-list', { namedCount: named.length, riskFiles: landing.riskFiles });
      } finally {
        s.cleanup();
      }
    }

    // E1: desktop changes touching only layout or text remain pinned (auto-installed without a council card).
    for (const [kind, file] of [
      ['layout-only', 'apps/desktop/src/browser-pane-layout.ts'],
      ['text-only', 'apps/desktop/src/browser-pane-copy-text.ts'],
    ] as const) {
      const s = createSyntheticRepo(ctx.universeRoot, `desktop-sec-e1-${kind}-`);
      try {
        const head = s.land(0, file);
        const landing = inspectLanding(s.repo, s.base, head);
        assert.deepEqual(landing.risks, [], `E1 (${kind}): expected no risk for ${file}, got ${JSON.stringify(landing.risks)}`);
        const res = runLanding({ graphId, stage: 'live', window: `e1-${kind}`, attempt: 1, shadowDir: s.root, vars: { stateRoot: s.root, seatState: s.seatState } },
          atMin(policy.spacing_min), { commit: s.base }, s.io);
        assert.equal('decision' in res ? res.decision : undefined, 'auto', `E1 (${kind}): expected auto decision for ${file}`);
        assert.deepEqual(s.decisions(), ['auto'], `E1 (${kind}): expected decisions=['auto']`);
        assert.equal(s.railEvents().length, 1, `E1 (${kind}): expected 1 rail.now event`);
        ctx.recorder.event('e1-desktop-pinned', { kind, file });
      } finally {
        s.cleanup();
      }
    }

    // U1: the real rail-on-condition graph node sees a range with PR 51488 and 51489's files and raises a card instead of installing.
    {
      const s = createSyntheticRepo(ctx.universeRoot, 'desktop-sec-u1-real-node-');
      try {
        s.land(0, 'apps/desktop/src/browser-pane.ts', 'apps/desktop/src/supervised-hand.ts');
        const input = { graphId, stage: 'live' as const, window: 'u1-51488-51489', attempt: 1, shadowDir: s.root, vars: { stateRoot: s.root, seatState: s.seatState } };
        const state = await runGraph(RAIL_CONDITION_GRAPH, {
          input,
          runId: 'u1-51488-51489',
          quiet: true,
          deps: {
            root: s.root,
            inProcessHandlers: healthyRailHandlers,
            runBash: async (body) => {
              if (!body.includes('rail-on-landing')) throw new Error(`U1: unexpected bash step ${body}`);
              const res = runLanding(input, atMin(policy.spacing_min), { commit: s.base }, s.io);
              return { stdout: JSON.stringify(res), stderr: '', exitCode: 0 };
            },
          },
        });
        assert.equal(state.status, 'done', `U1: expected rail-on-condition graph status 'done', got ${state.status} (${state.reason ?? ''})`);
        const ledger = new DecisionLedger({ stateDir: s.root, now: () => atMin(policy.spacing_min), repoRoot: s.repo, releaseRoot: s.root });
        const openCards = ledger.list({ status: 'open' });
        assert.equal(openCards.length, 1, `U1: expected 1 open council card, got ${openCards.length}`);
        const card = ledger.show(openCards[0]!.id);
        assert.ok(card.scqa.c.includes('apps/desktop/src/browser-pane.ts'), `U1: expected card.scqa.c to contain PR 51488 file; got ${card.scqa.c}`);
        assert.ok(card.scqa.c.includes('apps/desktop/src/supervised-hand.ts'), `U1: expected card.scqa.c to contain PR 51489 file; got ${card.scqa.c}`);
        if (s.railEvents().length !== 0) throw new Error('expected the real rail-on-condition node to install nothing while the card is open; observed ' + JSON.stringify(s.railEvents()));
        if (s.decisions().length !== 0) throw new Error('expected no install decision before the council answer; observed ' + JSON.stringify(s.decisions()));
        ctx.recorder.event('u1-real-node-raises-card', { cardId: card.id });
      } finally {
        s.cleanup();
      }
    }

    if (run.status !== 0 || pass !== 9) return simWorldFailure(out.slice(-3000), 'the desktop security scenes failed');
    return { ok: true };
  },
}];
