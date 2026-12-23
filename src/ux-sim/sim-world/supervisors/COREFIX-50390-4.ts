import { strict as assert } from 'node:assert';
import { dirname, join } from 'node:path';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { runGitCommand } from '../../../git-fs/runner.js';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { runLanding } from '../../../loops/rail-landing-node.js';
import { landingPolicy } from '../../../loops/rail-landing-policy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50390-4',
  title: 'Card display shows 0 of 0 initially and counts only actual default installs with rejects in denominator',
  async run(ctx) {
    const root = mkdtempSync(join(isInsideOpsRoot(ctx.universeRoot) ? '/tmp' : ctx.universeRoot, 'corefix-50390-4-'));
    try {
      const repo = join(root, 'repo.git');
      const seatState = join(root, 'seat');
      mkdirSync(root, { recursive: true });
      mkdirSync(repo, { recursive: true });
      mkdirSync(seatState, { recursive: true });

      const at = (m: number) => new Date(Date.UTC(2026, 11, 22, 0, m));
      let now = at(-1);
      const git = (...args: string[]) => {
        const r = runGitCommand(repo, ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
          { env: { ...process.env, GIT_COMMITTER_DATE: now.toISOString(), GIT_AUTHOR_DATE: now.toISOString() } });
        if (r.status) throw new Error(r.stderr);
        return r.stdout.trim();
      };
      const land = (m: number, path: string) => {
        now = at(m);
        mkdirSync(dirname(join(repo, path)), { recursive: true });
        writeFileSync(join(repo, path), String(m));
        git('add', path);
        git('commit', '-qm', path);
        git('update-ref', 'refs/remotes/origin/main', 'HEAD');
        const head = git('rev-parse', 'HEAD');
        mkdirSync(join(root, 'land-rail'), { recursive: true });
        writeFileSync(join(root, 'land-rail/main-status.json'), JSON.stringify({ status: 'green', head, checkedAt: '2026-12-22T00:00:00Z', failingChecks: [], fixPr: 7 }));
        return head;
      };

      git('init', '-qb', 'main');
      git('remote', 'add', 'origin', repo);
      let installed = land(-1, 'README.md');
      const done = join(root, 'ops-graphs/rail.done');
      mkdirSync(dirname(done), { recursive: true });
      writeFileSync(done, '');
      utimesSync(done, at(-150), at(-150));

      const p = landingPolicy();
      const graphId = 'sim';
      const io = { stateRoot: root, policy: loadIncidentPolicy().policy! };
      const ledger = new DecisionLedger({ stateDir: root, now: () => now, repoRoot: repo, releaseRoot: root });
      const facts = resolveFacts({
        policy: null,
        actors: [{ id: 'host:hq', kind: 'host', host: 'hq', declaredState: 'on', state: 'on', reason: null,
          meta: { tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy' } }],
      });

      // 1. First card with 0 prior history must show 0 of the last 0 questions.
      const sha1 = land(0, 'src/db/migrate.ts');
      now = at(p.spacing_min);
      const q1 = runLanding({ graphId, stage: 'live', window: 'w1', attempt: 1, shadowDir: root, vars: { stateRoot: root, seatState } }, now, { commit: installed }, io);
      const card1 = 'card' in q1 ? q1.card : undefined;
      assert.ok(card1);
      assert.match(ledger.show(card1).scqa.c, /0 of the last 0 questions in 30 days were installed by default with nobody reading/u);

      // q1 times out by default, but the rail install FAILS (not installed).
      now = at(p.spacing_min + p.council.deadline_min);
      const d1 = runLanding({ graphId, stage: 'live', window: 'w2', attempt: 1, shadowDir: root, vars: { stateRoot: root, seatState } }, now, { commit: installed }, io);
      assert.equal('decision' in d1 ? d1.decision : undefined, 'council-timeout-default');
      await railLedgerRun([], {
        stateRoot: root, host: 'hq', env: { ELANOUS_ACTOR: 'OP', ELANOUS_WHY: 'fail' },
        out: () => {}, err: () => {}, railAllowed: () => true, readWorldFacts: () => facts,
        installHost: async () => ({ ok: false, installedSha: null, detail: 'ssh down' }),
      }, { worldHosts: true, railDir: join(root, 'rail1'), pin: sha1 });

      // 2. Second card is REJECTED (must be in denominator `asked`).
      installed = land(p.spacing_min + p.council.deadline_min + 1, 'README.md');
      const sha2 = land(p.spacing_min + p.council.deadline_min + 2, 'src/db/migrate.ts');
      now = at(p.spacing_min * 2 + p.council.deadline_min + 2);
      const q2 = runLanding({ graphId, stage: 'live', window: 'w3', attempt: 1, shadowDir: root, vars: { stateRoot: root, seatState } }, now, { commit: installed }, io);
      const card2 = 'card' in q2 ? q2.card : undefined;
      assert.ok(card2);
      ledger.decide(card2, 'b', { kind: 'auto', agent: 'OP', delegation: 'sim' }, 'hold');
      now = at(p.spacing_min * 2 + p.council.deadline_min + 3);
      const d2 = runLanding({ graphId, stage: 'live', window: 'w4', attempt: 1, shadowDir: root, vars: { stateRoot: root, seatState } }, now, { commit: installed }, io);
      assert.equal('decision' in d2 ? d2.decision : undefined, 'reject');

      // 3. Third card times out by default AND its rail install SUCCEEDS.
      const sha3 = land(p.spacing_min * 2 + p.council.deadline_min + 3, 'src/db/migrate.ts');
      now = at(p.spacing_min * 3 + p.council.deadline_min + 3);
      const q3 = runLanding({ graphId, stage: 'live', window: 'w5', attempt: 1, shadowDir: root, vars: { stateRoot: root, seatState } }, now, { commit: installed }, io);
      const card3 = 'card' in q3 ? q3.card : undefined;
      assert.ok(card3);
      now = at(p.spacing_min * 3 + p.council.deadline_min * 2 + 3);
      const d3 = runLanding({ graphId, stage: 'live', window: 'w6', attempt: 1, shadowDir: root, vars: { stateRoot: root, seatState } }, now, { commit: installed }, io);
      assert.equal('decision' in d3 ? d3.decision : undefined, 'council-timeout-default');
      const rc3 = await railLedgerRun([], {
        stateRoot: root, host: 'hq', env: { ELANOUS_ACTOR: 'OP', ELANOUS_WHY: 'ok' },
        out: () => {}, err: () => {}, railAllowed: () => true, readWorldFacts: () => facts,
        installHost: async c => ({ ok: true, installedSha: c.sha }),
      }, { worldHosts: true, railDir: join(root, 'rail3'), pin: sha3 });
      assert.equal(rc3, 0);
      installed = sha3;

      // 4. Fourth card must show 1 of the last 3 questions (1 installed default, 3 asked including failed + reject + ok).
      land(p.spacing_min * 3 + p.council.deadline_min * 2 + 4, 'src/db/migrate.ts');
      now = at(p.spacing_min * 4 + p.council.deadline_min * 2 + 4);
      const q4 = runLanding({ graphId, stage: 'live', window: 'w7', attempt: 1, shadowDir: root, vars: { stateRoot: root, seatState } }, now, { commit: installed }, io);
      const card4 = 'card' in q4 ? q4.card : undefined;
      assert.ok(card4);
      const contextText = ledger.show(card4).scqa.c;
      ctx.recorder.event('unread-defaults-card', { contextText, sha2 });
      assert.match(contextText, /1 of the last 3 questions in 30 days were installed by default with nobody reading/u);
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error instanceof Error ? error.stack ?? error.message : error), 'unread defaults count');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
