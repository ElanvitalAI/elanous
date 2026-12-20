import { runPushRatchetPreflight } from '../../../git-fs/ratchet-preflight.js';
import { createTempGitRepo } from '../../temp-git-repo.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REPAIR-48736-PROOF',
  title: 'Push refuses an added host and a single commit with no common ancestor',
  async run() {
    const fixture = createTempGitRepo({ branch: 'topic/host', files: { 'src/target.ts': "export const target = 'aws123';\n" } });
    const git = (...args: string[]) => fixture.git(fixture.repo, args).trim();
    try {
      const added = runPushRatchetPreflight(fixture.repo);
      if (added.ok || !added.violations.includes('[host] src/target.ts: 1')) return simWorldFailure(JSON.stringify(added));
      git('checkout', '--orphan', 'topic/root');
      git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'root with host');
      if (git('rev-list', '--count', 'HEAD') !== '1') return simWorldFailure('Expected a single root commit');
      const root = runPushRatchetPreflight(fixture.repo);
      if (root.ok || !root.message?.includes('merge base')) return simWorldFailure(JSON.stringify(root));
      return { ok: true };
    } finally {
      fixture.cleanup();
    }
  },
}];
