// SIM-WORLD supervisors · TRAIN-CLEANUP-COMPLETION-RECORD (0.4.12 P1):
// Verifies across seeds 1-5 & both engines (legacy + graph):
//   1) Detached cleanup returns immediately without blocking the verdict path
//   2) Injected SSH failure (rc=255), command failure (rc=17+seed), timeout (rc=124), and success (rc=0)
//      are durably recorded into tmp-cleanup.json with status & timed_out fields
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const BATCH_SCRIPT = join(REPO, 'scripts/train/legacy/train-batch-live.py');
const POLICY_PATH = join(REPO, 'graphs/policies/train-cleanup-completion.yaml');

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

const PY_SIM = String.raw`
import importlib.util, json, sys, time
from pathlib import Path

spec = importlib.util.spec_from_file_location('tbl', sys.argv[1])
m = importlib.util.module_from_spec(spec)
sys.modules['tbl'] = m
spec.loader.exec_module(m)

art = Path(sys.argv[2])
seed = int(sys.argv[3])
fail_rc = 17 + seed
m.DETACH_SSH_OPTIONS = []

def fake_ssh(host, text, **k):
    if host == f'host-ok-{seed}':
        return ['sh', '-c', 'exit 0']
    if host == f'host-ssh-{seed}':
        return ['sh', '-c', 'exit 255']
    if host == f'host-err-{seed}':
        return ['sh', '-c', f'exit {fail_rc}']
    return ['sh', '-c', 'sleep 20']

m.ssh_remote_command = fake_ssh
t0 = time.monotonic()
m.run_detached_cleanups(
    art,
    [{'host': f'host-ok-{seed}', 'path': '/tmp/a.bundle'}, {'host': f'host-ssh-{seed}', 'path': '/tmp/b.bundle'}],
    [{'host': f'host-err-{seed}', 'worktree': '/home/builders/workspace/seat-state/OP/train-artifacts/batch-1/integration-primary',
      'bundle': '/tmp/c.bundle', 'refs': ['refs/opt-train/1/primary/9']}],
    [{'host': f'host-to-{seed}', 'tmp': '/home/builders/.etb/0123456789',
      'art': '/home/builders/workspace/seat-state/OP/train-artifacts/batch-1/primary-art'}],
    lambda *_: None,
    timeout_seconds=0.3,
)
elapsed_ms = int((time.monotonic() - t0) * 1000)
m.wait_detached_cleanup_watchers(timeout=5.0)
print(json.dumps({'elapsed_ms': elapsed_ms, 'fail_rc': fail_rc}))
`;

async function runTrainCleanupCompletionRecord(
  ctx: SimWorldScenarioContext,
): Promise<SimWorldScenarioOutcome> {
  const artDir = join(ctx.universeRoot, `train-cleanup-${ctx.engine}-${ctx.seed}`);
  mkdirSync(artDir, { recursive: true });
  const run = spawnSync('python3', ['-I', '-c', PY_SIM, BATCH_SCRIPT, artDir, String(ctx.seed)], {
    encoding: 'utf8',
  });
  if (run.status !== 0) {
    return fail('python-driver-failed', { status: run.status, stderr: run.stderr });
  }
  const policy = parseYaml(readFileSync(POLICY_PATH, 'utf8')) as Record<string, number>;
  const meta = JSON.parse(run.stdout) as { elapsed_ms: number; fail_rc: number };
  if (meta.elapsed_ms >= policy.verdict_budget_ms!) {
    return fail('verdict-path-blocked', meta);
  }

  const saved = JSON.parse(readFileSync(join(artDir, 'tmp-cleanup.json'), 'utf8')) as {
    bundle: Array<Record<string, unknown>>;
    integration: Array<Record<string, unknown>>;
    tmp: Array<Record<string, unknown>>;
  };
  const byHost = new Map<string, Record<string, unknown>>();
  for (const row of [...saved.bundle, ...saved.integration, ...saved.tmp]) {
    byHost.set(String(row.host), row);
  }

  const okRow = byHost.get(`host-ok-${ctx.seed}`);
  const sshRow = byHost.get(`host-ssh-${ctx.seed}`);
  const errRow = byHost.get(`host-err-${ctx.seed}`);
  const toRow = byHost.get(`host-to-${ctx.seed}`);

  if (okRow?.completed !== true || okRow?.status !== 'ok' || okRow?.rc !== 0) {
    return fail('ok-row-mismatch', okRow);
  }
  if (sshRow?.completed !== true || sshRow?.status !== 'ssh-failed' || sshRow?.rc !== 255) {
    return fail('ssh-failed-row-mismatch', sshRow);
  }
  if (errRow?.completed !== true || errRow?.status !== 'failed' || errRow?.rc !== meta.fail_rc) {
    return fail('failed-row-mismatch', errRow);
  }
  if (toRow?.completed !== true || toRow?.status !== 'timeout' || toRow?.timed_out !== true || toRow?.rc !== 124) {
    return fail('timeout-row-mismatch', toRow);
  }

  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-TRAIN-CLEANUP-COMPLETION-RECORD',
    title: 'Detached train cleanup watchers record SSH failures, non-zero exit codes, and timeouts in tmp-cleanup.json without blocking the verdict path',
    run: runTrainCleanupCompletionRecord,
  },
];
