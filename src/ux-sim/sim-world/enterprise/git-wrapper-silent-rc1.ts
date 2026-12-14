import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GIT-WRAPPER-SILENT-RC1',
  title: 'Git wrapper reports a cause for every failed push',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'git-failure-'));
    const cases = [
      { kind: 'remote', script: "echo 'remote: updates to this branch are forbidden' >&2; exit 1", status: 1, cause: 'remote: updates to this branch are forbidden' },
      { kind: 'hook', script: "echo 'pre-push hook: run the required checks' >&2; exit 1", status: 1, cause: 'pre-push hook: run the required checks' },
      { kind: 'network', script: "echo 'fatal: could not connect to the remote' >&2; exit 128", status: 128, cause: 'fatal: could not connect to the remote' },
      { kind: 'silent', script: 'exit 1', status: 1, cause: '[git] Git exited without a diagnostic' },
    ];
    try {
      for (const { kind, script, status, cause } of cases) {
        writeFileSync(join(root, 'git'), `#!/bin/sh\n[ "$1" = push ] || exit 1\n${script}\n`, { mode: 0o755 });
        const result = await simCli(['git', 'push', 'origin', 'fixture'], {
          mode: 'spawn',
          allowPaths: [['git']],
          stateRoot: root,
          cwd: root,
          env: { PATH: root, HOME: root },
        });
        const ok = result.exitCode === status && result.stderr.split('\n').includes(cause);
        ctx.recorder.event('git-wrapper.failure', { kind, status: result.exitCode, ok });
        if (!ok) return { ok: false, diff: `${kind}: rc=${result.exitCode}; ${result.stderr}` };
      }
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
