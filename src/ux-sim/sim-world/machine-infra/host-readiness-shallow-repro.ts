// HQ-REPO-SHALLOW-MIRROR-PUSH-1 — Reproduce the origin/main shallow-source empty-mirror
// push failure through scripts/fleet/host-readiness.sh under fake transport/host CLIs.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const READINESS_SCRIPT = join(REPO_ROOT, 'scripts/fleet/host-readiness.sh');
const RED_REASON = 'shallow source failed to populate empty mirror without shallow diagnosis';

function runGit(args: readonly string[], env: NodeJS.ProcessEnv, cwd?: string): string {
  const res = spawnSync('git', [...args], { cwd, env, encoding: 'utf8' });
  if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`);
  return (res.stdout ?? '').trim();
}

function readGitCommit(): string | null {
  const res = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' });
  const sha = (res.stdout ?? '').trim();
  return res.status === 0 && /^[0-9a-f]{40}$/u.test(sha) ? sha : null;
}

export interface ShallowMirrorProbe {
  readonly exitCode: number | null;
  readonly verdict: string | null;
  readonly mirrorRow: readonly unknown[] | null;
  readonly shallowCommitCount: string;
  readonly stderr: string;
}

export function runShallowMirrorProbe(root: string): ShallowMirrorProbe {
  const home = join(root, 'home');
  const binDir = join(root, 'bin');
  const origin = join(root, 'origin.git');
  const seedWork = join(root, 'seed-work');
  const shallowSource = join(home, 'source/elanous-agent');
  const emptyMirror = join(root, 'empty-mirror.git');
  const stateFile = join(root, 'state.json');
  const eventFile = join(root, 'events.log');
  const capsFile = join(root, 'caps.tsv');
  const ledgerFile = join(root, 'ledger.tsv');

  mkdirSync(join(home, 'source'), { recursive: true });
  mkdirSync(binDir, { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ pod_rows: [{ name: 'gatepool', phase: 'Running', ready: true, status: 'Running' }] }));
  writeFileSync(eventFile, '');
  writeFileSync(capsFile, 'host\tcaps\nsim-host\t0\n');

  const stubPath = join(binDir, 'stub');
  writeFileSync(
    stubPath,
    `#!/usr/bin/env python3
import json, os, pathlib, shlex, subprocess, sys
name = pathlib.Path(sys.argv[0]).name
args = sys.argv[1:]
state = json.loads(pathlib.Path(os.environ['FAKE_HOST_STATE']).read_text())
if name == 'ssh':
    raw = args[-1]
    if raw.startswith(('git-receive-pack ', 'git-upload-pack ')):
        sys.exit(subprocess.run(['bash', '-c', raw], env=os.environ).returncode)
    cmd = shlex.split(raw)[-1]
    sys.exit(subprocess.run(['bash', '-c', cmd], env=os.environ).returncode)
if name == 'tailscale':
    if '--json' in args:
        print(json.dumps({'BackendState': 'Running'}))
    sys.exit(0)
if name == 'df':
    print('Filesystem 1024-blocks Used Available Capacity Mounted on')
    print('/dev/root 100 40 60 40% /')
    print('/dev/tmp 100 40 60 40% /tmp')
    sys.exit(0)
if name == 'systemctl':
    sys.exit(0)
if name == 'kubectl':
    if args[:2] == ['config', 'view']:
        sys.exit(0)
    if args[:2] == ['get', 'nodes']:
        print('node1 Ready control-plane 1d v1')
        sys.exit(0)
    if args[:2] == ['get', 'pods']:
        if '--field-selector=status.phase=Failed' in args:
            print(json.dumps({'items': []}))
            sys.exit(0)
        pods = state.get('pod_rows', [])
        if '-o' in args:
            print(json.dumps({'items': [{'metadata': {'name': p['name'], 'namespace': 'default', 'creationTimestamp': '2026-11-09T00:00:00Z'}, 'status': {'phase': p['phase'], 'conditions': [{'type': 'Ready', 'status': 'True' if p['ready'] else 'False'}]}} for p in pods]}))
            sys.exit(0)
    sys.exit(0)
if name in ('k3d', 'docker', 'gh', 'eln', 'sudo'):
    sys.exit(0)
if name == 'elanous':
    if args == ['--version']:
        print('0.3.8-dev.0 261121_0855 ' + 'a' * 40)
    elif args[:2] == ['llm', 'detect']:
        print(json.dumps({'candidates': [{'provider': 'openai-codex', 'probe': {'success': True}}]}))
    sys.exit(0)
if name == 'timedatectl':
    print('yes')
    sys.exit(0)
sys.exit(0)
`,
  );
  chmodSync(stubPath, 0o755);
  for (const cmd of ['ssh', 'tailscale', 'df', 'systemctl', 'kubectl', 'k3d', 'docker', 'gh', 'elanous', 'timedatectl', 'eln', 'sudo']) {
    symlinkSync(stubPath, join(binDir, cmd));
  }

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'test',
    HOME: home,
    PATH: `${binDir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
    FAKE_HOST_STATE: stateFile,
    FAKE_HOST_EVENTS: eventFile,
  };

  runGit(['init', '--bare', '-q', origin], env);
  runGit(['init', '--bare', '-q', emptyMirror], env);
  runGit(['init', '-q', '-b', 'main', seedWork], env);
  runGit(['-C', seedWork, 'config', 'user.name', 'readiness-sim'], env);
  runGit(['-C', seedWork, 'config', 'user.email', 'sim@example.invalid'], env);
  runGit(['-C', seedWork, 'remote', 'add', 'origin', origin], env);
  runGit(['-C', seedWork, 'commit', '--allow-empty', '-qm', 'base'], { ...env, GIT_AUTHOR_DATE: '2026-12-08T00:00:00Z', GIT_COMMITTER_DATE: '2026-12-08T00:00:00Z' });
  runGit(['-C', seedWork, 'commit', '--allow-empty', '-qm', 'latest'], { ...env, GIT_AUTHOR_DATE: '2026-12-08T01:00:00Z', GIT_COMMITTER_DATE: '2026-12-08T01:00:00Z' });
  runGit(['-C', seedWork, 'push', '-q', origin, 'HEAD:refs/heads/main'], env);
  runGit(['clone', '-q', '--depth', '1', '--branch', 'main', `file://${origin}`, shallowSource], env);
  const shallowCommitCount = runGit(['-C', shallowSource, 'rev-list', '--count', 'HEAD'], env);

  const run = spawnSync(READINESS_SCRIPT, [
    'sim-host',
    '--version', '0.3.8-dev.0',
    '--gate-image', 'gate:pin',
    '--harness-image', 'harness:pin',
    '--mirror-path', emptyMirror,
    '--train-service', 'train.service',
    '--sync-service', 'sync.service',
    '--ledger', ledgerFile,
    '--caps-file', capsFile,
    '--caps', '3',
    '--repair',
  ], { env, encoding: 'utf8' });

  let verdict: string | null = null;
  let mirrorRow: readonly unknown[] | null = null;
  try {
    const parsed = JSON.parse(run.stdout || '{}') as { verdict?: string; rows?: unknown[][] };
    verdict = parsed.verdict ?? null;
    mirrorRow = parsed.rows?.find((row) => row[1] === 'mirror') ?? null;
  } catch { /* captured in return value */ }

  return { exitCode: run.status, verdict, mirrorRow, shallowCommitCount, stderr: run.stderr ?? '' };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HOST-READINESS-SHALLOW-REPRO',
    title: 'Baseline shallow mirror population reproduces rejection and missing diagnosis',
    async run(ctx) {
      const probe = runShallowMirrorProbe(join(ctx.universeRoot, 'shallow-repro'));
      const mirrorStatus = probe.mirrorRow?.[2] ?? null;
      const repaired = probe.mirrorRow?.[3] ?? null;
      const detail = probe.mirrorRow?.[5] ?? null;
      ctx.recorder.event('host-readiness-shallow:baseline', {
        commit: readGitCommit(),
        exitCode: probe.exitCode,
        verdict: probe.verdict,
        shallowCommitCount: probe.shallowCommitCount,
        mirrorStatus,
        repaired,
        detail,
      });
      ctx.recorder.event('simkit.metric', {
        mirror_repaired: repaired === 'yes' ? 1 : 0,
        blocked: probe.verdict === 'BLOCKED' ? 1 : 0,
      });

      if (probe.exitCode !== 0 || (mirrorStatus !== 'REPAIRED' && mirrorStatus !== 'PASS')) {
        return {
          ok: false,
          reason: RED_REASON,
          diff: `exitCode=${String(probe.exitCode)}, verdict=${String(probe.verdict)}, mirror=${JSON.stringify(probe.mirrorRow)}`,
        };
      }
      return { ok: true };
    },
  },
];
