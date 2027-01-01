// WIN-DOCTOR-NO-WINGET-FALLBACK — Windows doctor --fix without winget installs Node and MinGit
// in user scope from official sources with SHA-256 verification and execution approval.
// Hash mismatches prevent installation with a pinned one-line reason; no dead-end human action remains.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { win32 } from 'node:path';
import { Command } from 'commander';
import { registerDoctorCommand, type DoctorCliDeps } from '../../../cli/doctor-cli.js';
import { gitInstallPlan } from '../../../cli/git-install-plan.js';
import { bundledGitPolicy } from '../../../platform/default-shell.js';
import {
  loadWinNativeNodePolicy,
  normalizeWinPathKey,
  type WinNodeInstallDeps,
} from '../../../platform/win-node-install.js';
import { declaredPythonVersion, managedPythonRoot } from '../../../python/resolve-python.js';
import type { WinUserGitDeps } from '../../../platform/win-user-git.js';
import type { UserConfig } from '../../../user-config.js';
import type { SimWorldScenario } from '../types.js';

const LOCALAPPDATA = 'C:\\Users\\student\\AppData\\Local';
const USERPROFILE = 'C:\\Users\\student';
const SYSTEMROOT = 'C:\\Windows';
const NODE_INSTALL_DIR = 'C:\\Users\\student\\AppData\\Local\\elanous\\tools\\node';
const GIT_INSTALL_DIR = 'C:\\Users\\student\\AppData\\Local\\Elanous\\git';
const GIT_CMD_DIR = 'C:\\Users\\student\\AppData\\Local\\Elanous\\git\\cmd';

interface SyntheticNoWingetHost {
  env: NodeJS.ProcessEnv;
  files: Map<string, string>;
  userPath: string;
  downloads: string[];
  commands: string[];
  pathWrites: string[];
  broadcasts: number;
  adminCalls: number;
  wslCalls: number;
  nodeZipBytes: Uint8Array;
  nodeShasumsText: string;
  minGitBytes: Uint8Array;
}

function createHost(opts: { corruptNode?: boolean; corruptGit?: boolean } = {}): SyntheticNoWingetHost {
  const nodePolicy = loadWinNativeNodePolicy();
  const validNodeZip = new TextEncoder().encode(nodePolicy.version);
  const nodeDigest = createHash('sha256').update(validNodeZip).digest('hex');
  const nodeShasumsText = `${nodeDigest}  node-${nodePolicy.version}-win-x64.zip\n`;
  const nodeZipBytes = opts.corruptNode ? new TextEncoder().encode('corrupt-node-zip') : validNodeZip;

  const gitPolicy = bundledGitPolicy();
  // Synthetic archive whose sha256 matches gitPolicy.sha256 only when valid, else corrupt.
  const minGitBytes = opts.corruptGit ? new TextEncoder().encode('corrupt-mingit-zip') : new Uint8Array(0);
  return {
    env: {
      LOCALAPPDATA,
      APPDATA: 'C:\\Users\\student\\AppData\\Roaming',
      USERPROFILE,
      SystemRoot: SYSTEMROOT,
      PATH: 'C:\\Windows\\System32;C:\\Windows',
      PROCESSOR_ARCHITECTURE: 'AMD64',
    } as Record<string, string> as NodeJS.ProcessEnv,
    files: new Map<string, string>(),
    userPath: '',
    downloads: [],
    commands: [],
    pathWrites: [],
    broadcasts: 0,
    adminCalls: 0,
    wslCalls: 0,
    nodeZipBytes,
    nodeShasumsText,
    minGitBytes,
  };
}

function hostExists(host: SyntheticNoWingetHost, target: string): boolean {
  const key = normalizeWinPathKey(target);
  for (const existing of host.files.keys()) {
    if (normalizeWinPathKey(existing) === key) return true;
  }
  return false;
}

function makeWinNodeDeps(host: SyntheticNoWingetHost): WinNodeInstallDeps {
  const stagedFiles = new Map<string, string>();
  const policy = loadWinNativeNodePolicy();
  return {
    platform: 'win32',
    arch: 'x64',
    env: host.env,
    exists: (p) => hostExists(host, p) || stagedFiles.has(normalizeWinPathKey(p)),
    writeFile: () => {},
    getUserPath: () => host.userPath,
    setUserPath: (next) => {
      host.userPath = next;
      host.pathWrites.push(next);
      return true;
    },
    broadcastEnvChange: () => {
      host.broadcasts += 1;
      return true;
    },
    fetchText: (url) => {
      host.downloads.push(url);
      return { ok: true, status: 200, text: host.nodeShasumsText };
    },
    fetchBytes: (url) => {
      host.downloads.push(url);
      return { ok: true, status: 200, bytes: host.nodeZipBytes };
    },
    verifySignature: () => null,
    mkdtemp: () => win32.join(win32.dirname(NODE_INSTALL_DIR), '.node-staging-sim'),
    removeTree: () => {},
    extractZip: (_archive, dest) => {
      const root = win32.join(dest, `node-${policy.version}-win-x64`);
      stagedFiles.set(normalizeWinPathKey(win32.join(root, 'node.exe')), policy.version);
      stagedFiles.set(normalizeWinPathKey(win32.join(root, 'npm.cmd')), '10.0.0');
      stagedFiles.set(normalizeWinPathKey(win32.join(root, 'npx.cmd')), '10.0.0');
      return { ok: true };
    },
    installExtractedDir: (from, to) => {
      const prefix = normalizeWinPathKey(from) + '\\';
      for (const [k, v] of [...stagedFiles.entries()]) {
        if (k.startsWith(prefix)) {
          const rel = k.slice(prefix.length);
          host.files.set(win32.join(to, rel), v);
          stagedFiles.delete(k);
        }
      }
      return { ok: true };
    },
    run: (cmd, args, env) => {
      if (/wsl/i.test(cmd)) host.wslCalls += 1;
      if (/Start-Process.*RunAs/i.test(args.join(' '))) host.adminCalls += 1;
      if (args.some((arg) => arg.includes("GetEnvironmentVariable('Path','Machine')"))) {
        return { code: 0, stdout: [host.env.PATH, host.userPath].filter(Boolean).join(';') };
      }
      if (cmd === 'where' && args[0] === 'node') {
        const found = (env?.PATH ?? '').split(';').some((dir) => normalizeWinPathKey(dir) === normalizeWinPathKey(NODE_INSTALL_DIR))
          && hostExists(host, win32.join(NODE_INSTALL_DIR, 'node.exe'));
        return { code: found ? 0 : 1, stdout: found ? win32.join(NODE_INSTALL_DIR, 'node.exe') : '' };
      }
      // 5f92a13276 verifies npx through cmd.exe, as Windows actually executes .cmd files.
      // #53602 also probes npm.cmd -v and requires non-empty stdout to confirm npm is measured.
      if (cmd === 'cmd' && args[0] === '/d' && args[1] === '/c' && args[3] === '-v') {
        const targetKey = normalizeWinPathKey(args[2]!);
        for (const [existing, version] of host.files.entries()) {
          if (normalizeWinPathKey(existing) === targetKey) {
            return { code: 0, stdout: `${version}\n` };
          }
        }
        return { code: 1, stdout: '' };
      }
      const key = normalizeWinPathKey(cmd);
      for (const [existing, version] of host.files.entries()) {
        if (normalizeWinPathKey(existing) === key && (args[0] === '-v' || args[0] === '--version')) {
          return { code: 0, stdout: version };
        }
      }
      return { code: 1, stdout: '' };
    },
  };
}

function makeWinGitDeps(host: SyntheticNoWingetHost, opts: { corruptGit?: boolean } = {}): Partial<WinUserGitDeps> {
  const gitPolicy = bundledGitPolicy();
  const staged = new Set<string>();
  const validPayload = new TextEncoder().encode('valid-mingit-archive');
  const validSha = createHash('sha256').update(validPayload).digest('hex');
  return {
    bundledRoot: null,
    attempts: 1,
    pin: { url: gitPolicy.url, sha256: validSha },
    exists: (p) => hostExists(host, p) || staged.has(normalizeWinPathKey(p)),
    mkdir: () => {},
    remove: () => {},
    writeFile: () => {},
    fetchArchive: async (url: string) => {
      host.downloads.push(url);
      return new Response(Uint8Array.from(opts.corruptGit ? host.minGitBytes : validPayload), { status: 200 });
    },
    extract: (_archive, into) => {
      host.commands.push('tar.exe -xf');
      staged.add(normalizeWinPathKey(win32.join(into, 'cmd\\git.exe')));
      return true;
    },
    move: (from, to) => {
      const fromKey = normalizeWinPathKey(win32.join(from, 'cmd\\git.exe'));
      if (staged.has(fromKey)) {
        staged.delete(fromKey);
        host.files.set(win32.join(to, 'cmd\\git.exe'), 'git version 2.56.1.windows.2');
      }
    },
    smoke: (exe) => hostExists(host, exe) || staged.has(normalizeWinPathKey(exe)),
    ensurePath: (dir) => {
      const parts = host.userPath.split(';').filter(Boolean);
      if (!parts.some((p) => normalizeWinPathKey(p) === normalizeWinPathKey(dir))) {
        host.userPath = [...parts, dir].join(';');
        host.pathWrites.push(host.userPath);
      }
      return { ok: true };
    },
  };
}

async function runDoctorCli(
  host: SyntheticNoWingetHost,
  args: string[],
  opts: { corruptGit?: boolean } = {},
): Promise<{ payload: Record<string, any>; prompts: number; exitCode: number }> {
  let prompts = 0;
  let exitCode = 0;
  const output: string[] = [];
  const winGit = makeWinGitDeps(host, opts);
  const deps: DoctorCliDeps = {
    repositoryRoot: '/repo',
    readFile: (path: string) => path.endsWith('.env.example')
      ? 'SYNTHETIC_OPT_KEY=\n'
      : path.endsWith('external-commands.yaml')
        ? 'commands:\n  - name: git\n    tier: required\n    probe: path\n'
        : '',
    exists: (path: string) => path.endsWith('.env.example') || path.endsWith('external-commands.yaml') || path.endsWith('python.exe') || path.endsWith('uv.exe'),
    env: host.env,
    home: USERPROFILE,
    platform: 'win32',
    arch: 'x64',
    userConfig: { registry: { discovery: { firecrawl: { apiKey: '' } } } } as UserConfig,
    commandExists: (name: string) => {
      if (name === 'winget') return false;
      if (name === 'git') return hostExists(host, win32.join(GIT_CMD_DIR, 'git.exe'));
      return false;
    },
    localLlmInventory: async () => ({ nodes: [], models: [], at: 0, cached: false, warnings: [] }),
    probeSubscriptionBrains: async () => [],
    probeNodeLts: async () => ({ installed: null, latestLts: null, minimumMajor: 20, outdated: true, install: 'winget install node' }),
    confirmNodeInstall: async () => { prompts += 1; return false; },
    gitInteractive: false,
    readiness: {
      platform: 'win32',
      provider: 'grok',
      ghOnPath: true,
      ghAuthStatus: 0,
      pathEntries: ['C:\\Windows\\System32'],
      installPrefix: null,
      health: { daemonSha: 'abc123def' },
      codeRevision: 'abc123def456',
      nodeOnPath: hostExists(host, win32.join(NODE_INSTALL_DIR, 'node.exe')),
      rgOnPath: true,
      codexOnPath: true,
    },
    winNode: makeWinNodeDeps(host),
    winGit,
    fetchArchive: winGit.fetchArchive,
    runWindowsPython: (_cmd, args) => ({
      code: 0,
      stdout: args.includes('-I') ? `${managedPythonRoot(host.env, USERPROFILE)}\n` : `Python ${declaredPythonVersion() ?? '3.12.12'}\n`,
      stderr: '',
    }),
    runGitInstallCommand: (command, cmdArgs) => {
      host.commands.push([command, ...cmdArgs].join(' '));
      return { status: 0 };
    },
    out: { log: (line: string) => output.push(line) },
    err: { error: () => {} },
    setExitCode: (code: number) => { exitCode = code; },
  };
  const program = new Command().exitOverride();
  registerDoctorCommand(program, deps);
  await program.parseAsync(['doctor', ...args], { from: 'user' });
  const payload = JSON.parse(output.at(-1)!) as Record<string, any>;
  return { payload, prompts, exitCode };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-DOCTOR-NO-WINGET-FALLBACK',
    title: 'Windows doctor --fix without winget installs Node and MinGit in user scope with SHA-256 verification and approval',
    async run(ctx) {
      const nodePolicy = loadWinNativeNodePolicy();
      const gitPolicy = bundledGitPolicy();

      // 1. Without winget, gitInstallPlan selects user-scope MinGit (tar.exe -xf, no sudo/admin).
      const plan = gitInstallPlan({ platform: 'win32', has: () => false });
      assert.deepEqual(plan.command, ['tar.exe', '-xf']);
      assert.equal(plan.minGit, true);
      assert.equal(plan.needsSudo, false);

      // 2. Execution approval gate: without --yes, nothing is downloaded or installed, and no winget Node prompt fires.
      const unconfirmedHost = createHost();
      const unconfirmed = await runDoctorCli(unconfirmedHost, ['--fix', '--json']);
      assert.equal(unconfirmed.prompts, 0, 'native win-node repair must suppress winget Node prompt');
      assert.equal(unconfirmed.payload.gitPlan?.minGit, true);
      assert.equal(unconfirmed.payload.gitInstall?.ran, false);
      assert.equal(unconfirmed.payload.results, undefined);
      assert.equal(unconfirmedHost.downloads.length, 0);
      assert.equal(unconfirmedHost.commands.length, 0);
      assert.equal(unconfirmedHost.userPath, '');
      assert.ok(
        unconfirmed.payload.plan.items.some((i: { id: string; status: string }) => i.id === 'win-node' && i.status === 'fixable'),
        'win-node must be fixable in plan',
      );

      // 3. One confirmed run (`doctor --fix --yes --json`) installs Node and MinGit from official sources in user scope.
      const okHost = createHost();
      const confirmed = await runDoctorCli(okHost, ['--fix', '--yes', '--json']);
      assert.equal(confirmed.exitCode, 0);
      assert.equal(confirmed.prompts, 0);
      assert.equal(okHost.adminCalls, 0, 'zero administrator/UAC calls');
      assert.equal(okHost.wslCalls, 0, 'zero WSL calls');
      assert.equal(confirmed.payload.gitInstall?.ran, true);
      assert.equal(confirmed.payload.gitInstall?.ok, true);
      assert.equal(
        confirmed.payload.results?.items?.find((i: { id: string }) => i.id === 'win-node')?.result,
        'fixed',
      );
      assert.ok(
        okHost.downloads.includes(`https://nodejs.org/dist/${nodePolicy.version}/SHASUMS256.txt`),
        'Node SHASUMS256.txt downloaded from official nodejs.org',
      );
      assert.ok(
        okHost.downloads.includes(`https://nodejs.org/dist/${nodePolicy.version}/node-${nodePolicy.version}-win-x64.zip`),
        'Node zip downloaded from official nodejs.org',
      );
      assert.ok(okHost.downloads.includes(gitPolicy.url), 'MinGit downloaded from official Git for Windows release');
      assert.equal(hostExists(okHost, win32.join(NODE_INSTALL_DIR, 'node.exe')), true);
      assert.equal(hostExists(okHost, win32.join(GIT_INSTALL_DIR, 'cmd\\git.exe')), true);
      assert.ok(okHost.userPath.includes(NODE_INSTALL_DIR), 'Node user PATH updated');
      assert.ok(okHost.userPath.includes(GIT_CMD_DIR), 'MinGit user PATH updated');
      assert.equal(okHost.broadcasts, 1);

      // No dead-end human action remains for Node or git.
      const manualIds = (confirmed.payload.plan?.manual ?? []).map((m: { id: string }) => m.id);
      assert.equal(manualIds.includes('win-node'), false);
      assert.equal(manualIds.includes('git'), false);
      const manualLines: string[] = confirmed.payload.manualCommands ?? [];
      assert.equal(manualLines.some((l) => /winget|node|git/i.test(l)), false);

      // 4. Edge case E1: MinGit SHA-256 mismatch prevents extraction with pinned one-line reason.
      const badGitHost = createHost({ corruptGit: true });
      const badGit = await runDoctorCli(badGitHost, ['--fix', '--yes', '--json'], { corruptGit: true });
      assert.equal(badGit.payload.gitInstall?.ran, true);
      assert.equal(badGit.payload.gitInstall?.ok, false);
      assert.equal(badGit.payload.gitInstall?.detail, 'MinGit SHA-256 mismatch');
      assert.equal(badGit.payload.gitInstall?.detail.includes('\n'), false);
      assert.equal(badGitHost.commands.length, 0, 'tar.exe must not run on MinGit hash mismatch');
      assert.equal(hostExists(badGitHost, win32.join(GIT_INSTALL_DIR, 'cmd\\git.exe')), false);

      // 5. Edge case E1: Node SHA-256 mismatch prevents installation with pinned one-line reason.
      const badNodeHost = createHost({ corruptNode: true });
      const badNode = await runDoctorCli(badNodeHost, ['--fix', '--yes', '--json']);
      const nodeFail = badNode.payload.results?.items?.find((i: { id: string }) => i.id === 'win-node');
      assert.equal(nodeFail?.result, 'failed');
      assert.match(nodeFail?.reason ?? '', /SHA-256 mismatch/i);
      assert.equal((nodeFail?.reason ?? '').includes('\n'), false);
      assert.equal(hostExists(badNodeHost, win32.join(NODE_INSTALL_DIR, 'node.exe')), false);

      ctx.recorder.event('win.doctor.no_winget_fallback', {
        nodeDir: NODE_INSTALL_DIR,
        gitDir: GIT_INSTALL_DIR,
        downloads: okHost.downloads.length,
        adminCalls: okHost.adminCalls,
        gitMismatchReason: badGit.payload.gitInstall?.detail,
        nodeMismatchReason: nodeFail?.reason,
      });
      ctx.recorder.event('simkit.metric', {
        tasks: 5,
        completed: 5,
        hints: 0,
        calls: okHost.downloads.length,
        costUsd: 0,
        timeMs: 1,
      });
      return { ok: true };
    },
  },
];
