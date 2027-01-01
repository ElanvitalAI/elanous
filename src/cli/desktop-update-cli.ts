// DESKTOP-UPDATE-COMMAND — `eln desktop update`: the terminal way to the newest signed desktop app when its own screen is stuck.
// `eln update` moves the CLI only. Settings, seats and data are not touched: the installer is the same per-user one-click
// installer a person downloads (no administrator approval), and it opens Elanous when it is done.
import { execFile, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { existsSync } from 'node:fs';
import { probeDesktopSnapshot } from '../../apps/desktop/src/daemon-probe.js';
import { recordDesktopProbeLogs } from './desktop-probe-logs.js';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Command } from 'commander';
import { compare, valid } from 'semver';
import feedPolicy from '../../graphs/policies/desktop-update-feed.yaml';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import type { FeedFetch, verifiedFeedPointer } from '../platform/desktop-update-verify.js';
import type { InstallerSignatureVerifier } from '../office/elanous-rollout.js';

export interface DesktopUpdateDeps {
  platform?: NodeJS.Platform;
  locale?: string;
  fetch?: FeedFetch;
  trustedKeys?: Parameters<typeof verifiedFeedPointer>[1];
  /** The installed app's version · null = not installed · throws = could not be read. */
  installed?: () => Promise<string | null>;
  verifySignature?: InstallerSignatureVerifier;
  /** Start the verified installer and leave it running. */
  launch?: (installer: string) => Promise<void>;
  tempRoot?: string;
  write?: (line: string) => void;
  probeBundle?: (capabilityFile: string) => Promise<unknown>;
  defaultCapabilityFile?: string;
  /** The running app on this computer (desktop-update-door.ts). */
  door?: import('./desktop-update-door.js').UpdateDoorClient;
  remote?: import('./desktop-update-door.js').RemoteUpdate;
}

const WORDS = {
  en: {
    other: 'This command updates the Windows desktop app. In WSL, run it from a Windows terminal instead.',
    missing: 'The Elanous desktop app is not installed for this Windows user.',
    unreadable: 'The version of the installed Elanous could not be read, so nothing was installed. Close Elanous, open it again and retry.',
    feed: 'The update server could not be read. Check the internet connection and try again.',
    latest: (v: string) => `Elanous ${v} is up to date.`,
    found: (from: string, to: string) => `A new version is available: ${from} → ${to}`,
    how: 'Install it with: eln desktop update',
    downloading: 'Downloading and checking the signature…',
    refused: 'The downloaded file did not pass the signature check. Nothing was installed.',
    download: 'The new version could not be downloaded. Nothing was installed. Try again.',
    start: 'The installer could not be started. Nothing was changed.',
    started: (v: string) => `Installing Elanous ${v}. The app closes and opens again by itself. Your settings and data stay.`,
  },
  ko: {
    other: 'Windows 데스크톱 앱을 업데이트하는 명령입니다. WSL 이라면 Windows 터미널에서 실행하세요.',
    missing: '이 Windows 사용자에게 Elanous 데스크톱 앱이 설치되어 있지 않습니다.',
    unreadable: '설치된 Elanous 의 버전을 읽지 못해 아무것도 설치하지 않았습니다. Elanous 를 닫았다가 다시 열고 다시 시도하세요.',
    feed: '업데이트 서버를 읽지 못했습니다. 인터넷 연결을 확인하고 다시 시도하세요.',
    latest: (v: string) => `최신 버전입니다 (Elanous ${v}).`,
    found: (from: string, to: string) => `새 버전이 있습니다: ${from} → ${to}`,
    how: '설치하려면: eln desktop update',
    downloading: '내려받고 서명을 확인하는 중…',
    refused: '내려받은 파일이 서명 확인을 통과하지 못했습니다. 아무것도 설치하지 않았습니다.',
    download: '새 버전을 내려받지 못했습니다. 아무것도 설치하지 않았습니다. 다시 시도하세요.',
    start: '설치 프로그램을 시작하지 못했습니다. 바뀐 것은 없습니다.',
    started: (v: string) => `Elanous ${v} 을 설치합니다. 앱이 닫혔다가 저절로 다시 열립니다. 설정과 데이터는 그대로입니다.`,
  },
};

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error)).split('\n')[0]!;

/** The per-user install writes HKCU …\Uninstall with DisplayName «Elanous» (electron-builder `uninstallDisplayName`: the product
 *  name alone). A name with the version behind it is read too. Other products («Elanous Atelier») never match. */
export const INSTALLED_DISPLAY_NAME = '^Elanous( \\d.*)?$';

async function installedVersion(): Promise<string | null> {
  const { spawnWindowsPowerShell } = await import('../platform/win-powershell-child.cjs');
  const { stdout } = await spawnWindowsPowerShell((exe: string, args: string[], env: NodeJS.ProcessEnv) =>
    promisify(execFile)(exe, args, { windowsHide: true, env, timeout: feedPolicy.client_check_timeout_ms }), ['-NoProfile', '-NonInteractive', '-Command', `
      $ErrorActionPreference = 'Stop'
      $rows = Get-ChildItem 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall' | Get-ItemProperty -ErrorAction SilentlyContinue
      $rows | Where-Object { $_.DisplayName -match '${INSTALLED_DISPLAY_NAME}' } | Select-Object -First 1 -ExpandProperty DisplayVersion
    `], process.env);
  const text = String(stdout).trim();
  if (text && !valid(text)) throw new Error(`unreadable version: ${text}`);
  return text || null;
}

function launchInstaller(installer: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(installer, [], { detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

/** 0 = up to date, a version was shown (--check) or the verified installer is running · 1 = nothing was changed. */
export async function runDesktopUpdate(options: { check?: boolean; on?: string; now?: boolean; json?: boolean }, deps: DesktopUpdateDeps = {}): Promise<number> {
  const platform = deps.platform ?? process.platform;
  // UPDATE-WITHOUT-ASKING — what the running app knows, here or over ssh. Plain `eln desktop update` on Windows stays the signed installer.
  if (options.on !== undefined || options.now || options.json || platform === 'darwin') {
    const { runUpdateRoad } = await import('./desktop-update-door.js');
    return runUpdateRoad(options, { platform, locale: deps.locale, door: deps.door, remote: deps.remote, write: deps.write });
  }
  const t = WORDS[(deps.locale ?? Intl.DateTimeFormat().resolvedOptions().locale).toLowerCase().startsWith('ko') ? 'ko' : 'en'];
  const write = deps.write ?? ((line: string) => { process.stdout.write(`${line}\n`); });
  const stop = (line: string) => { write(line); return 1; };
  if (platform !== 'win32') return stop(t.other);

  // Without the installed version nobody can say that the new one is newer: stop, never downgrade.
  let current: string | null;
  try { current = await (deps.installed ?? installedVersion)(); } catch (error) { return stop(`${t.unreadable} (${reason(error)})`); }
  if (current === null) return stop(t.missing);

  const { verifiedFeedPointer } = await import('../platform/desktop-update-verify.js');
  let latest: string | null;
  try {
    const response = await (deps.fetch ?? fetch)(new URL('pointer.json', feedPolicy.public_feed_base), {
      redirect: 'error', signal: AbortSignal.timeout(feedPolicy.verify.request_timeout_ms),
    });
    if (!response.ok) return stop(t.feed);
    latest = valid(verifiedFeedPointer(await response.json(), deps.trustedKeys).channels?.stable?.win32?.version);
  } catch { return stop(t.feed); }
  if (!latest) return stop(t.feed);
  if (compare(current, latest) >= 0) { write(t.latest(current)); return 0; }
  write(t.found(current, latest));
  if (options.check) { write(t.how); return 0; }

  write(t.downloading);
  let stagingDir: string | undefined;
  const drop = () => { try { if (stagingDir) rmSync(stagingDir, { recursive: true, force: true }); } catch { /* Windows cleans its own temp folder */ } };
  let verified: Awaited<ReturnType<typeof import('../office/elanous-rollout.js').resolveOfficialWindowsInstaller>>;
  try {
    const { resolveOfficialWindowsInstaller } = await import('../office/elanous-rollout.js');
    stagingDir = mkdtempSync(join(deps.tempRoot ?? tmpdir(), 'elanous-update-'));
    verified = await resolveOfficialWindowsInstaller({
      stagingDir, fetch: deps.fetch, trustedKeys: deps.trustedKeys, downloadTimeoutMs: feedPolicy.cli_download_timeout_ms,
      verifySignature: deps.verifySignature ?? (async file => {
        const { authenticode } = await import('../platform/desktop-update-verify.js');
        return authenticode(file).catch(() => ({ valid: false }));
      }),
    });
  } catch (error) { drop(); return stop(`${t.download} (${reason(error)})`); }
  if (!verified.ok) { drop(); return stop(`${verified.stage === 'verify' ? t.refused : t.download} (${verified.reason})`); }
  // A feed that moved back between the two reads must not downgrade the app.
  if (compare(verified.version, current) <= 0) { drop(); write(t.latest(current)); return 0; }
  try { await (deps.launch ?? launchInstaller)(verified.installerPath); } catch { drop(); return stop(t.start); }
  write(t.started(verified.version));
  return 0;
}

export async function runDesktopProbe(capabilityFile: string | undefined, deps: DesktopUpdateDeps = {}): Promise<number> {
  const write = deps.write ?? ((line: string) => console.log(line));
  const file = capabilityFile ?? deps.defaultCapabilityFile ?? process.env.ELANOUS_DESKTOP_SNAPSHOT_FILE ?? join(elanousStateRoot(), 'desktop-snapshot.json');
  try {
    const probe = deps.probeBundle ?? (await import('../../apps/desktop/src/daemon-probe.js')).probeDesktopBundle;
    const bundle = await probe(file);
    write(JSON.stringify(bundle));
    return 0;
  } catch (error) {
    write(`Desktop probe failed: ${reason(error)}`);
    return 1;
  }
}

function localDesktopSnapshotCapability(home = homedir(), platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  if (env.ELANOUS_DESKTOP_SNAPSHOT_FILE) return env.ELANOUS_DESKTOP_SNAPSHOT_FILE;
  const config = platform === 'darwin' ? join(home, 'Library', 'Application Support') :
    platform === 'win32' ? (env.APPDATA || join(home, 'AppData', 'Roaming')) : (env.XDG_CONFIG_HOME || join(home, '.config'));
  return join(config, '@elanous', 'desktop', 'desktop-snapshot.json');
}

export function registerDesktopCommand(program: Command, deps: DesktopUpdateDeps = {}): void {
  const desktop = program.command('desktop').description('The Elanous desktop app on this computer');
  desktop
    .command('update')
    .description('Windows: download the newest signed desktop app, check its signature and install it. Mac, or with an option below: what the running app waits for')
    .option('--check', 'only say whether a new version exists')
    .option('--on <computer>', 'another computer of yours (a name of ~/.ssh/config)')
    .option('--now', 'finish an update that is already there, without a question')
    .option('--json', 'the answer as one JSON line')
    .action(async (options: { check?: boolean; on?: string; now?: boolean; json?: boolean }) => { process.exitCode = await runDesktopUpdate(options, deps); });
  desktop
    .command('shot')
    .description('Save a picture of the Elanous window, here or on another computer (--on), and print where it is')
    .option('--on <computer>', 'the computer whose window it is (a name of ~/.ssh/config)')
    .option('--out <file>', 'where to save it (default: the desktop/shots folder of Elanous)')
    .action(async (options: { on?: string; out?: string }) => { process.exitCode = await (await import('./desktop-shot.js')).runDesktopShot(options); });
  desktop
    .command('probe [target]')
    .description('Collect the five-artifact diagnostic bundle or local snapshot from the running development desktop shell')
    .action(async (target?: string) => {
      if (target === 'localhost') {
        const file = localDesktopSnapshotCapability();
        if (!existsSync(file)) { console.error('Development desktop snapshot is unavailable.'); process.exitCode = 1; return; }
        try {
          const result = await probeDesktopSnapshot(file);
          recordDesktopProbeLogs(result);
          console.log(JSON.stringify(result));
        }
        catch (error) { console.error(`Desktop probe failed: ${reason(error)}`); process.exitCode = 1; }
        return;
      }
      if (target && !target.includes('/') && !target.includes('\\') && !target.endsWith('.json') && !existsSync(target)) {
        console.error('Only localhost is supported by the development desktop probe.');
        process.exitCode = 1;
        return;
      }
      process.exitCode = await runDesktopProbe(target, deps);
    });
}
