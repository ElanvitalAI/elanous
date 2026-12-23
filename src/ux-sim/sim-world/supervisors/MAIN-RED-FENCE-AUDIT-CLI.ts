import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// MAIN-RED-FENCE-AUDIT-CLI — the fence-audit CLI must read the operational
// crontab through the real executable exactly once and perform zero crontab
// writes. The main-red root cause was the test harness stamping the child into
// an isolated universe (ELANOUS_STATE_DIR + --test), so readCrontab() served
// the isolated file instead of the PATH executable. The fixed test runs the
// child as a disposable operational HOME (HOME + --config-dir <HOME>/.elanous);
// this scene exercises that same real entry point end-to-end.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-RED-FENCE-AUDIT-CLI',
  title: 'fence-audit --json reads the operational crontab once and performs zero writes',
  async run(ctx) {
    const repo = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
    const root = mkdtempSync(join(tmpdir(), 'main-red-fence-audit-'));
    const calls = join(root, 'calls');
    const bin = join(root, 'bin');
    const text = '*/5 * * * * bun scripts/steward.ts\n*/6 * * * * hq-fence cron \'bun scripts/steward.ts\'\n';
    try {
      mkdirSync(bin, { recursive: true });
      mkdirSync(join(root, 'graphs'));
      writeFileSync(join(bin, 'crontab'), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${calls}"\nif [ "$1" = '-l' ]; then cat "${join(root, 'crontab')}"; else exit 9; fi\n`, { mode: 0o755 });
      writeFileSync(join(root, 'crontab'), text);
      const prodRoot = join(root, '.elanous');
      const run = spawnElanousSync(['--config-dir', prodRoot, 'hq', 'fence-audit', '--json'], {
        encoding: 'utf8', timeout: 60_000,
        bin: join(repo, 'bin/elanous.mjs'), stateDir: prodRoot, cwd: root,
        env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, HOME: root },
      });
      if (run.status !== 0) return simWorldFailure(`CLI exit ${run.status}\n${(run.stderr ?? '').slice(-1500)}`, 'fence-audit CLI failed');
      const rows = JSON.parse(String(run.stdout)) as Array<{ cron?: string; command?: string; recommendedRole?: string }>;
      const callsRead = readFileSync(calls, 'utf8');
      const crontabUntouched = readFileSync(join(root, 'crontab'), 'utf8') === text;
      ctx.recorder.event('main-red.fence-audit', { exit: run.status, rows: rows.length, calls: callsRead, crontabUntouched });
      if (callsRead !== '-l\n') return simWorldFailure(`crontab invoked ${JSON.stringify(callsRead)} (expected exactly one -l)`, 'read-count');
      if (!crontabUntouched) return simWorldFailure('crontab file content changed during the audit', 'zero-writes');
      const unfenced = rows.find(r => r.cron === '*/5 * * * *' && r.command === 'bun scripts/steward.ts' && r.recommendedRole === 'cron');
      if (!unfenced) return simWorldFailure(`expected the unfenced steward row, got ${JSON.stringify(rows)}`, 'json-rows');
      const testRun = spawnSync('bun', ['test', 'src/hq/fence-audit.test.ts'], {
        cwd: repo, encoding: 'utf8', timeout: 240_000,
      });
      if (testRun.status !== 0) {
        return simWorldFailure(`src/hq/fence-audit.test.ts failed (exit ${testRun.status})\n${(testRun.stderr ?? testRun.stdout ?? '').slice(-1500)}`, 'fence-audit-test');
      }
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
