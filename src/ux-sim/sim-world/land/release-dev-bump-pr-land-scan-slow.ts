import { makePrManager, type CmdRunner } from '../../../autopilot/pr-manager.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const patch = `diff --git a/package.json b/package.json
--- a/package.json
+++ b/package.json
@@ -3 +3 @@
-  "version": "0.4.19",
+  "version": "0.4.20-dev.0",
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELEASE-DEV-BUMP-PR-LAND-SCAN-SLOW',
  title: 'Held release version bump avoids scanning 784 open PRs',
  async run(ctx) {
    const branch = `release-version-dev-bump-1797623400000-${ctx.seed}`;
    const title = 'version: 0.4.20-dev.0';
    const backlog = JSON.stringify(Array.from({ length: 784 }, (_, i) => ({
      number: i + 1, state: 'open', draft: false, title: `Peer ${i}`, labels: [],
      head: { ref: `peer-${i}`, sha: 'a'.repeat(40) }, updated_at: '2026-12-19T04:50:00Z',
    })));
    // pr land passes a wrapped command runner to makePrManager. Model a missing
    // bulk projection and 3.5 seconds per sequential REST file request.
    for (const [name, diff, expected] of [['empty', '', 784], ['dev-bump', patch, 0]] as const) {
      let files = 0, pushes = 0, drafts = 0;
      const run: CmdRunner = (cmd, args) => {
        let out = '';
        if (cmd === 'git') {
          if (args.includes('symbolic-ref')) out = `refs/heads/${branch}`;
          if (args.includes('rev-parse')) out = 'b'.repeat(40);
          if (args.includes('diff') && !args.includes('--cached')) out = diff;
          if (args.includes('push')) pushes++;
        } else if (args.some(a => a.includes('/pulls?state=open'))) out = backlog;
        else if (args.some(a => /\/pulls\/\d+\/files\?/.test(a))) {
          files++;
          out = '[{"filename":"unrelated.ts"}]';
        } else if (args.includes('number,changedFiles,files')) out = '[]';
        else if (args[1] === 'create' && args.includes('--draft')) {
          drafts++;
          out = 'https://github.com/example/repo/pull/785';
        }
        return { ok: true, out };
      };
      const result = makePrManager(run).upsertPr({
        worktreePath: ctx.universeRoot, branch, base: 'origin/main', landCurrentHead: true,
        draft: true, title, commitMessage: title, body: 'Set package.json version to 0.4.20-dev.0.',
      });
      const observed = { name, files, modeledScanMs: files * 3500, pushes, drafts, result };
      ctx.recorder.event('release.hold', observed);
      if (!result.ok || result.reused || pushes !== 1 || drafts !== 1 || files !== expected)
        return simWorldFailure(JSON.stringify(observed), `${name}: expected one draft and ${expected} file requests`);
    }
    return { ok: true };
  },
}];
