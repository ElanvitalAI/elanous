// CHILD-HARNESS-PREGATE-FROM-HOST-1 — Child hosts execute shipped pregate paths.
// Builds an isolated synthetic universe driving both the capsule self-host pregate driver (src/worker/capsule-pregate.ts)
// and the RES pregate launcher/worker (seat-state/RES/tools/pregate.py) for gcp4, gcp3, and aws1, plus injected SSH
// and receipt-ledger write failures.
import { execFileSync } from 'node:child_process';
import { spawnElanous } from '../../../instance/spawn-elanous.js';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { pregateScratchPolicy } from '../../../kit/ops-values/reader.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { hostsFor } from '../../../kit/resource-facts/route.js';
import { withoutGitRepositoryOverrides } from '../../../self-implement/gate-remote.js';
import {
  capsulePregateTool, loadCapsulePregatePolicy, runCapsulePregate,
  type CapsulePregateOutcome, type CapsulePregatePorts,
} from '../../../worker/capsule-pregate.js';
import { spawnSceneChild } from '../scene-children.js';
import { loadSimWorldPack } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

export const CELL = 'CHILD-HARNESS-PREGATE-FROM-HOST';

export type ChildHostName = string;

const pack = new URL('../../worlds/packs/land/child-harness-pregate-from-host.yaml', import.meta.url);
export const hostFacts: {
  controller: string;
  forbidden: string;
  workers: [string, string];
  mirrorWorker: string;
} = parse(readFileSync(pack, 'utf8')).facts;
const hqDirName = ['elanous', 'hq'].join('-');
const { controller: simHqHost, forbidden: forbiddenHqHost, workers: [simGcp4, simGcp3], mirrorWorker: simAws1 } = hostFacts;

export interface HostRegistrationObservation {
  readonly ledgerPath: string;
  readonly admitted: readonly string[];
  readonly autoCandidates: readonly string[];
  readonly resourceFactsPregate: readonly string[];
  readonly gcp4Registered: boolean;
  readonly gcp3Registered: boolean;
  readonly aws1Registered: boolean;
  readonly hqExcluded: boolean;
}

export interface ChildHostExecutionObservation {
  readonly host: ChildHostName;
  readonly pr: number;
  readonly head: string;
  readonly argv: readonly string[];
  readonly exitCode: number | null;
  readonly gateStatus: string | null;
  readonly stderrTail: string;
  readonly outcome: CapsulePregateOutcome;
  readonly prDraftAfter: boolean;
  readonly greenReceiptPath: string | null;
  readonly receiptHost: string | null;
  readonly receiptPr: number | null;
  readonly receiptHead: string | null;
  readonly receiptSha256Matches: boolean;
  readonly sshInvoked: boolean;
}

export interface InjectedFailureObservation {
  readonly kind: 'ssh-failure' | 'ledger-write-failure';
  readonly host: ChildHostName;
  readonly pr: number;
  readonly head: string;
  readonly exitCode: number | null;
  readonly gateStatus: string | null;
  readonly failureReason: string | null;
  readonly stderrTail: string;
  readonly outcome: CapsulePregateOutcome;
  readonly prDraftAfter: boolean;
  readonly greenReceiptExists: boolean;
  readonly redReceipt: Record<string, unknown> | null;
  readonly redReceiptPath: string | null;
  readonly sshInvoked: boolean;
  readonly workerInvoked: boolean;
}

export interface ChildHarnessPregateObservation {
  readonly seed: number;
  readonly registration: HostRegistrationObservation;
  readonly executions: readonly ChildHostExecutionObservation[];
  readonly sshFailure: InjectedFailureObservation;
  readonly ledgerWriteFailure: InjectedFailureObservation;
}

interface UniverseLayout {
  readonly root: string;
  readonly hostHome: string;
  readonly ledgerPath: string;
  readonly evidenceDir: string;
  readonly inflightDir: string;
  readonly remoteGit: string;
  readonly seedRepo: string;
  readonly ghStateDir: string;
  readonly sshLogPath: string;
  readonly baseEnv: Record<string, string>;
  readonly mainSha: string;
}

interface PrFixture {
  readonly pr: number;
  readonly branch: string;
  readonly head: string;
  readonly base: string;
  readonly checkout: string;
  readonly changedFile: string;
}

const repoRoot = resolve(import.meta.dir, '../../../..');
const shippedPregatePath = join(repoRoot, 'seat-state', 'RES', 'tools', 'pregate.py');
const shippedGateQueuePath = join(repoRoot, 'seat-state', 'RES', 'tools', 'gate-queue.py');
const childHosts: readonly ChildHostName[] = [simGcp4, simGcp3, simAws1];

function sha256Hex(raw: Buffer): string {
  return createHash('sha256').update(raw).digest('hex');
}

function writeExecutable(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, { mode: 0o755 });
  chmodSync(path, 0o755);
}

function runGit(cwd: string, env: Record<string, string>, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], {
    cwd,
    env: env as unknown as NodeJS.ProcessEnv,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

export function childHarnessEnvironment(parent: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = withoutGitRepositoryOverrides(parent);
  // The outer worker's admission takes precedence over RES_HOST_LEDGER in the launcher.
  // Synthetic receipts must never be forwarded through the worker's HQ wrapper.
  delete env.ELANOUS_HQ_ELN;
  delete env.RES_ADMITTED_HOSTS;
  delete env.PREGATE_LOCAL_GIT;
  delete env.PREGATE_OPEN_PR_SNAPSHOT;
  return env;
}

function setupUniverse(universeRoot: string, seed: number): UniverseLayout {
  const root = mkdtempSync(join(realpathSync(universeRoot), 'child-harness-pregate-'));
  const hostHome = join(root, 'home');
  const toolsDir = join(hostHome, hqDirName, 'seat-state', 'RES', 'tools');
  const infraToolsDir = join(hostHome, hqDirName, 'seat-state', 'RES-INFRA', 'tools');
  const evidenceDir = join(hostHome, hqDirName, 'seat-state', 'RES', 'evidence');
  const keastDir = join(hostHome, hqDirName, 'seat-state', 'K-EAST', 'tools');
  const opGuardDir = join(hostHome, hqDirName, 'seat-state', 'OP', 'tools', 'hq-find-guard', 'bin');
  const bunBinDir = join(hostHome, '.bun', 'bin');
  const inflightDir = join(hostHome, hqDirName, 'seat-state', 'RES', 'inflight');
  const repoGit = join(hostHome, hqDirName, 'repo.git');
  const remoteGit = join(root, 'remote.git');
  const seedRepo = join(root, 'seed-repo');
  const fakeBin = join(root, 'bin');
  const ghStateDir = join(root, 'gh-state');
  const sshLogPath = join(root, 'ssh-calls.log');
  const ledgerPath = join(hostHome, hqDirName, 'seat-state', 'RES', 'PREGATE-HOSTS.json');

  for (const dir of [toolsDir, infraToolsDir, evidenceDir, keastDir, opGuardDir, bunBinDir, inflightDir, fakeBin, ghStateDir]) {
    mkdirSync(dir, { recursive: true });
  }

  // Keep the optional receipt ledger subprocess local, even on workers with eln on PATH.
  writeExecutable(join(fakeBin, 'eln'), '#!/bin/sh\nexit 1\n');

  const scanner = 'src/kit/customer-name-guard';
  mkdirSync(join(hostHome, hqDirName, scanner), { recursive: true });
  copyFileSync(join(repoRoot, scanner, 'index.ts'), join(hostHome, hqDirName, scanner, 'index.ts'));
  mkdirSync(join(hostHome, 'land-graph'), { recursive: true });
  writeFileSync(join(hostHome, 'land-graph/customer-names.txt'), 'FictionalZorpli\n');
  copyFileSync(shippedPregatePath, join(toolsDir, 'pregate.py'));
  chmodSync(join(toolsDir, 'pregate.py'), 0o755);
  if (existsSync(shippedGateQueuePath)) {
    copyFileSync(shippedGateQueuePath, join(toolsDir, 'gate-queue.py'));
  }

  writeFileSync(
    join(toolsDir, 'promise-check.py'),
    'def inspect_pr(pr, head, api_base, completion):\n    return {"status": "UNMEASURED", "pr": pr, "head": head, "warnings": []}\n',
  );
  writeFileSync(join(infraToolsDir, `${simAws1}-pr-mirror-preflight.py`), 'import sys\nsys.exit(0)\n');
  writeFileSync(join(keastDir, 'heavy-slot-review-cap.txt'), '4\n');
  writeExecutable(
    join(keastDir, 'heavy-slot.py'),
    [
      '#!/usr/bin/env python3',
      'import subprocess, sys',
      "cmd = sys.argv[sys.argv.index('--') + 1:]",
      "print('[heavy-slot] acquired', flush=True)",
      'raise SystemExit(subprocess.run(cmd).returncode)',
      '',
    ].join('\n'),
  );

  writeExecutable(
    join(bunBinDir, 'bun'),
    [
      '#!/bin/sh',
      'if [ "$1" = "install" ]; then',
      '  mkdir -p node_modules',
      `  ln -sfn "${join(repoRoot, 'node_modules/yaml')}" node_modules/yaml`,
      '  exit 0',
      'fi',
      'exec "$SIM_REAL_BUN" "$@"',
      '',
    ].join('\n'),
  );
  writeExecutable(
    join(opGuardDir, 'bun'),
    [
      '#!/bin/sh',
      '# env_args+=(ELANOUS_GATE_BASE_SHA=1 ELANOUS_REVIEW_WORK_ITEM=1)',
      'exec "$HOME/.bun/bin/bun" "$@"',
      '',
    ].join('\n'),
  );

  writeExecutable(
    join(fakeBin, 'hostname'),
    [
      '#!/bin/sh',
      `printf "%s\\n" "\${PREGATE_FAKE_HOSTNAME:-${simGcp4}}"`,
      '',
    ].join('\n'),
  );
  writeExecutable(
    join(fakeBin, 'ssh'),
    [
      '#!/bin/sh',
      'for arg do remote_command=$arg; done',
      'case "$remote_command" in',
      '  *"ls-remote --get-url origin"*|*"git cat-file -e"*"echo asked")',
      '    printf "preflight %s\\n" "$*" >> "${SIM_SSH_LOG:?}"',
      '    exec sh -c "$remote_command" ;;',
      'esac',
      'printf "ssh %s\\n" "$*" >> "${SIM_SSH_LOG:?}"',
      'printf "ssh: connect to host %s port 22: %s\\n" "$1" "${SIM_SSH_ERROR:?}" >&2',
      'exit 255',
      '',
    ].join('\n'),
  );
  writeExecutable(
    join(fakeBin, 'scp'),
    [
      '#!/bin/sh',
      'printf "scp %s\\n" "$*" >> "${SIM_SSH_LOG:?}"',
      'case "$2" in',
      '  *:/tmp/*) if [ "${SIM_FAIL_SCP:-}" = 1 ]; then printf "%s\\n" "${SIM_SSH_ERROR:?}" >&2; exit 255; fi; exit 0 ;;',
      'esac',
      'printf "scp: lost connection\\n" >&2',
      'exit 255',
      '',
    ].join('\n'),
  );
  writeExecutable(
    join(fakeBin, 'gh'),
    [
      '#!/usr/bin/env python3',
      'import json, os, sys',
      'from pathlib import Path',
      "state_dir = Path(os.environ['SIM_GH_STATE_DIR'])",
      'args = sys.argv[1:]',
      "if args[:2] == ['pr', 'view']:",
      '    pr = args[2]',
      "    data = json.loads((state_dir / f'{pr}.json').read_text())",
      "    fields = args[args.index('--json') + 1].split(',') if '--json' in args else []",
      '    out = {k: data[k] for k in fields if k in data} if fields else data',
      '    print(json.dumps(out))',
      '    raise SystemExit(0)',
      "if args[:2] == ['pr', 'diff']:",
      '    pr = args[2]',
      "    data = json.loads((state_dir / f'{pr}.json').read_text())",
      "    print('\\n'.join(data.get('files', [])))",
      '    raise SystemExit(0)',
      "if args[:2] == ['pr', 'ready']:",
      '    pr = args[2]',
      "    path = state_dir / f'{pr}.json'",
      '    data = json.loads(path.read_text())',
      "    data['draft'] = False",
      '    path.write_text(json.dumps(data))',
      '    raise SystemExit(0)',
      "if args[:1] == ['api']:",
      '    endpoint = args[1]',
      "    if '/compare/' in endpoint:",
      "        base = endpoint.split('/compare/', 1)[1].split('...', 1)[0]",
      '        if "--jq" in args:',
      '            print(base)',
      '        else:',
      '            print(json.dumps({"merge_base_commit": {"sha": base}}))',
      '        raise SystemExit(0)',
      "    if '/git/trees/' in endpoint:",
      "        sha = endpoint.split('/git/trees/', 1)[1].split('?', 1)[0]",
      "        tree_files = ['test/rules-contract.test.ts']",
      "        for p in sorted(state_dir.glob('*.json')):",
      '            d = json.loads(p.read_text())',
      "            if d.get('headRefOid') == sha:",
      "                tree_files.extend(d.get('files', []))",
      "        print(json.dumps({'truncated': False, 'tree': [{'path': f, 'type': 'blob', 'mode': '100644'} for f in sorted(set(tree_files))]}))",
      '        raise SystemExit(0)',
      "    if '/commits/' in endpoint and endpoint.endswith('/pulls'):",
      "        sha = endpoint.split('/commits/', 1)[1].split('/pulls', 1)[0]",
      '        matches = []',
      "        for p in sorted(state_dir.glob('*.json')):",
      '            d = json.loads(p.read_text())',
      "            if d.get('headRefOid') == sha:",
      "                matches.append({'number': d['number'], 'state': d['state'].lower(), 'head': {'sha': sha}})",
      '        print(json.dumps(matches))',
      '        raise SystemExit(0)',
      "sys.stderr.write(f'unsupported fake gh args: {args}\\n')",
      'raise SystemExit(1)',
      '',
    ].join('\n'),
  );

  writeFileSync(
    ledgerPath,
    JSON.stringify(
      {
        updatedAt: '2026-12-08T00:00:00Z',
        updatedBy: 'CHILD-HARNESS-PREGATE-FROM-HOST',
        hosts: [
          { host: simGcp4, admitted: true, auto: true, priority: -1.0, note: 'child harness VM' },
          { host: simGcp3, admitted: true, auto: true, priority: -1.0, note: 'child harness VM' },
          { host: simAws1, admitted: true, auto: false, priority: 0.0, note: 'child harness VM' },
        ],
        forbidden: [{ host: forbiddenHqHost, reason: 'HQ_HEAVY_FORBIDDEN' }],
      },
      null,
      2,
    ) + '\n',
  );

  writeExecutable(join(fakeBin, 'placement'), [
    '#!/bin/sh',
    'case "$*" in',
    '  "ops-value pregate-scratch") [ "${SIM_FAIL_POLICY:-}" = 1 ] && exit 1; echo "$SIM_SCRATCH_POLICY" ;;',
    `  "world facts get hosts.pregate-placement --json") echo '${JSON.stringify(childHosts)}' ;;`,
    '  *) exit 1 ;;',
    'esac',
  ].join('\n'));
  const sanitized = childHarnessEnvironment(process.env);
  const baseEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(sanitized)) {
    if (typeof v === 'string') baseEnv[k] = v;
  }
  Object.assign(baseEnv, {
    HOME: hostHome,
    ELANOUS_STATE_DIR: hostHome,
    ELANOUS_STATE_DIR_SOURCE: 'explicit',
    SIM_SCRATCH_POLICY: JSON.stringify({ ...pregateScratchPolicy(hostHome, true), root: join(root, 'scratch') }),
    SIM_REAL_BUN: process.execPath,
    SIM_SSH_ERROR: ['Connection timed out', 'Network is unreachable', 'Connection refused'][Math.abs(Math.floor(seed)) % 3]!,
    TMPDIR: root,
    PATH: `${fakeBin}:${bunBinDir}:${baseEnv.PATH ?? '/usr/bin:/bin:/usr/sbin:/sbin'}`,
    RES_HOST_LEDGER: ledgerPath,
    RES_INFLIGHT_DIR: inflightDir,
    RES_FACTS_CLI: join(fakeBin, 'placement'),
    SIM_GH_STATE_DIR: ghStateDir,
    SIM_SSH_LOG: sshLogPath,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_AUTHOR_DATE: '2026-12-08T00:00:00Z',
    GIT_COMMITTER_DATE: '2026-12-08T00:00:00Z',
  });

  const nodeEnv = baseEnv as unknown as NodeJS.ProcessEnv;
  execFileSync('git', ['init', '--bare', '-qb', 'main', remoteGit], { env: nodeEnv, stdio: 'ignore' });
  execFileSync('git', ['init', '--bare', '-qb', 'main', repoGit], { env: nodeEnv, stdio: 'ignore' });
  runGit(repoGit, baseEnv, 'remote', 'add', 'origin', remoteGit);

  execFileSync('git', ['init', '-qb', 'main', seedRepo], { env: nodeEnv, stdio: 'ignore' });
  runGit(seedRepo, baseEnv, 'config', 'user.name', 'SimKit');
  runGit(seedRepo, baseEnv, 'config', 'user.email', 'simkit@example.invalid');
  runGit(seedRepo, baseEnv, 'config', 'commit.gpgsign', 'false');
  runGit(seedRepo, baseEnv, 'remote', 'add', 'origin', remoteGit);
  mkdirSync(join(seedRepo, 'test'), { recursive: true });
  mkdirSync(join(seedRepo, 'apps/desktop/scripts'), { recursive: true });
  mkdirSync(join(seedRepo, 'graphs', 'policies'), { recursive: true });
  mkdirSync(join(seedRepo, 'scripts/ratchets'), { recursive: true });
  // The synthetic checkout has no desktop application; provide its build boundary.
  // The synthetic checkout has no desktop app; keep the unrelated build device local.
  mkdirSync(join(seedRepo, 'apps/desktop/scripts'), { recursive: true });
  writeFileSync(join(seedRepo, 'apps/desktop/scripts/build-main.ts'), 'export async function buildDesktopMain(_outputDir: string) {}\n');
  writeFileSync(join(seedRepo, 'apps/desktop/scripts/build-main.ts'), 'export async function buildDesktopMain(_output: string) {}\n');
  for (const file of ['scripts/ratchets/always-ratchets.ts', 'scripts/ratchets/path-required-scenes.ts', 'graphs/policies/pregate-light.yaml']) {
    copyFileSync(join(repoRoot, file), join(seedRepo, file));
  }
  writeFileSync(
    join(seedRepo, 'apps/desktop/scripts/build-main.ts'),
    'export async function buildDesktopMain(_outdir?: string): Promise<void> {}\n',
  );
  writeFileSync(join(seedRepo, 'bun.lock'), '{}\n');
  writeFileSync(
    join(seedRepo, 'test', 'rules-contract.test.ts'),
    "// PLUGIN-ONLY-RATCHET · NUMGUARD · R-LIVE10\nimport { expect, test } from 'bun:test';\ntest('ok', () => expect(1).toBe(1));\n",
  );
  writeFileSync(join(seedRepo, 'graphs', 'policies', 'always-ratchets.yaml'), 'schema: 1\ntests:\n  - test/rules-contract.test.ts\n');
  writeFileSync(join(seedRepo, 'graphs', 'policies', 'path-required-scenes.yaml'), 'schema: 1\nrules:\n  - id: sim-default\n    paths: [src/never-matches/]\n    scenes: [test/rules-contract.test.ts]\n');
  runGit(seedRepo, baseEnv, 'add', '.');
  runGit(seedRepo, baseEnv, 'commit', '--no-gpg-sign', '-qm', `seed-${seed}-base`);
  runGit(seedRepo, baseEnv, 'push', '-q', 'origin', 'main');
  const mainSha = runGit(seedRepo, baseEnv, 'rev-parse', 'HEAD');

  return {
    root,
    hostHome,
    ledgerPath,
    evidenceDir,
    inflightDir,
    remoteGit,
    seedRepo,
    ghStateDir,
    sshLogPath,
    baseEnv,
    mainSha,
  };
}

function createPrFixture(layout: UniverseLayout, tag: string, pr: number): PrFixture {
  const branch = `sim/${tag}-${pr}`;
  const changedFile = `src/sim-${tag}-${pr}.test.ts`;
  const checkout = join(layout.root, `checkout-${tag}-${pr}`);

  runGit(layout.seedRepo, layout.baseEnv, 'checkout', '-qb', branch, layout.mainSha);
  mkdirSync(join(layout.seedRepo, 'src'), { recursive: true });
  writeFileSync(
    join(layout.seedRepo, changedFile),
    `import { expect, test } from 'bun:test';\ntest('${tag}-${pr}', () => expect(true).toBe(true));\n`,
  );
  runGit(layout.seedRepo, layout.baseEnv, 'add', changedFile);
  runGit(layout.seedRepo, layout.baseEnv, 'commit', '--no-gpg-sign', '-qm', `commit-${tag}-${pr}`);
  const head = runGit(layout.seedRepo, layout.baseEnv, 'rev-parse', 'HEAD');
  runGit(layout.seedRepo, layout.baseEnv, 'push', '-q', 'origin', branch, `HEAD:refs/pull/${pr}/head`);
  runGit(layout.seedRepo, layout.baseEnv, 'checkout', '-q', 'main');

  execFileSync('git', ['clone', '-q', '--branch', branch, layout.remoteGit, checkout], {
    env: layout.baseEnv as unknown as NodeJS.ProcessEnv,
    stdio: 'pipe',
  });

  writeFileSync(
    join(layout.ghStateDir, `${pr}.json`),
    JSON.stringify({
      number: pr,
      headRefOid: head,
      title: 'Fixture',
      baseRefOid: layout.mainSha,
      baseRefName: 'main',
      headRefName: branch,
      state: 'OPEN',
      draft: true,
      files: [changedFile],
    }),
  );

  return { pr, branch, head, base: layout.mainSha, checkout, changedFile };
}

function readPrDraft(layout: UniverseLayout, pr: number): boolean {
  const raw = JSON.parse(readFileSync(join(layout.ghStateDir, `${pr}.json`), 'utf8')) as { draft: boolean };
  return raw.draft;
}

function inspectHostRegistration(layout: UniverseLayout): HostRegistrationObservation {
  const script = [
    'import importlib.util, json, sys',
    'spec = importlib.util.spec_from_file_location("pregate_admission", sys.argv[1])',
    'mod = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(mod)',
    'admitted, autos, _ = mod.load_host_admission()',
    'print(json.dumps({"admitted": list(admitted), "auto": list(autos)}))',
  ].join('\n');
  const raw = execFileSync('python3', ['-c', script, capsulePregateTool(layout.hostHome)], {
    env: layout.baseEnv as unknown as NodeJS.ProcessEnv,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  const parsed = JSON.parse(raw) as { admitted: string[]; auto: string[] };

  const facts = resolveFacts({
    actors: null,
    policy: {
      hosts: {
        [simGcp4]: { roles: ['gate'], paid: true, paidApproved: true, hq: false, health: 'healthy', state: 'active' },
        [simGcp3]: { roles: ['gate'], paid: true, paidApproved: true, hq: false, health: 'healthy', state: 'active' },
        [simAws1]: { roles: ['gate'], paid: true, paidApproved: true, hq: false, health: 'healthy', state: 'active' },
        [forbiddenHqHost]: { roles: ['gate'], paid: false, paidApproved: true, hq: true, health: 'healthy', state: 'active' },
      },
    },
    now: new Date('2026-12-08T00:00:00Z'),
  });
  const resourceFactsPregate = hostsFor('pregate', {
    facts,
    capacity: null,
    probe: (host) => ({ host, reachable: true, load1: 0.1, ncpu: 8, diskFreeMb: 50_000 }),
  });

  return {
    ledgerPath: layout.ledgerPath,
    admitted: parsed.admitted,
    autoCandidates: parsed.auto,
    resourceFactsPregate,
    gcp4Registered: parsed.admitted.includes(simGcp4) && resourceFactsPregate.includes(simGcp4),
    gcp3Registered: parsed.admitted.includes(simGcp3) && resourceFactsPregate.includes(simGcp3),
    aws1Registered: parsed.admitted.includes(simAws1) && resourceFactsPregate.includes(simAws1),
    hqExcluded: !parsed.admitted.includes(forbiddenHqHost) && !resourceFactsPregate.includes(forbiddenHqHost),
  };
}

function runPythonEntry(
  argv: readonly string[],
  cwd: string,
  env: Readonly<Record<string, string>>,
  timeoutMs: number,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  // Run the shipped pregate.py file with aws1_window_open pinned open so synthetic runs are deterministic at any KST hour.
  const bootstrap = [
    'import importlib.util, sys',
    'script_path = sys.argv[1]',
    'spec = importlib.util.spec_from_file_location("pregate_sim_entry", script_path)',
    'mod = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(mod)',
    'mod.aws1_window_open = lambda now=None: True',
    'mod.RECEIPT_SYNC_DELAYS = (0,) * len(mod.RECEIPT_SYNC_DELAYS)',
    // The launcher starts another interpreter. Carry the same simulated window into that worker.
    'worker_argv = mod.worker_argv',
    'def simulated_worker(remote, admitted):',
    '    argv = worker_argv(remote, admitted)',
    '    index = argv.index(remote)',
    '    return argv[:index] + ["-c", sys.orig_argv[2]] + argv[index:]',
    'mod.worker_argv = simulated_worker',
    'sys.argv = [script_path, *sys.argv[2:]]',
    'raise SystemExit(mod.main())',
  ].join('\n');
  return new Promise((resolveRun) => {
    let stdout = '';
    let stderr = '';
    const child = spawnSceneChild('python3', ['-c', bootstrap, ...argv.slice(1)], {
      cwd,
      env: { ...env } as NodeJS.ProcessEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const timer = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch { /* gone */ }
    }, timeoutMs);
    child.stdout?.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
    child.once('error', () => { clearTimeout(timer); resolveRun({ code: null, stdout, stderr }); });
    child.once('close', (code) => { clearTimeout(timer); resolveRun({ code, stdout, stderr }); });
  });
}

function lastJsonPayload(text: string): Record<string, unknown> | null {
  const lines = text.split('\n').filter((line) => line.trim().startsWith('{'));
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      return JSON.parse(lines[i]!) as Record<string, unknown>;
    } catch { /* ignore non-JSON line */ }
  }
  return null;
}

function readSshLogCount(path: string): number {
  if (!existsSync(path)) return 0;
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).length;
}

function makeCapsulePorts(
  layout: UniverseLayout,
  capture: { argv: readonly string[]; code: number | null; stdout: string; stderr: string },
  forceSelfHost?: string | null,
): CapsulePregatePorts {
  return {
    isGitCheckout(cwd) {
      try {
        return runGit(cwd, layout.baseEnv, 'rev-parse', '--is-inside-work-tree') === 'true';
      } catch {
        return false;
      }
    },
    async run(argv, cwd, env, timeoutMs) {
      const effectiveEnv: Record<string, string> = { ...env };
      if (forceSelfHost === null) delete effectiveEnv.PREGATE_SELF_HOST;
      else if (typeof forceSelfHost === 'string') effectiveEnv.PREGATE_SELF_HOST = forceSelfHost;
      capture.argv = argv;
      const res = await runPythonEntry(argv, cwd, effectiveEnv, timeoutMs);
      capture.code = res.code;
      capture.stdout = res.stdout;
      capture.stderr = res.stderr;
      return { code: res.code, stdout: res.stdout };
    },
    async ready(pr) {
      const path = join(layout.ghStateDir, `${pr}.json`);
      const data = JSON.parse(readFileSync(path, 'utf8')) as { draft: boolean };
      data.draft = false;
      writeFileSync(path, JSON.stringify(data));
      return true;
    },
  };
}

function greenLaneDir(layout: UniverseLayout, fixture: PrFixture, host: ChildHostName): string {
  return join(layout.evidenceDir, 'PREGATE-GREEN', `${fixture.pr}-${fixture.head.slice(0, 12)}-${host}`);
}

function redLaneDir(layout: UniverseLayout, fixture: PrFixture, host: ChildHostName): string {
  return join(layout.evidenceDir, 'PREGATE-RED', `${fixture.pr}-${fixture.head.slice(0, 12)}-${host}`);
}

async function executeChildHost(
  layout: UniverseLayout,
  host: ChildHostName,
  fixture: PrFixture,
  policy: ReturnType<typeof loadCapsulePregatePolicy>,
): Promise<ChildHostExecutionObservation> {
  const sshBefore = readSshLogCount(layout.sshLogPath);
  const capture = { argv: [] as readonly string[], code: null as number | null, stdout: '', stderr: '' };
  const ports = makeCapsulePorts(layout, capture);
  const outcome = await runCapsulePregate(
    {
      pr: fixture.pr,
      checkout: fixture.checkout,
      policy,
      env: { ...layout.baseEnv, PREGATE_SELF_HOST: host, PREGATE_FAKE_HOSTNAME: host },
      hostname: `${host}.c.project.internal`,
      hqHost: simHqHost,
      home: layout.hostHome,
    },
    ports,
  );
  const sshAfter = readSshLogCount(layout.sshLogPath);
  const lane = greenLaneDir(layout, fixture, host);
  const receiptFile = join(lane, 'receipt.json');
  const summaryFile = join(lane, 'SUMMARY.json');
  const receiptExists = existsSync(receiptFile) && existsSync(summaryFile);

  let receiptHost: string | null = null;
  let receiptPr: number | null = null;
  let receiptHead: string | null = null;
  let receiptSha256Matches = false;
  if (receiptExists) {
    const raw = readFileSync(receiptFile);
    const receipt = JSON.parse(raw.toString('utf8')) as { host?: unknown; pr?: unknown; head?: unknown };
    const summary = JSON.parse(readFileSync(summaryFile, 'utf8')) as { receiptSha256?: unknown };
    receiptHost = typeof receipt.host === 'string' ? receipt.host : null;
    receiptPr = typeof receipt.pr === 'number' ? receipt.pr : null;
    receiptHead = typeof receipt.head === 'string' ? receipt.head : null;
    receiptSha256Matches = summary.receiptSha256 === sha256Hex(raw);
  }

  const last = lastJsonPayload(capture.stdout);
  return {
    host,
    pr: fixture.pr,
    head: fixture.head,
    argv: capture.argv,
    exitCode: capture.code,
    gateStatus: typeof last?.status === 'string' ? last.status : null,
    stderrTail: capture.stderr.trim().split('\n').slice(-10).join('\n'),
    outcome,
    prDraftAfter: readPrDraft(layout, fixture.pr),
    greenReceiptPath: receiptExists ? receiptFile : null,
    receiptHost,
    receiptPr,
    receiptHead,
    receiptSha256Matches,
    sshInvoked: sshAfter > sshBefore,
  };
}

async function runInjectedFailure(
  layout: UniverseLayout,
  kind: 'ssh-failure' | 'ledger-write-failure',
  host: ChildHostName,
  fixture: PrFixture,
  policy: ReturnType<typeof loadCapsulePregatePolicy>,
  failScp = false,
  failPolicy = false,
): Promise<InjectedFailureObservation> {
  const greenRoot = join(layout.evidenceDir, 'PREGATE-GREEN');
  mkdirSync(greenRoot, { recursive: true });
  const sshBefore = readSshLogCount(layout.sshLogPath);
  const capture = { argv: [] as readonly string[], code: null as number | null, stdout: '', stderr: '' };
  const ports = makeCapsulePorts(layout, capture, kind === 'ssh-failure' ? null : host);
  // A file at this lane prevents mkdir even in a user-namespace sandbox with root privileges.
  const blockedLane = greenLaneDir(layout, fixture, host);
  if (kind === 'ledger-write-failure') writeFileSync(blockedLane, 'injected lane write failure', { flag: 'wx' });
  try {
    const outcome = await runCapsulePregate(
      {
        pr: fixture.pr,
        checkout: fixture.checkout,
        policy,
        env: { ...layout.baseEnv, PREGATE_SELF_HOST: host, PREGATE_FAKE_HOSTNAME: host, ...(failScp ? { SIM_FAIL_SCP: '1' } : {}), ...(failPolicy ? { SIM_FAIL_POLICY: '1' } : {}) },
        hostname: `${host}.c.project.internal`,
        hqHost: simHqHost,
        home: layout.hostHome,
      },
      ports,
    );
    const sshAfter = readSshLogCount(layout.sshLogPath);
    const last = lastJsonPayload(capture.stdout);
    const greenReceipt = join(greenLaneDir(layout, fixture, host), 'receipt.json');
    const redReceipt = join(redLaneDir(layout, fixture, host), 'receipt.json');
    return {
      kind,
      host,
      pr: fixture.pr,
      head: fixture.head,
      exitCode: capture.code,
      gateStatus: typeof last?.status === 'string' ? last.status : null,
      failureReason: typeof last?.reason === 'string' ? last.reason : null,
      stderrTail: capture.stderr.trim().split('\n').slice(-10).join('\n'),
      outcome,
      prDraftAfter: readPrDraft(layout, fixture.pr),
      greenReceiptExists: existsSync(greenReceipt),
      redReceipt: existsSync(redReceipt) ? JSON.parse(readFileSync(redReceipt, 'utf8')) : null,
      redReceiptPath: existsSync(redReceipt) ? redReceipt : null,
      sshInvoked: sshAfter > sshBefore,
      workerInvoked: existsSync(layout.sshLogPath) && readFileSync(layout.sshLogPath, 'utf8').split('\n').filter(Boolean).slice(sshBefore).some(line => line.startsWith('ssh ') && line.includes('RES_ADMITTED_HOSTS=')),
    };
  } finally {
    if (kind === 'ledger-write-failure') rmSync(blockedLane, { force: true });
  }
}

function validateObservation(obs: ChildHarnessPregateObservation): { ok: true } | { ok: false; reason: string; diff: string } {
  const reg = obs.registration;
  if (!reg.gcp4Registered || !reg.gcp3Registered || !reg.aws1Registered || !reg.hqExcluded) {
    return {
      ok: false,
      reason: `gate host list does not admit ${simGcp4}, ${simGcp3}, and ${simAws1} while excluding HQ`,
      diff: JSON.stringify(reg),
    };
  }
  for (const host of childHosts) {
    const row = obs.executions.find((entry) => entry.host === host);
    if (!row) {
      return { ok: false, reason: `missing child-host execution for ${host}`, diff: JSON.stringify(obs.executions) };
    }
    if (
      row.exitCode !== 0 ||
      row.outcome.state !== 'ready' ||
      row.prDraftAfter ||
      row.sshInvoked ||
      !row.greenReceiptPath ||
      !row.receiptSha256Matches ||
      row.receiptHost !== host ||
      row.receiptPr !== row.pr ||
      row.receiptHead !== row.head
    ) {
      return {
        ok: false,
        reason: `child host ${host} failed shipped pregate execution or receipt verification`,
        diff: JSON.stringify(row),
      };
    }
  }
  const expectedSshFailure = ['host-timed-out', 'host-unreachable', 'host-refused'][Math.abs(Math.floor(obs.seed)) % 3]!;
  const hasRedReceipt = (failure: InjectedFailureObservation, expectedReason: string) =>
    Boolean(
      failure.redReceiptPath &&
      failure.redReceipt &&
      failure.redReceipt.status === 'ERROR' &&
      failure.redReceipt.host === failure.host &&
      failure.redReceipt.pr === failure.pr &&
      failure.redReceipt.head === failure.head &&
      failure.redReceipt.failure === expectedReason,
    );
  if (
    obs.sshFailure.exitCode === 0 ||
    obs.sshFailure.outcome.state !== 'draft' ||
    !obs.sshFailure.prDraftAfter ||
    obs.sshFailure.greenReceiptExists ||
    obs.sshFailure.gateStatus !== 'RECEIPT_SYNC_RED' ||
    !obs.sshFailure.sshInvoked ||
    !hasRedReceipt(obs.sshFailure, expectedSshFailure)
  ) {
    return {
      ok: false,
      reason: 'injected gate-host SSH failure did not fail closed with RECEIPT_SYNC_RED and matching RED receipt',
      diff: JSON.stringify(obs.sshFailure),
    };
  }
  if (
    obs.ledgerWriteFailure.exitCode === 0 ||
    obs.ledgerWriteFailure.outcome.state !== 'draft' ||
    !obs.ledgerWriteFailure.prDraftAfter ||
    obs.ledgerWriteFailure.greenReceiptExists ||
    obs.ledgerWriteFailure.gateStatus !== 'RECEIPT_SYNC_RED' ||
    !hasRedReceipt(obs.ledgerWriteFailure, 'receipt-sync-red:lane-mkdir-FileExistsError')
  ) {
    return {
      ok: false,
      reason: 'injected ledger-write failure did not fail closed with RECEIPT_SYNC_RED, zero green receipts, and matching RED receipt',
      diff: JSON.stringify(obs.ledgerWriteFailure),
    };
  }
  return { ok: true };
}

/** Deterministic synthetic pregate scene exercising gcp4, gcp3, aws1, and injected SSH/ledger failures. */
export async function runTransferPolicyFailures(ctx: Pick<SimWorldScenarioContext, 'universeRoot' | 'seed'>) {
  const layout = setupUniverse(ctx.universeRoot, ctx.seed);
  try {
    const policy = loadCapsulePregatePolicy();
    const base = 49000 + (Math.abs(Math.floor(ctx.seed)) % 1000) * 10;
    const cases = [];
    for (const [index, failPolicy] of [true, false].entries()) {
      const fixture = createPrFixture(layout, `transfer-${index}`, base + index);
      const result = await runInjectedFailure(layout, 'ssh-failure', simGcp3, fixture, policy, true, failPolicy);
      cases.push({ failPolicy, result, head: fixture.head, pr: fixture.pr });
    }
    return cases;
  } finally {
    rmSync(layout.root, { recursive: true, force: true });
  }
}

export async function runChildHarnessPregateScene(
  ctx: Pick<SimWorldScenarioContext, 'universeRoot' | 'seed' | 'recorder'> & { random?: () => number; failScp?: boolean },
): Promise<SimWorldScenarioOutcome & { readonly observation?: ChildHarnessPregateObservation }> {
  const layout = setupUniverse(ctx.universeRoot, ctx.seed);
  try {
    const policy = loadCapsulePregatePolicy();
    const registration = inspectHostRegistration(layout);
    ctx.recorder.event('host-registration', { cell: CELL, seed: ctx.seed, ...registration });

    const seedOffset = Math.abs(Math.floor(ctx.seed)) % 1000;
    const basePr = 45000 + seedOffset * 10;
    const executions: ChildHostExecutionObservation[] = [];
    for (let i = 0; i < childHosts.length; i += 1) {
      const host = childHosts[i]!;
      const fixture = createPrFixture(layout, host, basePr + i + 1);
      const execObs = await executeChildHost(layout, host, fixture, policy);
      executions.push(execObs);
      ctx.recorder.event('child-host-pregate', { cell: CELL, seed: ctx.seed, ...execObs });
    }

    const sshFixture = createPrFixture(layout, 'ssh-fail', basePr + 8);
    const sshFailure = await runInjectedFailure(layout, 'ssh-failure', simGcp3, sshFixture, policy, ctx.failScp);
    ctx.recorder.event('injected-failure', { cell: CELL, seed: ctx.seed, ...sshFailure });

    const ledgerFixture = createPrFixture(layout, 'ledger-fail', basePr + 9);
    const digest = (path: string | null) => {
      if (!path) return null;
      try { return sha256Hex(readFileSync(path)); } catch { return null; }
    };
    const prior = executions.map(row => digest(row.greenReceiptPath));
    if (prior.includes(null)) return { ok: false, reason: 'Cannot snapshot an existing receipt before ledger failure', diff: JSON.stringify(executions.filter((_, i) => prior[i] === null)) };
    const receiptsPreserved = () => executions.every((row, i) => digest(row.greenReceiptPath) === prior[i]);
    const ledgerWriteFailure = await runInjectedFailure(layout, 'ledger-write-failure', simGcp4, ledgerFixture, policy);
    const preservedAfterFailure = receiptsPreserved();
    ctx.recorder.event('injected-failure', { cell: CELL, seed: ctx.seed, ...ledgerWriteFailure, preservedAfterFailure });

    const observation: ChildHarnessPregateObservation = {
      seed: ctx.seed,
      registration,
      executions,
      sshFailure,
      ledgerWriteFailure,
    };
    if (!preservedAfterFailure) return { ok: false, diff: 'Ledger write failure changed or removed an existing receipt', observation };
    const verdict = validateObservation(observation);
    if (!verdict.ok) return { ...verdict, observation };

    // The failed launcher has exited. Its replacement must acquire the same head and keep prior receipts.
    const lock = join(layout.inflightDir, ledgerFixture.head.slice(0, 12) + '-light.lock');
    if (existsSync(lock)) return { ok: false, diff: 'Failed launcher left an inflight lock', observation };
    const retry = await executeChildHost(layout, ledgerWriteFailure.host, ledgerFixture, policy);
    const preserved = receiptsPreserved();
    ctx.recorder.event('child-host-restart', { ...retry, preserved, locked: existsSync(lock) });
    if (retry.exitCode !== 0 || retry.outcome.state !== 'ready' || retry.prDraftAfter || retry.sshInvoked ||
        retry.receiptHead !== ledgerFixture.head || retry.receiptPr !== ledgerFixture.pr ||
        retry.receiptHost !== ledgerWriteFailure.host || !retry.receiptSha256Matches || !preserved || existsSync(lock)) {
      return { ok: false, diff: 'Child restart failed to recover the same head cleanly: ' + JSON.stringify(retry), observation };
    }
    return { ok: true, observation };
  } finally {
    rmSync(layout.root, { recursive: true, force: true });
  }
}

function spawnElanousAsync(
  args: readonly string[],
  opts: Parameters<typeof spawnElanous>[1] & { timeoutMs?: number },
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const { timeoutMs = 110_000, ...spawnOpts } = opts;
  return new Promise((resolvePromise) => {
    const child = spawnElanous(args, { ...spawnOpts, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      resolvePromise({ status: null, stdout, stderr: `${stderr}\n[timeout after ${timeoutMs}ms]` });
    }, timeoutMs);
    child.stdout?.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
    child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({ status: null, stdout, stderr: `${stderr}\n${String(error)}` });
    });
    child.once('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({ status: code, stdout, stderr });
    });
  });
}

/** Verify the CLI `sim run` pack contract for registered, unregistered, and renamed scene refs. */
export async function checkPackContract(): Promise<string[]> {
  const named = `land/${CELL}`;
  const unknown = 'land/SC1142-NOT-REGISTERED';
  const renamed = `land/${CELL}-RENAMED`;
  const owners: string[] = [];
  try {
    loadSimWorldPack('land', DEFAULT_SIM_WORLD_PACK_ROOT, (id, source) => {
      if (id === CELL) owners.push(source.replace(`${repoRoot}/`, ''));
    });
  } catch (error) { owners.push(String(error)); }
  const invoke = async (ref: string) => {
    const result = await spawnElanousAsync(['sim', 'run', ref, '--seeds', '1', '--json'], {
      bin: join(repoRoot, 'bin/elanous.mjs'), cwd: repoRoot, env: { ...process.env },
    });
    try {
      const receipt = JSON.parse(String(result.stdout)) as any;
      let summary: any = null;
      if (receipt.runs?.[0]?.summaryPath) summary = JSON.parse(readFileSync(receipt.runs[0].summaryPath, 'utf8'));
      return { status: result.status, receipt, summary };
    } catch (error) { return { status: result.status, error: String(error), stdout: result.stdout, stderr: result.stderr }; }
  };
  const [unknownObs, renamedObs] = await Promise.all([invoke(unknown), invoke(renamed)]);
  const namedObs = await invoke(named);
  const observations = { named: namedObs, unknown: unknownObs, renamed: renamedObs };
  const positive = (value: any) => ({
    status: value.status, world: value.receipt?.world, scenes: value.receipt?.scenes,
    verdict: value.receipt?.verdict, runs: value.receipt?.totals?.runs,
    scenarios: value.summary?.scenarios?.map((s: any) => ({ scenario: s.scenario, engine: s.engine, expected: s.expected, actual: s.actual, verdict: s.verdict })),
  });
  const expectedPositive = { status: 0, world: 'land', scenes: [CELL], verdict: 'green', runs: 1,
    scenarios: ['legacy', 'graph'].map(engine => ({ scenario: CELL, engine, expected: 'green', actual: 'pass', verdict: 'pass' })) };
  const negative = (value: any) => ({ status: value.status, verdict: value.receipt?.verdict, runs: value.receipt?.totals?.runs, events: value.receipt?.events });
  const expectedNegative = (name: string) => ({ status: 1, verdict: 'red', runs: 0, events: [`setup: simkit: land has no pack shard or scene named ${name}`] });
  const cases = [
    { part: 'C1.1 Register and run the child-harness pregate-from-host scene', event: () => ({ owner: owners, run: positive(observations.named) }), expect: { owner: ['src/ux-sim/worlds/packs/land/child-harness-pregate-from-host.yaml'], run: expectedPositive } },
    { part: 'E1.1 Reject an unregistered scene name', event: () => negative(observations.unknown), expect: expectedNegative('SC1142-NOT-REGISTERED') },
    { part: 'E1.2 Reject a renamed scene', event: () => negative(observations.renamed), expect: expectedNegative(`${CELL}-RENAMED`) },
    { part: 'E2.1 Reject an unregistered scene name', event: () => negative(observations.unknown), expect: expectedNegative('SC1142-NOT-REGISTERED') },
    { part: 'E2.2 Reject a renamed scene', event: () => negative(observations.renamed), expect: expectedNegative(`${CELL}-RENAMED`) },
    { part: 'U1.1 Find and judge the named scene against its registered expectation', event: () => positive(observations.named), expect: expectedPositive },
  ];
  const difference = (expected: any, observed: any, path = 'result'): string | null => {
    if (JSON.stringify(expected) === JSON.stringify(observed)) return null;
    if (expected && observed && typeof expected === 'object' && typeof observed === 'object') {
      for (const key of new Set([...Object.keys(expected), ...Object.keys(observed)])) {
        const mismatch = difference(expected[key], observed[key], `${path}.${key}`);
        if (mismatch) return mismatch;
      }
    }
    return `expected ${path} ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`;
  };
  return cases.flatMap(({ part, event, expect }) => {
    try {
      const mismatch = difference(expect, event());
      return mismatch ? [`${part}: ${mismatch}`] : [];
    } catch (error) { return [`${part}: expected a measured result, observed ${String(error)}`]; }
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: CELL,
    title: 'Child hosts execute shipped pregate paths',
    async run(ctx) {
      const result = await runChildHarnessPregateScene(ctx);
      return result.ok ? { ok: true } : { ok: false, reason: result.reason, diff: result.diff };
    },
  },
];
