import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

const REPO = resolve(import.meta.dir, '../..');
const BATCH_SCRIPT = join(REPO, 'scripts/train/legacy/train-batch-live.py');
const POLICY_PATH = join(REPO, 'graphs/policies/train-cleanup-completion.yaml');

const PYTHON_DRIVER = String.raw`
import importlib.util, json, sys, time
from pathlib import Path

spec = importlib.util.spec_from_file_location('tbl', sys.argv[1])
m = importlib.util.module_from_spec(spec)
sys.modules['tbl'] = m
spec.loader.exec_module(m)

artifacts = Path(sys.argv[2])
mode = sys.argv[3]
m.DETACH_SSH_OPTIONS = []

if mode == 'mixed-failures':
    def fake_ssh(host, text, **k):
        if host == 'h-ok':
            return ['sh', '-c', 'exit 0']
        if host == 'h-ssh-err':
            return ['sh', '-c', 'exit 255']
        if host == 'h-cmd-err':
            return ['sh', '-c', 'exit 42']
        return ['sh', '-c', 'sleep 30']
    m.ssh_remote_command = fake_ssh
    t0 = time.monotonic()
    rec = m.run_detached_cleanups(
        artifacts,
        [{'host': 'h-ok', 'path': '/tmp/ok.bundle'}, {'host': 'h-ssh-err', 'path': '/tmp/ssh.bundle'}],
        [{'host': 'h-cmd-err', 'worktree': '/home/builders/workspace/seat-state/OP/train-artifacts/batch-1/integration-primary',
          'bundle': '/tmp/int.bundle', 'refs': ['refs/opt-train/1/primary/9']}],
        [{'host': 'h-timeout', 'tmp': '/home/builders/.etb/0123456789',
          'art': '/home/builders/workspace/seat-state/OP/train-artifacts/batch-1/primary-art'}],
        lambda *_: None,
        timeout_seconds=0.35,
    )
    elapsed_ms = int((time.monotonic() - t0) * 1000)
    m.wait_detached_cleanup_watchers(timeout=5.0)
    print(json.dumps({'elapsed_ms': elapsed_ms, 'initial': rec}))
`;

describe('TRAIN-CLEANUP-COMPLETION-RECORD (scripts/train/legacy/train-batch-live.py)', () => {
  test('declarative policy YAML loads cleanly with ssh-failed and timeout exit codes', () => {
    const policy = parseYaml(readFileSync(POLICY_PATH, 'utf8')) as Record<string, number>;
    expect(policy.ssh_fail_exit_code).toBe(255);
    expect(policy.timeout_exit_code).toBe(124);
    expect(Number.isInteger(policy.default_completion_timeout_sec)).toBe(true);
  });

  test('records post-start ok, ssh-failed (rc=255), failed (rc=42), and timeout (rc=124) into tmp-cleanup.json without blocking verdict', () => {
    const policy = parseYaml(readFileSync(POLICY_PATH, 'utf8')) as Record<string, number>;
    const root = mkdtempSync(join(tmpdir(), 'train-cleanup-rec-'));
    try {
      const r = spawnSync('python3', ['-I', '-c', PYTHON_DRIVER, BATCH_SCRIPT, root, 'mixed-failures'], {
        encoding: 'utf8',
      });
      if (r.status !== 0) throw new Error(r.stderr || 'python driver failed');
      const driverOut = JSON.parse(r.stdout) as { elapsed_ms: number };
      // Verdict path returns immediately before the 30s timeout child completes.
      expect(driverOut.elapsed_ms).toBeLessThan(policy.verdict_budget_ms!);

      const saved = JSON.parse(readFileSync(join(root, 'tmp-cleanup.json'), 'utf8')) as {
        bundle: Array<Record<string, unknown>>;
        integration: Array<Record<string, unknown>>;
        tmp: Array<Record<string, unknown>>;
      };

      const byHost = new Map<string, Record<string, unknown>>();
      for (const entry of [...saved.bundle, ...saved.integration, ...saved.tmp]) {
        byHost.set(String(entry.host), entry);
      }

      expect(byHost.get('h-ok')).toMatchObject({
        detached: true,
        completed: true,
        rc: 0,
        status: 'ok',
        timed_out: false,
      });
      expect(byHost.get('h-ssh-err')).toMatchObject({
        detached: true,
        completed: true,
        rc: policy.ssh_fail_exit_code,
        status: 'ssh-failed',
        timed_out: false,
      });
      expect(byHost.get('h-cmd-err')).toMatchObject({
        detached: true,
        completed: true,
        rc: 42,
        status: 'failed',
        timed_out: false,
      });
      expect(byHost.get('h-timeout')).toMatchObject({
        detached: true,
        completed: true,
        rc: policy.timeout_exit_code,
        status: 'timeout',
        timed_out: true,
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
