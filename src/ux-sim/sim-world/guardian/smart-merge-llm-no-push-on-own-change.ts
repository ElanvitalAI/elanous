import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import { refresh } from '../../../kit/smart-merge/api.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SMART-MERGE-LLM-NO-PUSH-ON-OWN-CHANGE-GUARDIAN',
  title: 'Protect PR additions before pushing an LLM merge',
  async run(ctx) {
    const repo = ctx.universeRoot;
    const run = gitAt(repo);
    const git = (...args: string[]) => {
      const r = run(args);
      assert.equal(r.status, 0, r.stderr);
      return r.stdout.trim();
    };
    const file = 'windows-uv.ts';
    const commit = (body: string) => {
      writeFileSync(join(repo, file), body);
      git('add', file);
      git('commit', '-qm', 'fixture');
      return git('rev-parse', 'HEAD');
    };
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Sim');
    git('config', 'user.email', 'sim@example.invalid');
    git('config', 'commit.gpgsign', 'false');
    git('init', '--bare', '-q', 'remote.git');
    git('remote', 'add', 'origin', join(repo, 'remote.git'));
    const base = commit('installBase();\n');
    const head = commit('installPR();\n');
    git('checkout', '-q', '--detach', base);
    const main = commit('installMain();\n');
    const exercise = async (branch: string, answer: string, prHead = head, target = main) => {
      git('push', '-q', 'origin', target + ':refs/heads/main', prHead + ':refs/heads/' + branch);
      let calls = 0;
      const result = await refresh({ repo, head: prHead, branch, pr: 46890, lockDir: join(repo, 'locks'),
        handBusyCheck: () => null, llm: async () => { calls++; return answer; } });
      const remote = git('--git-dir=remote.git', 'rev-parse', 'refs/heads/' + branch);
      ctx.recorder.event('smart-merge', { branch, calls, result: result.result, changed: remote !== prHead });
      assert.equal(calls, answer ? 1 : 0, JSON.stringify(result));
      return { result, remote };
    };
    try {
      for (const [branch, answer] of [['rewrite', 'installModified();\ninstallMain();\n'], ['drop', 'installMain();\n']] as const) {
        const { result, remote } = await exercise(branch, answer);
        assert.equal(remote, head);
        assert(result.result === 'conflict' && result.ownChangeMoved, JSON.stringify(result));
        assert(result.card.includes('windows-uv.ts:1: installPR();'));
        assert(result.card.includes('the author merges main'));
      }
      const kept = await exercise('keep', 'installPR();\ninstallMain();\n');
      assert(kept.result.result === 'merged' && kept.result.pushed);
      assert.equal(git('show', kept.remote + ':' + file), 'installPR();\ninstallMain();');

      git('checkout', '-q', '--detach', head);
      assert.equal(run(['-c', 'rerere.enabled=true', 'merge', '--no-edit', main]).status, 1);
      writeFileSync(join(repo, file), 'installByHand();\n');
      git('add', file);
      git('-c', 'rerere.enabled=true', 'commit', '-q', '--no-edit');
      const replay = await exercise('replay', '');
      assert(replay.result.result === 'merged');
      assert.deepEqual(replay.result.resolved, [{ path: file, rule: 'rerere' }]);
      assert.equal(git('show', replay.remote + ':' + file), 'installByHand();');

      const imports = commit("import { a } from './x.js';\n");
      const pr = commit("import { a, p } from './x.js';\n");
      git('checkout', '-q', '--detach', imports);
      const target = commit("import { a, m } from './x.js';\n");
      const structural = await exercise('imports', '', pr, target);
      assert(structural.result.result === 'merged');
      assert.deepEqual(structural.result.resolved, [{ path: file, rule: 'inline-insert' }]);
      assert.equal(git('show', structural.remote + ':' + file), "import { a, m, p } from './x.js';");
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error));
    }
  },
}];
