import { strict as assert } from 'node:assert';
import { dirname, join, resolve } from 'node:path';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { runGitCommand } from '../../../git-fs/runner.js';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { veto } from '../../../loops/rail-council.js';
import { decisions } from '../../../loops/rail-landing.js';
import { runLanding } from '../../../loops/rail-landing-node.js';
import { landingPolicy } from '../../../loops/rail-landing-policy.js';
import { triggerEventLedgerPath } from '../../../loops/trigger-events.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50390-2',
  title: 'runLanding and veto are serialized by the council lock so an approval cannot overwrite a veto',
  async run(ctx) {
    const root = mkdtempSync(join(isInsideOpsRoot(ctx.universeRoot) ? '/tmp' : ctx.universeRoot, 'corefix-50390-2-'));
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

      // Seat OP approves the card; before runLanding records it, another process holds rail-council.lock to veto.
      const ledger = new DecisionLedger({ stateDir: root, now: () => now, repoRoot: repo, releaseRoot: root });
      ledger.decide(card, 'a', { kind: 'auto', agent: 'OP', delegation: 'sim' }, 'src/secret/codex-cli-mirror.ts');

      const lockPath = join(root, 'loops/rail-council.lock');
      const lockFileMod = resolve(import.meta.dir, '../../../storage/file-lock.ts');
      const child = Bun.spawn([process.execPath, '-e', `
        import { withFileLockSync } from ${JSON.stringify(lockFileMod)};
        import { writeFileSync } from 'node:fs';
        withFileLockSync(${JSON.stringify(lockPath)}, () => {
          console.log('LOCKED');
          const end = Date.now() + 180;
          while (Date.now() < end) {}
          writeFileSync(${JSON.stringify(join(root, 'lock-released'))}, String(Date.now()));
        });
      `], { stdout: 'pipe', stderr: 'pipe' });

      const reader = child.stdout.getReader();
      let buf = '';
      while (!buf.includes('LOCKED')) {
        const { value, done: eof } = await reader.read();
        if (eof) break;
        buf += new TextDecoder().decode(value);
      }
      assert.ok(buf.includes('LOCKED'), 'lock holder did not start');

      // runLanding must block on rail-council.lock until the holder releases it.
      now = at(p.spacing_min + 1);
      runLanding({ graphId, stage: 'live', window: 'w2', attempt: 1, shadowDir: root, vars: { stateRoot: root, seatState } }, now, { commit: base }, io);
      const releasedAfterRun = existsSync(join(root, 'lock-released'));
      await child.exited;
      assert.ok(releasedAfterRun, 'runLanding ran outside rail-council.lock while the council lock was held');

      // When veto runs after w2, the veto wins in decisions(root) and no host write happens.
      const res = veto(root, ledger, { card, seat: 'TC', why: 'stop before install' }, now);
      assert.equal(res.outcome, 'stopped');
      now = at(p.spacing_min + 2);
      runLanding({ graphId, stage: 'live', window: 'w3', attempt: 1, shadowDir: root, vars: { stateRoot: root, seatState } }, now, { commit: base }, io);

      const decisionRows = readFileSync(decisions(root), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as { decision?: string });
      assert.equal(decisionRows.at(-1)?.decision, 'reject');
      const eventsPath = triggerEventLedgerPath(root);
      const events = existsSync(eventsPath) ? readFileSync(eventsPath, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
      assert.equal(events.filter(e => e.topic === 'rail.now').length, 1);

      const written: string[] = [];
      const facts = resolveFacts({
        policy: null,
        actors: [{ id: 'host:hq', kind: 'host', host: 'hq', declaredState: 'on', state: 'on', reason: null,
          meta: { tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy' } }],
      });
      const rc = await railLedgerRun([], {
        stateRoot: root, host: 'hq', env: { ELANOUS_ACTOR: 'OP', ELANOUS_WHY: 'install' },
        out: () => {}, err: () => {}, railAllowed: () => true, readWorldFacts: () => facts,
        installHost: async c => { written.push(c.sha); return { ok: true, installedSha: c.sha }; },
      }, { worldHosts: true, railDir: join(root, 'rail'), pin: target });

      ctx.recorder.event('serialized-veto', { releasedAfterRun, rc, written });
      assert.equal(rc, 78);
      assert.deepEqual(written, []);
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error instanceof Error ? error.stack ?? error.message : error), 'council lock serialization');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
