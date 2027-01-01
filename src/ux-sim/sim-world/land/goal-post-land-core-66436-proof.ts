import { mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createAppGitRepo, readCommitKey, COMMIT_KEY_HEADER } from '../../../app-card/on-commit.js';
import { handleMyApps } from '../../../app-card/routes.js';
import { setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { setAppSecretValue } from '../../../nexus/config/secrets/file-backend.js';
import { useBackend } from '../../../nexus/config/secrets/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-66436-PROOF',
  title: 'App commit build masks vault values in retained logs',
  async run(ctx) {
    const root = ctx.universeRoot;
    const repoDir = join(root, 'apps', 'notes');
    setElanousConfigDir(join(root, 'config'));
    useBackend('file');
    try {
      await setAppSecretValue('app/notes/DOOR', 'maple-pond-7391');
      mkdirSync(repoDir, { recursive: true });
      const created = await createAppGitRepo({ repoDir, notifyUrl: 'http://127.0.0.1/v1/my-apps/page%3Anotes/commit' });
      if (!created.created) return simWorldFailure('Expected an isolated app repository.', 'repo-not-created');
      symlinkSync('/outside', join(repoDir, 'maple-pond-7391'));
      const git = (...args: string[]) => {
        const result = Bun.spawnSync(['git', '-C', repoDir, ...args], { stdout: 'pipe', stderr: 'pipe' });
        if (result.exitCode !== 0) throw new Error('synthetic app git command failed');
        return result.stdout.toString().trim();
      };
      git('add', 'maple-pond-7391');
      git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-q', '-m', 'fixture');
      const sha = git('rev-parse', 'HEAD');
      const key = readCommitKey(repoDir);
      if (!key) return simWorldFailure('Expected a commit hook key.', 'missing-hook-key');
      const source = { root, host: { slugs: [], getManifest: () => undefined }, lifecycles: () => [],
        versions: () => ({ list: () => [], get: () => null, checkpoint: () => { throw new Error('unexpected'); }, close: () => {} }) };
      const response = await handleMyApps(new Request('http://localhost/v1/my-apps/page%3Anotes/commit', {
        method: 'POST', headers: { [COMMIT_KEY_HEADER]: key }, body: JSON.stringify({ branch: 'main', commitSha: sha }),
      }), source);
      if (response.status !== 201) return simWorldFailure('Expected the real commit route to build.', 'commit-route-failed');
      const body = await response.json() as { result: { status: string; buildLog: string; buildLogRunId: string } };
      const retained = readFileSync(join(root, 'app-commit-builds', 'notes.json'), 'utf8');
      const disk = readFileSync(join(root, 'logs', 'notes', body.result.buildLogRunId, 'current.jsonl'), 'utf8');
      for (const text of [body.result.buildLog, retained, disk]) {
        if (text.includes('maple-pond-7391') || !text.includes('[redacted · 15 characters]') || !text.includes('Not built:'))
          return simWorldFailure('Expected the real build refusal to retain its ordinary text and mask the app vault value.', 'build-log-unprotected');
      }
      if (body.result.status !== 'failed') return simWorldFailure('Expected the unsafe link build to fail.', 'build-not-failed');
      return { ok: true };
    } finally { resetElanousConfigDir(); }
  },
}];
