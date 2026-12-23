import { strict as assert } from 'node:assert';
import { dirname, join } from 'node:path';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { runGitCommand } from '../../../git-fs/runner.js';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { runLanding } from '../../../loops/rail-landing-node.js';
import { landingPolicy } from '../../../loops/rail-landing-policy.js';
import { defaultMsgStorePath, openMsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50390-5',
  title: 'Non-council approver receives the uncounted-approval notice directly',
  async run(ctx) {
    const root = mkdtempSync(join(isInsideOpsRoot(ctx.universeRoot) ? '/tmp' : ctx.universeRoot, 'corefix-50390-5-'));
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

      land(0, 'src/db/migrate.ts');
      const p = landingPolicy();
      const graphId = 'sim';
      now = at(p.spacing_min);
      const io = { stateRoot: root, policy: loadIncidentPolicy().policy! };
      const asked = runLanding({ graphId, stage: 'live', window: 'w1', attempt: 1, shadowDir: root, vars: { stateRoot: root, seatState } }, now, { commit: base }, io);
      const card = 'card' in asked ? asked.card : undefined;
      assert.ok(card);

      // A non-council responder (HAND-7) approves the card.
      const responder = 'HAND-7';
      assert.ok(!p.council.members.includes(responder));
      const ledger = new DecisionLedger({ stateDir: root, now: () => now, repoRoot: repo, releaseRoot: root });
      ledger.decide(card, 'a', { kind: 'auto', agent: responder, delegation: 'sim' }, 'src/db/migrate.ts');

      // Run two ticks: the responder must get exactly one gap notice, and p.handoff must not get it.
      now = at(p.spacing_min + 1);
      runLanding({ graphId, stage: 'live', window: 'w2', attempt: 1, shadowDir: root, vars: { stateRoot: root, seatState } }, now, { commit: base }, io);
      now = at(p.spacing_min + 2);
      runLanding({ graphId, stage: 'live', window: 'w3', attempt: 1, shadowDir: root, vars: { stateRoot: root, seatState } }, now, { commit: base }, io);

      const store = openMsgStore(defaultMsgStorePath(root));
      try {
        const toResponder = store.list(responder).filter(m => m.body.includes('is not counted:'));
        const toHandoff = store.list(p.handoff).filter(m => m.body.includes('is not counted:'));
        ctx.recorder.event('gap-notices', { toResponder: toResponder.length, toHandoff: toHandoff.length });
        assert.equal(toResponder.length, 1, `expected 1 gap notice to ${responder}, got ${toResponder.length}`);
        assert.match(toResponder[0]!.body, /is not a council seat/u);
        assert.equal(toHandoff.length, 0, `expected 0 gap notices to ${p.handoff}, got ${toHandoff.length}`);
      } finally {
        store.close();
      }
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error instanceof Error ? error.stack ?? error.message : error), 'non-council responder notice');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
