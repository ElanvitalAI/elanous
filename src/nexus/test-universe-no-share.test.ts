// TEST-UNIVERSE-NO-TAILNET-SHARE proof (universe ops-synthetic · security4 authz). Only the tailscale process is fake: the
// `node:child_process` execFile boundary answers `tailscale status --json` (Running) and records every `tailscale serve`
// (and any sudo around it). Everything above it is the real path: the headless daemon's own mount, `pwa start --https`, the
// real switch read, the real instance resolver.
//   U1: the operational config with the share ON copied into a temporary --config-dir → headless daemon boots → serve 0.
//   explicit flag: `pwa start --https` in the same test universe → serve 1 (the one way in).
//   E1: an instance that resolves to the operational root reads its switch as is → the real mount serves (serve 1);
//       `config sync-test` leaves the operational config byte-identical and writes disabled into the test copy.
import * as realChildProcess from 'node:child_process';
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runNexus } from './index.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { resetUserConfig } from '../user-config.js';
import { mountShareIfEnabled, readShareSwitch } from '../cli/share-auto-mount.js';
import { runPwaStart } from '../cli/pwa-start.js';
import { buildTestSafeRawConfig, syncTestConfig } from '../cli/config-test-sync.js';
import { resolveInstance } from '../instance/resolve.js';
import { debug } from '../debug/log.js';
import { shareUniverse, shareUniverseOf } from './onboarding/test-universe-share.js';

// ⛔ R-TST23 — mock.module is process-wide: hold the real module from the top and put it back at the end.
const originalChildProcess = { ...realChildProcess };
const tailscaleCalls: Array<{ cmd: string; args: readonly string[] }> = [];
const isTailscale = (cmd: string, args: readonly string[]) => /tailscale/iu.test(cmd) || (cmd === 'sudo' && args.some((a) => /tailscale/iu.test(a)));
beforeAll(() => {
  const fakeExecFile = ((cmd: string, args: readonly string[], ...rest: unknown[]) => {
    if (!isTailscale(cmd, args ?? [])) return (originalChildProcess.execFile as (...a: unknown[]) => unknown)(cmd, args, ...rest);
    tailscaleCalls.push({ cmd, args: [...(args ?? [])] });
    const cb = rest.find((r) => typeof r === 'function') as ((err: Error | null, stdout: string, stderr: string) => void) | undefined;
    const status = JSON.stringify({ BackendState: 'Running', Self: { HostName: 'hq', DNSName: 'hq.example.ts.net.', TailscaleIPs: ['100.64.0.9'] } });
    queueMicrotask(() => cb?.(null, args?.includes('status') ? status : '', ''));
    return {} as ReturnType<typeof realChildProcess.execFile>;
  }) as unknown as typeof realChildProcess.execFile;
  mock.module('node:child_process', () => ({ ...originalChildProcess, execFile: fakeExecFile }));
});
afterAll(() => { mock.module('node:child_process', () => originalChildProcess); });

const dirs: string[] = [];
afterEach(() => {
  resetUserConfig();
  resetElanousConfigDir();
  tailscaleCalls.length = 0;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
// realpath: the daemon refuses state dirs whose realpath differs (macOS /var → /private/var).
const tmp = (prefix: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), prefix))); dirs.push(d); return d; };
/** Mounts only: `tailscale serve …` that publishes (a read-only `serve status` the daemon also runs is not a share). */
const serveCalls = () => tailscaleCalls.filter((c) => c.args.includes('serve') && !c.args.includes('status')).length;

/** The operational config as an operator has it: the tailnet share switched ON. */
const operationalConfig = JSON.stringify({ global: { nexus: { pwa: { shareTailnet: 'enabled', keep: 'me' } }, theme: 'dark' }, telegram: { enabled: false } }, null, 2);

/** Boot a headless daemon on the current config dir through its OWN mount path; wait for the mount's verdict trace. */
async function bootDaemon(): Promise<string> {
  let verdict = '';
  let seen!: () => void;
  const settled = new Promise<void>((resolve) => { seen = resolve; });
  const originalLog = debug.log;
  debug.log = ((category: string, event: string, data?: unknown) => {
    if (category === 'share.auto-mount' && ['skipped', 'serving', 'failed'].includes(event)) { verdict = `${event}:${(data as { reason?: string } | undefined)?.reason ?? ''}`; seen(); }
    return originalLog.call(debug, category, event, data as Record<string, unknown>);
  }) as typeof debug.log;
  let finish!: () => void;
  const done = new Promise<void>((resolve) => { finish = resolve; });
  try {
    const boot = runNexus({
      headless: true, skipHeadlessSetupCheckForTesting: true, headlessDoneForTesting: done,
      autoMountShare: true, skipHttpServer: false, skipSupervisor: true, skipRuntimeApi: true,
      skipPushcutChannel: true, skipPwaChannel: true, skipTelegramChannel: true, skipTerminalChannel: true, skipDiscordChannel: true,
      skipIntentPrediction: true,
      pwaShareDisableFn: async () => ({ exitCode: 0 }),
    });
    await Promise.race([settled, new Promise((resolve) => setTimeout(resolve, 20_000))]); // 출처: src/nexus/index.test.ts runHeadlessShareLifecycle — the mount runs right after the listener binds
    finish();
    await boot;
  } finally {
    debug.log = originalLog;
  }
  return verdict;
}

describe('TEST-UNIVERSE-NO-TAILNET-SHARE', () => {
  test('U1: the operational config (share ON) copied into a temporary --config-dir → the daemon boots → serve 0', async () => {
    const operational = tmp('ops-config-');
    writeFileSync(join(operational, 'config.json'), operationalConfig);
    const copied = tmp('test-universe-');
    copyFileSync(join(operational, 'config.json'), join(copied, 'config.json')); // a plain copy, not even sync-test
    setElanousConfigDir(copied);
    resetUserConfig();
    expect(shareUniverse()).toBe('test');
    expect(await bootDaemon()).toBe('skipped:switch-disabled');
    expect(serveCalls()).toBe(0);
    // The copy itself still says enabled — the guard is the universe, not the file.
    expect(JSON.parse(readFileSync(join(copied, 'config.json'), 'utf8')).global.nexus.pwa.shareTailnet).toBe('enabled');
  }, 60_000); // 출처: src/nexus/index.test.ts runHeadlessShareLifecycle — a headless boot with the HTTP listener

  test('explicit flag: `pwa start --https` in the same test universe mounts the share (the one way in)', async () => {
    const copied = tmp('test-universe-https-');
    writeFileSync(join(copied, 'config.json'), operationalConfig);
    setElanousConfigDir(copied);
    resetUserConfig();
    const out = { logs: [] as string[], log(s: string) { this.logs.push(s); }, error(s: string) { this.logs.push(s); } };
    const result = await runPwaStart({ https: true, httpPort: 31452, out, bgLaunchFn: async () => ({ exitCode: 0 }) });
    expect(result.exitCode).toBe(0);
    expect(serveCalls()).toBe(1);
    // And the same command without the flag mounts nothing.
    tailscaleCalls.length = 0;
    await runPwaStart({ httpPort: 31453, out, bgLaunchFn: async () => ({ exitCode: 0 }) });
    expect(serveCalls()).toBe(0);
  }, 60_000); // 출처: test/cli-pwa-start.test.ts — runPwaStart with the bg launch stubbed

  test('E1: an instance on the operational root reads the share switch as is → the real mount serves', async () => {
    const home = tmp('ops-home-');
    const opsRoot = join(home, '.elanous');
    mkdirSync(opsRoot, { recursive: true });
    writeFileSync(join(opsRoot, 'config.json'), operationalConfig);
    setElanousConfigDir(opsRoot);
    resetUserConfig();
    // The same resolver every universe check uses, with this fixture's home as the operational one.
    const universe = shareUniverseOf(resolveInstance({ explicitFlagRoot: opsRoot, prodRoot: opsRoot }));
    expect(universe).toBe('prod');
    expect(readShareSwitch(universe)).toBe('enabled');
    const mounted = await mountShareIfEnabled({ httpPort: 31454, readShareSwitchFn: () => readShareSwitch(universe) });
    expect(mounted.outcome).toBe('serving');
    expect(serveCalls()).toBe(1);
    // A test root and a sim run read the very same file as disabled.
    expect(readShareSwitch(shareUniverseOf(resolveInstance({ explicitFlagRoot: join(home, 'other'), prodRoot: opsRoot })))).toBe('disabled');
    expect(shareUniverseOf({ kind: 'prod' }, { ELANOUS_SIM_UNIVERSE: '1' })).toBe('sim');
  });

  test('E1: `config sync-test` writes disabled into the test copy, keeps every other setting, leaves the operational config byte-identical', () => {
    const operational = tmp('ops-config-sync-');
    writeFileSync(join(operational, 'config.json'), operationalConfig);
    const before = readFileSync(join(operational, 'config.json'));
    const testDir = tmp('test-copy-');
    syncTestConfig(testDir, operational);
    expect(readFileSync(join(operational, 'config.json')).equals(before)).toBe(true);
    const copy = JSON.parse(readFileSync(join(testDir, 'config.json'), 'utf8')) as { global: Record<string, any> };
    expect(copy.global.nexus.pwa).toEqual({ shareTailnet: 'disabled', keep: 'me' });
    expect(copy.global.theme).toBe('dark');
    expect(buildTestSafeRawConfig({ global: { theme: 'dark' } }).global).toEqual({ theme: 'dark' });
  });
});
