// Reproduction of failure 64F395B05C0D1686C6B4-232: real --test CLI with isolated cards and fake PR device.
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { addItem, checklistDevVersion } from '../../../release-loop/checklist.js';
import { writeTaskCards, type TaskCard } from '../../../task-agent/task-hand.js';
import { ELANOUS_CLI_ENTRY } from '../../../cli/tasks-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-3BB863BD44522C3F2245',
  title: 'RECOVERY doctor preflight test on main',
  async run(ctx) {
    const root = ctx.universeRoot;
    setElanousConfigDir(root);
    try {
      for (let n = 1; n <= 3; n++) addItem(checklistDevVersion(), { id: `CELL-DOCTOR-LIVE-${n}`, title: `doctor fixture ${n}`, owner: 'TC' });
    } finally { resetElanousConfigDir(); }
    writeTaskCards(join(root, 'task-agent-actions.json'), [1, 2, 3].map((n): TaskCard => ({
      id: `ta-doctor-live-${n}`, text: 'doctor fixture', checklistId: `CELL-DOCTOR-LIVE-${n}`,
      checklistVersion: checklistDevVersion(), createdAt: '2026-10-21T00:00:00Z', status: 'failed',
      runId: `run-doctor-live-${n}`, runChildId: `run-doctor-live-child-${n}`,
      pr: { number: 910 + n, url: `https://github.com/o/r/pull/${910 + n}` },
      history: [{ at: '2026-10-21T01:00:00Z', event: 'failed', runId: `run-doctor-live-${n}` }],
    })));
    const ledger = join(root, 'run-ledger');
    mkdirSync(ledger, { recursive: true });
    for (let n = 1; n <= 3; n++) {
      writeFileSync(join(ledger, `run-doctor-live-child-${n}.jsonl`), JSON.stringify({ runId: `run-doctor-live-child-${n}`, event: 'stop', data: { terminationReason: 'worktree add timeout after 30s' } }) + '\n');
      writeFileSync(join(ledger, `run-doctor-live-${n}.jsonl`), JSON.stringify({ runId: `run-doctor-live-${n}`, event: 'stop', data: { childEvidence: {} } }) + '\n');
    }
    const traffic = join(root, 'traffic.json');
    writeFileSync(traffic, JSON.stringify({ hold: [] }));
    const bin = join(root, 'fake-bin');
    mkdirSync(bin, { recursive: true });
    const fake = join(bin, 'gh');
    writeFileSync(fake, `#!/bin/sh
if [ "$2" = list ]; then printf '[]\\n'; exit 0; fi
case "$3" in
  912) printf '%s\\n' '{"number":912,"state":"OPEN","isDraft":true,"headRefOid":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","changedFiles":1,"files":[{"path":"src/doctor.ts","additions":1,"deletions":0}]}' ;;
  911|913) printf '{"number":%s,"state":"OPEN","isDraft":true,"headRefOid":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","changedFiles":0,"files":[]}\\n' "$3" ;;
  *) exit 1 ;;
esac
`);
    chmodSync(fake, 0o755);
    const env: Record<string, string | undefined> = { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}` };
    delete env.ELANOUS_CONFIG_DIR;
    delete env.ELANOUS_STATE_DIR;
    const decisions: string[] = [];
    for (let n = 1; n <= 3; n++) {
      const child = Bun.spawn([process.execPath, ELANOUS_CLI_ENTRY, `--test=${root}`, 'tasks', 'doctor', `ta-doctor-live-${n}`,
        '--traffic', n === 3 ? join(root, 'unreadable.json') : traffic, '--json'], { cwd: root, env, stdout: 'pipe', stderr: 'pipe' });
      const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      if (code !== 0) return simWorldFailure(`CLI exit ${code}: ${stderr}`, 'doctor CLI failed');
      const lines = stdout.trim().split(/\r?\n/);
      if (lines.length !== 1) return simWorldFailure(`CLI returned ${lines.length} lines`, 'expected one JSON line');
      const report = JSON.parse(lines[0]!);
      ctx.recorder.event('doctor-report', report);
      decisions.push(report.nextAction);
      if (n === 1 && report.nextAction !== 'relaunch') return simWorldFailure(`report: ${lines[0]}`, 'doctor decision differs');
    }
    ctx.recorder.event('doctor-decisions', { decisions });
    if (JSON.stringify(decisions) !== JSON.stringify(['relaunch', 'harvest', 'human']))
      return simWorldFailure(`decisions: ${decisions.join(', ')}`, 'doctor decisions differ from literals');
    return { ok: true };
  },
}];
