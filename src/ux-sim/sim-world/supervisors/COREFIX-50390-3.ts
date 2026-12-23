import { strict as assert } from 'node:assert';
import { dirname, join } from 'node:path';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { runGitCommand } from '../../../git-fs/runner.js';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { beginInstallWrites, veto } from '../../../loops/rail-council.js';
import { runLanding } from '../../../loops/rail-landing-node.js';
import { landingPolicy } from '../../../loops/rail-landing-policy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50390-3',
  title: 'Veto arriving right before the first host write stops the install',
  async run(ctx) {
    const root = mkdtempSync(join(isInsideOpsRoot(ctx.universeRoot) ? '/tmp' : ctx.universeRoot, 'corefix-50390-3-'));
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
      const base = land(-1, 'README.md');
      const done = join(root, 'ops-graphs/rail.done');
      mkdirSync(dirname(done), { recursive: true });
      writeFileSync(done, '');
      utimesSync(done, at(-150), at(-150));

      const target = land(0, 'src/secret/codex-cli-mirror.ts');
      const p = landingPolicy();
      const graphId = 'sim';
      now = at(p.spacing_min);
      const io = { stateRoot: root, policy: loadIncidentPolicy().policy! };
      const asked = runLanding({ graphId, stage: 'live', window: 'w1', attempt: 1, shadowDir: root, vars: { stateRoot: root, seatState } }, now, { commit: base }, io);
      const card = 'card' in asked ? asked.card : undefined;
      assert.ok(card);

      const ledger = new DecisionLedger({ stateDir: root, now: () => now, repoRoot: repo, releaseRoot: root });
      ledger.decide(card, 'a', { kind: 'auto', agent: 'OP', delegation: 'sim' }, 'src/secret/codex-cli-mirror.ts');
      now = at(p.spacing_min + 1);
      const approved = runLanding({ graphId, stage: 'live', window: 'w2', attempt: 1, shadowDir: root, vars: { stateRoot: root, seatState } }, now, { commit: base }, io);
      assert.equal('decision' in approved ? approved.decision : undefined, 'council-approve');

      const written: string[] = [];
      const errs: string[] = [];
      const facts = resolveFacts({
        policy: null,
        actors: [{ id: 'host:hq', kind: 'host', host: 'hq', declaredState: 'on', state: 'on', reason: null,
          meta: { tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy' } }],
      });

      // 1. beginInstallWrites must synchronize `writing` with the start of the first host write under the lock.
      let firstWriteStarted = false;
      let lockHeldDuringWrite = false;
      const stop = beginInstallWrites(root, target, () => {
        firstWriteStarted = true;
        lockHeldDuringWrite = existsSync(join(root, 'loops/rail-council.lock'));
      }, now);
      assert.equal(stop, null);
      assert.ok(firstWriteStarted, 'beginInstallWrites must invoke the first-write callback under the lock');
      assert.ok(lockHeldDuringWrite, 'rail-council.lock must be held when the first host write starts');

      // 2. A veto arriving after the first write started is too-late.
      const late = veto(root, ledger, { card, seat: 'TC', why: 'after first write' }, now);
      assert.equal(late.outcome, 'too-late');

      // 3. In a fresh state where no host write has started yet, a veto right before railLedgerRun's first host write stops it.
      const root2 = mkdtempSync(join(isInsideOpsRoot(ctx.universeRoot) ? '/tmp' : ctx.universeRoot, 'corefix-50390-3b-'));
      try {
        const repo2 = join(root2, 'repo.git');
        const seat2 = join(root2, 'seat');
        mkdirSync(repo2, { recursive: true });
        mkdirSync(seat2, { recursive: true });
        const git2 = (...args: string[]) => {
          const r = runGitCommand(repo2, ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
            { env: { ...process.env, GIT_COMMITTER_DATE: now.toISOString(), GIT_AUTHOR_DATE: now.toISOString() } });
          if (r.status) throw new Error(r.stderr);
          return r.stdout.trim();
        };
        const land2 = (m: number, path: string) => {
          now = at(m);
          mkdirSync(dirname(join(repo2, path)), { recursive: true });
          writeFileSync(join(repo2, path), String(m));
          git2('add', path);
          git2('commit', '-qm', path);
          git2('update-ref', 'refs/remotes/origin/main', 'HEAD');
          const head = git2('rev-parse', 'HEAD');
          mkdirSync(join(root2, 'land-rail'), { recursive: true });
          writeFileSync(join(root2, 'land-rail/main-status.json'), JSON.stringify({ status: 'green', head, checkedAt: '2026-12-22T00:00:00Z', failingChecks: [], fixPr: 7 }));
          return head;
        };
        git2('init', '-qb', 'main');
        git2('remote', 'add', 'origin', repo2);
        const base2 = land2(-1, 'README.md');
        const done2 = join(root2, 'ops-graphs/rail.done');
        mkdirSync(dirname(done2), { recursive: true });
        writeFileSync(done2, '');
        utimesSync(done2, at(-150), at(-150));
        const target2 = land2(0, 'src/secret/codex-cli-mirror.ts');
        now = at(p.spacing_min);
        const io2 = { stateRoot: root2, policy: loadIncidentPolicy().policy! };
        const asked2 = runLanding({ graphId, stage: 'live', window: 'w1', attempt: 1, shadowDir: root2, vars: { stateRoot: root2, seatState: seat2 } }, now, { commit: base2 }, io2);
        const card2 = 'card' in asked2 ? asked2.card : undefined;
        assert.ok(card2);
        const ledger2 = new DecisionLedger({ stateDir: root2, now: () => now, repoRoot: repo2, releaseRoot: root2 });
        ledger2.decide(card2, 'a', { kind: 'auto', agent: 'OP', delegation: 'sim' }, 'src/secret/codex-cli-mirror.ts');
        now = at(p.spacing_min + 1);
        const approved2 = runLanding({ graphId, stage: 'live', window: 'w2', attempt: 1, shadowDir: root2, vars: { stateRoot: root2, seatState: seat2 } }, now, { commit: base2 }, io2);
        assert.equal('decision' in approved2 ? approved2.decision : undefined, 'council-approve');

        const vetoResult = veto(root2, ledger2, { card: card2, seat: 'TC', why: 'stop before first write' }, now);
        assert.equal(vetoResult.outcome, 'stopped');
        const rc = await railLedgerRun([], {
          stateRoot: root2, host: 'hq', env: { ELANOUS_ACTOR: 'OP', ELANOUS_WHY: 'install' },
          out: () => {}, err: l => errs.push(l), railAllowed: () => true, readWorldFacts: () => facts,
          installHost: async c => { written.push(c.sha); return { ok: true, installedSha: c.sha }; },
        }, { worldHosts: true, railDir: join(root2, 'rail'), pin: target2 });

        ctx.recorder.event('veto-before-first-write', { firstWriteStarted, lockHeldDuringWrite, vetoResult, rc, written });
        assert.equal(rc, 78, `expected rc=78, got ${rc}`);
        assert.deepEqual(written, []);
      } finally {
        rmSync(root2, { recursive: true, force: true });
      }
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error instanceof Error ? error.stack ?? error.message : error), 'veto before first host write');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
