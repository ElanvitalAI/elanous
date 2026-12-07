// FINISH-RATE-GH-CWD-E4: exercise the real measureFinish -> defaultRunGh cwd path.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { measureFinish } from '../../../loops/orchestrator/finish-rate.js';
import { resolveDevRepoRoot } from '../../../loops/throughput-controller-live.js';
import { _setCliBinSearchForTesting } from '../../../storage/cli-bin.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TA-FINISH-RATE-CWD',
  title: 'installed cwd uses resolved development repo for gh; missing repo is unmeasured',
  async run(ctx) {
    const root = join(ctx.universeRoot, `finish-cwd-${ctx.seed}`);
    const installed = join(root, 'installed');
    const repo = join(root, 'dev-repo');
    const home = join(root, 'home');
    const log = join(root, 'gh-cwd.log');
    const gh = join(root, 'gh');
    for (const dir of [installed, repo, home]) mkdirSync(dir, { recursive: true });
    // gh is a fake executable, not a runGh injection: execFileSync and its cwd remain real.
    writeFileSync(gh, `#!/bin/sh\npwd >> "$FINISH_CWD_LOG"\ncase "$*" in\n  *'--state merged'*) printf '%s\\n' '[{"number":7,"headRefName":"self-impl/example","mergedAt":"2026-12-02T01:00:00.000Z"}]' ;;\n  *) printf '%s\\n' '[]' ;;\nesac\n`, { mode: 0o755 });
    const previousCwd = process.cwd();
    const oldLog = process.env.FINISH_CWD_LOG;
    const now = new Date('2026-12-02T02:00:00.000Z');
    const listStarts = () => ({ starts: [{ runId: 'literal-run', startedAt: '2026-12-02T00:30:00.000Z' }], unreadable: [] });
    try {
      process.chdir(installed);
      process.env.FINISH_CWD_LOG = log;
      _setCliBinSearchForTesting(() => [gh]);
      const resolve = (available: boolean) => resolveDevRepoRoot({
        env: available ? { NODE_ENV: 'test', ELANOUS_REPO: repo } : { NODE_ENV: 'test' }, configPath: () => null,
        codeRoot: () => installed, home, isRepo: path => available && path === repo,
      });
      const normal = measureFinish({ resolveRepo: () => resolve(true), listStarts }, now);
      const calls = readFileSync(log, 'utf8').trim().split('\n');
      ctx.recorder.event('ta:finish-rate-cwd', { phase: 'normal', calls, landed: normal.landed, reasons: normal.reasons });
      if (normal.landed !== 1 || normal.reasons.landed || calls.length !== 3 || calls.some(cwd => realpathSync(cwd) !== realpathSync(repo)))
        return { ok: false, reason: 'normal-cwd', diff: `expected landed=1 and 3 calls in ${repo}; got ${JSON.stringify({ normal, calls })}` };
      const edge = measureFinish({ resolveRepo: () => resolve(false), listStarts }, now);
      const after = readFileSync(log, 'utf8').trim().split('\n');
      ctx.recorder.event('ta:finish-rate-cwd', { phase: 'edge', landed: edge.landed, reasons: edge.reasons, calls: after });
      if (edge.landed !== null || edge.reasons.landed !== 'repo unavailable' || after.length !== 3)
        return { ok: false, reason: 'missing-repo', diff: `expected landed=null, reason=repo unavailable, no extra gh calls; got ${JSON.stringify({ edge, after })}` };
      return { ok: true };
    } finally {
      _setCliBinSearchForTesting(null);
      process.chdir(previousCwd);
      if (oldLog === undefined) delete process.env.FINISH_CWD_LOG;
      else process.env.FINISH_CWD_LOG = oldLog;
    }
  },
}];
