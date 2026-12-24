import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { makePrManager, type CmdRunner } from '../../../autopilot/pr-manager.js';
import { prPushConflictForecastPath } from '../../../cli/pr-land-overlap-evidence.js';
import { stateDirSourceForChild } from '../../../instance/state-dir-source.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const patch = `diff --git a/package.json b/package.json
--- a/package.json
+++ b/package.json
@@ -3 +3 @@
-  "version": "0.4.19",
+  "version": "0.4.20-dev.0",
`;

export function runCases(seed: number, universeRoot: string, forceColor = false): Record<string, unknown>[] {
    const observations: Record<string, unknown>[] = [];
    const branch = `release-version-dev-bump-1797623400000-${seed}`;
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
          if (args.includes('diff') && !args.includes('--cached')) out = forceColor && !args.includes('--no-color')
            ? diff.replace(/^diff --git .*$/mu, '\x1b[1m$&\x1b[m') : diff;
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
        worktreePath: universeRoot, branch, base: 'origin/main', landCurrentHead: true,
        draft: true, title, commitMessage: title, body: 'Set package.json version to 0.4.20-dev.0.',
      });
      const observed = { name, files, modeledScanMs: files * 3500, pushes, drafts, result };
      observations.push(observed);
      if (!result.ok || result.reused || pushes !== 1 || drafts !== 1 || files !== expected)
        throw new Error(`${name}: expected one draft and ${expected} file requests: ${JSON.stringify(observed)}`);
    }
    return observations;
}

export function heldBumpReplay(forceColor = false): SimWorldScenario['run'] {
  return async ctx => {
    // HOME must be set before the runtime starts: os.homedir() can be cached.
    const stateDir = join(ctx.universeRoot, 'state');
    const code = `import { runCases } from ${JSON.stringify(import.meta.url)}; console.log(JSON.stringify(runCases(Number(process.argv[1]), process.argv[2], ${forceColor})));`;
    const child = spawnSync(process.execPath, ['-e', code, String(ctx.seed), ctx.universeRoot], {
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: ctx.universeRoot,
        ELANOUS_STATE_DIR: stateDir,
        ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(stateDir),
        ELANOUS_CONFIG_DIR: join(ctx.universeRoot, 'config'),
      },
    });
    if (child.status !== 0) return simWorldFailure(child.stderr || String(child.error), 'isolated PR manager process failed');
    const observations: Record<string, unknown>[] = JSON.parse(child.stdout);
    for (const observed of observations) ctx.recorder.event('release.hold', observed);
    let content: string;
    try { content = readFileSync(prPushConflictForecastPath(ctx.universeRoot), 'utf8'); }
    catch { return simWorldFailure('forecast file missing', 'missing isolated held-release-dev-bump forecast'); }
    const rows = content.trim().split('\n').map(line => JSON.parse(line) as { unmeasuredReason?: string });
    if (!rows.some(row => row.unmeasuredReason === 'held-release-dev-bump'))
      return simWorldFailure(JSON.stringify(rows), 'missing isolated held-release-dev-bump forecast');
    return { ok: true };
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELEASE-DEV-BUMP-PR-LAND-SCAN-SLOW',
  title: 'Held release version bump avoids scanning 784 open PRs',
  run: heldBumpReplay(),
}];
