// WIN-POLICY-PATH-BAKED — 12-17 signed 0.4.17 on a clean Azure Win11 x64: the packaged first run stopped on «Checking this
// computer…» for good. Main stderr: ENOENT 'C:\wsign\src-0417\graphs\policies\shell-profiles.yaml' at getPolicy ←
// resolvePowerShell ← spawnWindowsPowerShell ← resumeRunning ← detect — `bun build` baked the build host's `__dirname`.
// Scenes on the real code: (C1) a bundle built from one folder, its build tree deleted and the bundle moved under another
// folder, reads the policy under plain Node (Electron's main runtime) · (E1) a first-run detect that throws (the same ENOENT)
// is a failed row with its cause and «Fix»; «Fix» checks this computer again and the run goes on.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, win32 } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { FirstRunSetup, parseFirstRunPolicy, type Detected, type SetupDeps } from '../../../../apps/desktop/src/first-run-setup.js';
import { createWindowsHost } from '../../../../apps/desktop/src/first-run-win.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const BAKED_ENOENT = "ENOENT: no such file or directory, open 'C:\\wsign\\src-0417\\graphs\\policies\\shell-profiles.yaml'";

const LEGACY = "console.log(JSON.stringify({ legacy: child.legacyPowerShell({ SYSTEMROOT: 'C:\\\\Windows' }) }));";
const PLANTED = 'System32\\Planted\\powershell.exe';

/** A tree laid out like the repository: the module and its policy at their repository-relative places. */
function tree(dir: string, source: string, policyText?: string): void {
  mkdirSync(join(dir, 'src/platform'), { recursive: true });
  mkdirSync(join(dir, 'graphs/policies'), { recursive: true });
  copyFileSync(source, join(dir, 'src/platform/win-powershell-child.cjs'));
  writeFileSync(join(dir, 'graphs/policies/shell-profiles.yaml'), policyText ?? readFileSync(join(repo, 'graphs/policies/shell-profiles.yaml'), 'utf8'));
  // WIN-PWSH7-CHILD-FIRST: the module also embeds (bundle) or reads (plain Node) the pwsh runtime lock beside it.
  copyFileSync(join(repo, 'graphs/policies/win-pwsh-runtime.lock.yaml'), join(dir, 'graphs/policies/win-pwsh-runtime.lock.yaml'));
  symlinkSync(join(repo, 'node_modules'), join(dir, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir'); // the `yaml` package the plain-Node branch needs
}

const plantedPolicy = () => readFileSync(join(repo, 'graphs/policies/shell-profiles.yaml'), 'utf8')
  .replace("path: 'System32\\WindowsPowerShell\\v1.0\\powershell.exe'", `path: '${PLANTED}'`);

interface Run { status: number | null; stdout: string; stderr: string }
const legacyOf = (run: Run) => (JSON.parse(run.stdout.trim()) as { legacy: string }).legacy;

/**
 * C1: build a bundle → (a) delete the build tree, or (b) leave a DIFFERENT policy at the baked path, or (c) leave unparsable
 * YAML there → move the bundle under another folder → run it under `node` (Electron's main runtime). The bundle must use the
 * policy it embedded in all three.
 */
export async function relocatedBundlePolicy(node: string, source = join(repo, 'src/platform/win-powershell-child.cjs'), parent = tmpdir()): Promise<{ baked: boolean; deleted: Run; planted: Run; garbage: Run }> {
  const root = realpathSync(mkdtempSync(join(parent, 'win-policy-baked-')));
  try {
    const build = join(root, 'build-host');
    tree(build, source);
    writeFileSync(join(build, 'entry.mjs'), ["import child from './src/platform/win-powershell-child.cjs';", LEGACY].join('\n'));
    const out = join(root, 'out');
    const result = await Bun.build({ entrypoints: [join(build, 'entry.mjs')], outdir: out, target: 'node' });
    assert.equal(result.success, true);
    const bakedDir = join(build, 'src/platform');
    const bundleText = readFileSync(join(out, 'entry.js'), 'utf8');
    const baked = bundleText.includes(bakedDir) || bundleText.includes(JSON.stringify(bakedDir).slice(1, -1));
    const installed = join(root, 'Programs', 'Elanous', 'resources', 'app-dist');
    mkdirSync(installed, { recursive: true });
    // Mirror apps/desktop/package.json ("type": "module") so plain Node loads the ESM bundle regardless of Node version or ancestor package.json.
    writeFileSync(join(installed, 'package.json'), '{"type":"module"}\n');
    renameSync(join(out, 'entry.js'), join(installed, 'main.js'));
    const run = (): Run => { const r = spawnSync(node, [join(installed, 'main.js')], { encoding: 'utf8', cwd: root }); return { status: r.status, stdout: r.stdout, stderr: r.stderr }; };
    const baked_policy = join(build, 'graphs/policies/shell-profiles.yaml');
    writeFileSync(baked_policy, plantedPolicy());
    const planted = run();
    writeFileSync(baked_policy, 'profiles: [\n  : not yaml {{{\n');
    const garbage = run();
    rmSync(build, { recursive: true, force: true });
    const deleted = run();
    return { baked, deleted, planted, garbage };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** Branch 2: plain unbundled Node beside the policy file (repository · npm postinstall) reads THAT file. */
export function plainNodePolicy(node: string, parent = tmpdir()): Run {
  const root = realpathSync(mkdtempSync(join(parent, 'win-policy-plain-')));
  try {
    tree(root, join(repo, 'src/platform/win-powershell-child.cjs'), plantedPolicy());
    const r = spawnSync(node, ['-e', `const child = require(${JSON.stringify(join(root, 'src/platform/win-powershell-child.cjs'))}); ${LEGACY}`], { encoding: 'utf8', cwd: root });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const MS = 1000; // 출처: first-run-join-account.test.ts fixture (#42315) — fake world values, not product bounds
const policy = parseFirstRunPolicy({
  desktop_first_run: {
    version: 1,
    installer: { url: 'https://example.test/o/r/releases/latest/download/install.sh', checksums_name: 'SHA256SUMS', args: ['--yes'], download_timeout_ms: MS, run_timeout_ms: MS, progress: [] },
    register: { darwin: ['nexus', 'install', '--launchd'], linux: ['nexus', 'install', '--systemd-user'], timeout_ms: MS },
    restart: { darwin: ['launchctl', 'kickstart'], linux: ['systemctl'], win32: ['systemctl'], timeout_ms: MS },
    health: { wait_ms: 3000, poll_ms: MS },
    shell_keys: { list_args: ['secret', 'shell-keys'], import_args: ['secret', 'shell-keys', '--import'], timeout_ms: MS, consent_file: 'c.json' },
    sign_in: { args: ['onboarding', 'sign-in', '--events'], again_args: ['onboarding', 'sign-in', '--events', '--again'], timeout_ms: MS },
    member: { sign_in_url: 'https://members.example.test/members/', session_cookie_url: 'https://members.example.test',
      session_cookie: '__Host-elanous_member_session', poll_ms: MS, timeout_ms: MS, cli_timeout_ms: MS },
    eta_sec: { account: 20, restore: 15, backup: 10, keys: 5, register: 10, health: 25, brain: 60, open: 2 },
    retries: { automatic: 1 },
    log: { max_lines: 200 },
    fallback_commands: { darwin: ['a'], linux: ['b'], win32: ['c'] },
    windows_kit: { log_file: 'l', resume_task: 'r', poll_ms: MS, timeout_ms: MS, progress: [], restart_match: 'x', fail_match: 'y', done_match: 'z' },
  },
});

/** E1: the first two detects throw the baked ENOENT, the third answers — the real FirstRunSetup state machine. */
export async function throwingDetect() {
  let detects = 0;
  const deps: SetupDeps = {
    policy, platform: 'darwin', uid: 501,
    resolveBin: () => '/h/bin/elanous',
    isRegistered: () => true,
    health: async () => ({ up: true, baseUrl: 'http://127.0.0.1:7777', setupMode: false }),
    httpGet: async () => ({ status: 404, location: null, body: new Uint8Array() }),
    saveInstaller: () => '/tmp/x',
    run: async () => ({ code: 0, stdout: '{"found":[]}\n' }),
    spawnSignIn: () => { throw new Error('unused'); },
    openInPane: () => {},
    readConsent: () => ({ account: 'not-now' }),
    writeConsent: () => {},
    sleep: () => new Promise((r) => setTimeout(r, 1)),
    openApp: () => {},
    detect: async (): Promise<Detected> => {
      detects += 1;
      if (detects <= 2) throw new Error(BAKED_ENOENT);
      return { state: 'healthy', bin: '/h/bin/elanous', baseUrl: 'http://127.0.0.1:7777' };
    },
  };
  const setup = new FirstRunSetup(deps);
  await setup.start();
  const failed = setup.snapshot();
  const log = setup.logText();
  await setup.retry(failed.steps[0]!.id);
  const second = setup.snapshot();
  await setup.retry(second.steps[0]!.id);
  return { failed, second, log, after: setup.snapshot(), detects };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-POLICY-PATH-BAKED',
  title: 'A relocated desktop bundle reads its embedded shell policy · a failed first check is a «Fix» row, not an endless check',
  async run(ctx) {
    const node = Bun.which('node');
    assert.ok(node, 'plain Node (the packaged app runtime) is needed for C1');
    // branch 1 · Bun runtime (this scene): the embedded policy
    const { legacyPowerShell } = await import('../../../platform/win-powershell-child.cjs');
    assert.match(legacyPowerShell({ SYSTEMROOT: 'C:\\Windows' }), /System32\\WindowsPowerShell/);
    // branch 3 · a relocated bundle: the embedded policy even when the baked folder holds another or broken policy
    const parent = ctx.universeRoot || tmpdir();
    const c1 = await relocatedBundlePolicy(node, undefined, parent);
    const canonical = parseYaml(readFileSync(join(repo, 'graphs/policies/shell-profiles.yaml'), 'utf8'));
    const expectedLegacy = win32.join('C:\\Windows', canonical.profiles.powershell.locations[0].path);
    assert.equal(c1.baked, true, 'the bundler still bakes the build folder — the fix must not depend on it');
    for (const [name, run] of Object.entries({ deleted: c1.deleted, planted: c1.planted, garbage: c1.garbage })) {
      assert.equal(run.status, 0, `${name}: expected Node exit 0 with embedded policy; observed exit ${run.status}${run.stderr.includes('ENOENT') ? ' (ENOENT)' : ''}`);
      assert.equal(run.status, 0, `${name}: ${run.stderr}`);
      assert.match(legacyOf(run), /System32\\WindowsPowerShell/, name);
      assert.equal(legacyOf(run), expectedLegacy, `${name}: relocated Node bundle must use the canonical embedded policy`);
    }
    // branch 2 · plain unbundled Node: the file beside the module
    const plain = plainNodePolicy(node, parent);
    assert.equal(plain.status, 0, plain.stderr);
    assert.ok(legacyOf(plain).endsWith(PLANTED), legacyOf(plain));
    // E1 · two failed checks, then a working one
    const e1 = await throwingDetect();
    for (const view of [e1.failed, e1.second]) {
      assert.notEqual(view.state, 'detecting');
      assert.equal(view.checkFailed, true);
      assert.equal(view.steps.length, 1);
      assert.equal(view.steps[0]!.status, 'failed');
      assert.match(view.steps[0]!.detail ?? '', /Could not check this computer.*ENOENT/);
    }
    assert.ok(e1.log.some((line) => line.includes('Could not check this computer')));
    assert.equal(e1.detects, 3);
    assert.equal(e1.after.checkFailed, undefined);
    assert.equal(e1.after.steps.some((s) => s.status === 'failed'), false);
    // Exercise the default resume probe through attach, without contacting a live daemon or starting PowerShell.
    const localAppData = mkdtempSync(join(parent, 'win-resume-'));
    try {
      let probes = 0;
      const host = createWindowsHost({
        policy, localAppData,
        env: { NODE_ENV: 'test', get ProgramFiles(): string { probes++; throw new Error(BAKED_ENOENT); } },
        sleep: async () => assert.fail('a failed probe must not poll a resumed kit'),
      });
      const result = await host.runKit({ mode: 'attach', onLine() {}, onProgress() {} });
      assert.equal(probes, 1);
      assert.deepEqual(result, {
        ok: false, restartPending: false, detail: 'The Windows setup kit did not finish its checks after restarting.',
      });
    } finally {
      rmSync(localAppData, { recursive: true, force: true });
    }
    ctx.recorder.event('desktop.win-policy-path', { bundle: ['deleted', 'planted', 'garbage'], plainNodeReadsFile: true, bakedFolder: c1.baked, failedChecks: 2, detects: e1.detects });
    return { ok: true };
  },
}];
