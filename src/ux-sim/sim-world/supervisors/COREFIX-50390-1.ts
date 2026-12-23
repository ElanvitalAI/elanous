import { strict as assert } from 'node:assert';
import { dirname, join } from 'node:path';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { runGitCommand } from '../../../git-fs/runner.js';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { veto } from '../../../loops/rail-council.js';
import { runLanding } from '../../../loops/rail-landing-node.js';
import { landingPolicy } from '../../../loops/rail-landing-policy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50390-1',
  title: 'Veto on an open card blocks manual install of the card range end SHA even when batch end differs',
  async run(ctx) {
    const root = mkdtempSync(join(isInsideOpsRoot(ctx.universeRoot) ? '/tmp' : ctx.universeRoot, 'corefix-50390-1-'));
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

      // batch ends at opsSha; pair ends at mainSha (a trailing docs commit makes them differ).
      const opsSha = land(0, 'src/secret/codex-cli-mirror.ts');
      const mainSha = land(1, 'README.md');
      assert.notEqual(opsSha, mainSha);

      const p = landingPolicy();
      now = at(p.spacing_min);
      const io = { stateRoot: root, policy: loadIncidentPolicy().policy! };
      const graphId = 'sim';
      const landing = runLanding({ graphId, stage: 'live', window: 'w1', attempt: 1, shadowDir: root, vars: { stateRoot: root, seatState } }, now, { commit: base }, io);
      const card = 'card' in landing ? landing.card : undefined;
      assert.ok(card, 'expected an open council card');

      const ledger = new DecisionLedger({ stateDir: root, now: () => now, repoRoot: repo, releaseRoot: root });
      const res = veto(root, ledger, { card, seat: 'GUARDIAN', why: 'key path unread' }, now);
      assert.equal(res.outcome, 'stopped');

      const railDir = join(root, 'rail');
      const errs: string[] = [];
      const written: string[] = [];
      const facts = resolveFacts({
        policy: null,
        actors: [{ id: 'host:hq', kind: 'host', host: 'hq', declaredState: 'on', state: 'on', reason: null,
          meta: { tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy' } }],
      });
      const rc = await railLedgerRun([], {
        stateRoot: root, host: 'hq', env: { ELANOUS_ACTOR: 'OP', ELANOUS_WHY: 'manual install' },
        out: () => {}, err: l => errs.push(l), railAllowed: () => true, readWorldFacts: () => facts,
        installHost: async c => { written.push(c.sha); return { ok: true, installedSha: c.sha }; },
      }, { worldHosts: true, railDir, pin: mainSha });

      ctx.recorder.event('manual-install-after-veto', { rc, written, errs });
      assert.equal(rc, 78, `expected rc=78, got ${rc} (written=${written.join(',')})`);
      assert.deepEqual(written, []);
      assert.match(errs.join('\n'), /vetoed by the council: GUARDIAN: key path unread/u);
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error instanceof Error ? error.stack ?? error.message : error), 'open card veto');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
