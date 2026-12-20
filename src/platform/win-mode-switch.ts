// The Windows CLI owns DPAPI. Only stdin crosses into the kit's WSL CLI.
// A successful, verified import is the receipt the desktop needs before retiring native mode.
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import policyPack from '../../graphs/policies/desktop-win-native-fallback.yaml';
import { limitedModeLocale } from '../ui/windows-limited-mode.js';
import { measureWslPresence, type ServiceQuery } from '../../apps/desktop/src/daemon-probe.js';
import { firstRunPolicy } from '../../apps/desktop/src/first-run-setup.js';
import { createWindowsAppHost, isWslBackupPath, nativePaths, type WindowsFallbackHost, type WslHost } from '../../apps/desktop/src/first-run-win-native.js';
import { createWindowsHost } from '../../apps/desktop/src/first-run-win.js';

import { randomUUID } from 'node:crypto';
import { linkSync, statSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse, stringify } from 'yaml';
import { windowsToWslPath } from '../../apps/desktop/src/wsl-path.js';
import { prodInstanceRoot, sameInstanceRoot } from '../instance/resolve.js';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { seatsFile, deviceSeatsFile, adoptSeat, readSeats, type SeatEntry } from '../kit/compute-grant/client.js';
import { userConfigPath, secretsPath } from '../nexus/config/paths.js';
import { readUserConfig, importWindowsConfig } from '../nexus/config/user-config.js';
import { dpapiBackupSnapshot, readSecretsFileRaw } from '../nexus/config/secrets/file-backend.js';
import { importSecretBatchAsync } from '../nexus/config/secrets/index.js';
import { encryptSecretBundle, decryptSecretBundle } from '../nexus/config/secrets/transfer.js';
import { ProjectStore, type Project } from '../project/project-store.js';

function requireMatch(ok: unknown): asserts ok {
  if (!ok) throw new Error('WSL_TRANSFER_INCOMPLETE');
}

const PROJECT_ID = /^[a-f\d]{8}-[a-f\d]{4}-[1-8][a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;

function projectFiles(dir: string) {
  return (existsSync(dir) ? readdirSync(dir).sort() : [])
    .filter(name => name.endsWith('.yaml') && PROJECT_ID.test(name.slice(0, -'.yaml'.length)));
}

function stateFiles() {
  const root = getElanousConfigDir();
  const { dir } = new ProjectStore();
  return [userConfigPath(), seatsFile(root), join(root, basename(deviceSeatsFile(root))),
    ...projectFiles(dir).map(name => join(dir, name))].filter(existsSync);
}

// Vault writes replace the file. Compare local file identity and timestamps
// against the import receipt without sending secret material across hosts.
function vaultStamp() {
  try {
    const stat = statSync(secretsPath(), { bigint: true });
    return [stat.ino, stat.mtimeNs, stat.ctimeNs].join('/');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
    throw error;
  }
}

function stateStamp() {
  const { stateGeneration: generation, wslBaseline } = readUserConfig({ strict: true });
  const files = [...stateFiles(), secretsPath()].filter(existsSync);
  const baseline = wslBaseline as { generation?: number; vault: string; concurrent: boolean } | undefined;
  const changed = !!baseline && (baseline.concurrent || baseline.vault !== vaultStamp()
    || (generation !== undefined && generation !== baseline.generation));
  return { changed, generation: typeof generation === 'number' && Number.isSafeInteger(generation) && generation >= 0 ? generation : undefined,
    mtime: files.reduce((latest, file) => Math.max(latest, statSync(file).mtimeMs), 0) };
}

type Stamp = ReturnType<typeof stateStamp>;

function newer(wsl: Stamp, windows: Stamp) {
  requireMatch(Number.isFinite(wsl.mtime) && Number.isFinite(windows.mtime));
  if (wsl.changed) return true;
  return wsl.generation !== undefined && windows.generation !== undefined
    ? wsl.generation > windows.generation : wsl.mtime > windows.mtime;
}

function backupTimestamp() {
  return new Date().toISOString().replace(/[-:]|\.\d{3}/g, '');
}

function backupWslState() {
  const root = getElanousConfigDir();
  const policy = policyPack.windows.upgrade;
  const parent = join(root, policy.backup_dir);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const base = join(parent, policy.backup_prefix + backupTimestamp());
  let dir = base;
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (error) {
    // Two transfers can finish in the same UTC second. Never reuse a snapshot.
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    dir = base + '-' + randomUUID();
    mkdirSync(dir, { mode: 0o700 });
  }
  for (const file of stateFiles()) {
    const target = join(dir, relative(root, file));
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    writeFileSync(target, readFileSync(file), { flag: 'wx', mode: 0o600 });
  }
  return dir;
}

function sourceState() {
  const root = getElanousConfigDir();
  const seats: SeatEntry[] = [];
  // The desktop keeps device seats on Windows. Adopt them into the CLI registry alongside CLI-only grants.
  for (const path of [seatsFile(root), join(root, basename(deviceSeatsFile(root)))]) {
    if (!existsSync(path)) continue;
    const held = readSeats(path);
    requireMatch(isDeepStrictEqual(JSON.parse(readFileSync(path, 'utf8')).seats, held));
    for (const seat of held) {
      checkSeat(seat, seats);
      if (!seats.some(s => s.grant === seat.grant)) seats.push(seat);
    }
  }
  // Windows absolute paths must be bridged before the Linux ProjectStore validates them.
  const { dir } = new ProjectStore();
  const projects = projectFiles(dir).map(name => {
    const project: Project = parse(readFileSync(join(dir, name), 'utf8'));
    requireMatch(name === `${project.id}.yaml`);
    if (!project.primaryFolder) return project;
    const primaryFolder = windowsToWslPath(project.primaryFolder);
    requireMatch(primaryFolder);
    return { ...project, primaryFolder };
  });
  const snapshot = dpapiBackupSnapshot(() => true, () => {});
  const vault = snapshot?.entries ?? readSecretsFileRaw().secrets;
  return { settings: readUserConfig({ strict: true }), seats, projects, vault };
}

// No temporary credential files, argv payloads, logger callbacks or forwarded child errors.
export async function transferWindowsState(wsl: Pick<WslHost, 'runCli'>, timeoutMs: number, repeat = false, overwrite = false) {
  const state = sourceState();
  const key = randomUUID();
  // Older receivers only know 'state' and must fail before writing a repeat without a backup.
  const data = JSON.stringify({ ...state, repeat, overwrite, stamp: stateStamp() });
  const bundle = await encryptSecretBundle({ version: 1, secrets: { [repeat ? 'repeatState' : 'state']: data } }, key);
  const result = await wsl.runCli(['doctor', 'wsl-receive'], {
    timeoutMs, input: JSON.stringify({ key, bundle }),
  });
  const [receipt, path, ...extra] = result.stdout.trim().split(/\r?\n/);
  requireMatch(result.code === 0 && receipt === 'WSL_IMPORT_OK' && !extra.length && (path ? isWslBackupPath(path) : !repeat));
  requireMatch(isDeepStrictEqual(sourceState(), state));
  return path;
}

function checkSeat(seat: SeatEntry, existing: SeatEntry[]) {
  requireMatch(seat.grant && seat.seat && seat.token);
  const previous = existing.find(s => s.grant === seat.grant);
  requireMatch(!previous || isDeepStrictEqual(previous, seat));
}

function checkProject(store: ProjectStore, project: Project, repeat = false) {
  // ProjectStore.get rejects non-UUIDs by returning null. Reject them before forming any filename.
  requireMatch(PROJECT_ID.test(project.id));
  const previous = store.get(project.id);
  requireMatch(repeat || !previous || isDeepStrictEqual(previous, project));
  return previous;
}

export async function receiveWindowsState(input: string) {
  const before = stateStamp();
  const { key, bundle } = JSON.parse(input);
  const payload = await decryptSecretBundle(bundle, key);
  const state: ReturnType<typeof sourceState> & { repeat?: boolean; overwrite?: boolean; stamp: Stamp } = JSON.parse(payload.secrets.repeatState ?? payload.secrets.state!);
  const { settings, seats, projects, vault } = state;
  const repeat = state.repeat === true;
  const store = new ProjectStore();
  const path = seatsFile(getElanousConfigDir());
  requireMatch(settings && !Object.hasOwn(settings, '__proto__') && settings.version === readUserConfig({ strict: true }).version);
  const existing = readSeats(path);
  for (const seat of seats) checkSeat(seat, repeat ? [] : existing);
  for (const project of projects) checkProject(store, project, repeat);
  const current = readSecretsFileRaw().secrets;
  const changes: Record<string, string> = Object.create(null);
  const conflicts: string[] = [];
  for (const [id, value] of Object.entries(vault)) {
    requireMatch(typeof value === 'string' && value && !Object.hasOwn(Object.prototype, id));
    if (Object.hasOwn(current, id)) {
      if (current[id] === value) continue;
      requireMatch(repeat);
      const base = `${id}.wsl-prev-${backupTimestamp()}`;
      let backup = base;
      while ([current, vault, changes].some(entries => Object.hasOwn(entries, backup))) backup = `${base}-${randomUUID()}`;
      changes[backup] = current[id]!;
      conflicts.push(id);
    }
    changes[id] = value;
  }
  if (repeat && newer(stateStamp(), state.stamp)) requireMatch(state.overwrite === true);
  const backup = repeat || stateFiles().length ? backupWslState() : undefined;
  // Archive and replace under the same vault lock. A newly occupied backup ID aborts the batch.
  if (Object.keys(changes).length) requireMatch((await importSecretBatchAsync(changes, repeat, conflicts)).imported);
  const importedVault = vaultStamp();
  const restored = readSecretsFileRaw().secrets;
  requireMatch(Object.entries({ ...vault, ...changes }).every(([id, value]) => restored[id] === value));
  let expectedGeneration = before.generation ?? 0;
  for (const seat of seats) if (!existing.some(s => isDeepStrictEqual(s, seat))) {
    await adoptSeat(seat, path);
    expectedGeneration++;
  }
  for (const project of projects) {
    const previous = checkProject(store, project, repeat);
    if (isDeepStrictEqual(previous, project)) continue;
    mkdirSync(store.dir, { recursive: true, mode: 0o700 });
    const file = join(store.dir, `${project.id}.yaml`);
    // Publish only validated files. A hard link preserves exclusive creation if another writer wins.
    const temp = mkdtempSync(join(store.dir, '.upgrade-'));
    try {
      const staged = new ProjectStore(temp);
      mkdirSync(staged.dir, { mode: 0o700 });
      const candidate = join(staged.dir, basename(file));
      writeFileSync(candidate, stringify(project), { mode: 0o600, flag: 'wx' });
      requireMatch(checkProject(staged, project));
      if (previous) renameSync(candidate, file);
      else linkSync(candidate, file);
    } finally { rmSync(temp, { recursive: true, force: true }); }
    requireMatch(checkProject(store, project));
  }
  // Preserve settings the kit created on the destination, including WSL-only keys.
  const imported = importWindowsConfig(settings, expectedGeneration, importedVault);
  const saved = readUserConfig({ strict: true });
  requireMatch(isDeepStrictEqual({ ...saved, ...settings, stateGeneration: imported.stateGeneration,
    wslBaseline: imported.wslBaseline, global: { ...saved.global, ...settings.global },
    tabs: { ...saved.tabs, ...settings.tabs } }, saved));
  const adopted = readSeats(path);
  requireMatch(seats.every(seat => adopted.some(s => isDeepStrictEqual(s, seat))));
  return backup;
}

export function windowsModeText(env: NodeJS.ProcessEnv) {
  return policyPack.windows.upgrade[limitedModeLocale(env.ELANOUS_LANG ?? env.LANG ?? Intl.DateTimeFormat().resolvedOptions().locale)];
}

export type WindowsModeAction = 'wsl' | 'native' | 'invalid' | 'wsl-resume' | 'wsl-transfer' | 'wsl-receive' | 'wsl-state';
export interface WindowsModeDeps {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  home?: string;
  windowsHost?: WindowsFallbackHost;
  queryWslService?: ServiceQuery;
  wslProcess?: Pick<WslHost, 'runCli' | 'runDaemonHost'>;
  yes?: boolean;
  continueNative?: boolean;
  confirmWindowsMode?: (question: string) => Promise<boolean>;
  stdinText?: () => Promise<string>;
}

export async function runWindowsMode(mode: WindowsModeAction, deps: WindowsModeDeps) {
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const text = windowsModeText(env);
  if (mode === 'wsl-state') return platform === 'linux'
    ? { ok: true, line: JSON.stringify(stateStamp()) } : { ok: false, line: text.unsupported };
  if (mode === 'wsl-receive' && platform === 'linux' && (deps.stdinText || !process.stdin.isTTY)) {
    const backup = await receiveWindowsState(await (deps.stdinText?.() ?? Bun.stdin.text()));
    return { ok: true, line: backup ? `WSL_IMPORT_OK\n${backup}` : 'WSL_IMPORT_OK' };
  }
  if (platform !== 'win32' || mode === 'invalid' || mode === 'wsl-receive') return { ok: false, line: text.unsupported };
  const home = deps.home ?? homedir();
  // The installed desktop and its RunOnce entry belong to the Windows profile. An isolated CLI must not move that profile.
  if (!deps.windowsHost && !deps.wslProcess && !sameInstanceRoot(getElanousConfigDir(), prodInstanceRoot(home))) return { ok: false, line: text.unsupported };
  const policy = firstRunPolicy();
  const localAppData = env.LOCALAPPDATA ?? join(home, ...policyPack.windows.local_app_data_under_home);
  const options = { home, policy, localAppData, env, locale: env.ELANOUS_LANG ?? env.LANG };
  if (mode === 'wsl-transfer') {
    const wsl = deps.wslProcess ?? createWindowsHost(options);
    const receipt = join(nativePaths(localAppData, home).stateDir, policyPack.windows.upgrade.saved_marker);
    const backup = await transferWindowsState(wsl, policy.member.cliTimeoutMs, existsSync(receipt), deps.yes);
    const [cmd, ...args] = policy.restart.win32;
    requireMatch((await wsl.runDaemonHost(cmd!, args, { timeoutMs: policy.restart.timeoutMs })).code === 0);
    return { ok: true, line: backup ? `WSL_TRANSFER_OK\n${backup}` : 'WSL_TRANSFER_OK' };
  }
  const host = deps.windowsHost ?? createWindowsAppHost({
    ...options, appExe: process.execPath,
    // Reuse the kit's RunOnce lifecycle. Bun needs the entry point and a resume-only action.
    reg: async args => {
      const entry = process.argv[1];
      if (!entry || /["\r\n]/.test(entry)) return false;
      const command = args.map(arg => arg === `"${process.execPath}"` ? `${arg} "${entry}" doctor wsl-resume` : arg);
      return spawnSync('reg.exe', command, { windowsHide: true, timeout: policy.member.cliTimeoutMs, stdio: 'ignore' }).status === 0;
    },
  });
  const pending = host.upgradePending();
  if (mode === 'wsl-resume' && !pending) return { ok: false, reason: 'resume-missing', line: text.retry };
  if (mode === 'wsl' && host.mode() === 'wsl' && !pending) return { ok: false, line: text.unsupported };
  const installing = mode === 'wsl' && !pending;
  const presence = installing ? await measureWslPresence({ env, queryService: deps.queryWslService }) : undefined;
  if (presence === 'unknown') return { ok: false, reason: 'presence-unknown', line: text.retry };
  let overwrite = deps.yes === true;
  if (installing && !overwrite && existsSync(join(nativePaths(localAppData, home).stateDir, policyPack.windows.upgrade.saved_marker))) {
    const current = await host.wslState();
    requireMatch(current.code === 0);
    if (newer(JSON.parse(current.stdout), stateStamp())) {
      if (!await deps.confirmWindowsMode?.(text.newer)) return { ok: false, status: 'cancelled', line: text.cancelled };
      overwrite = true;
    }
  }
  let backupPath: string | undefined;
  const stage = mode === 'native' ? 'native' : pending ? 'attach' : presence === 'missing' ? 'elevate' : 'user';
  const result = await host.runKit({
    overwrite, onBackup: path => { backupPath = path; },
    mode: stage === 'native' ? 'user' : stage,
    continueNative: mode === 'native' && deps.continueNative,
    switchToWsl: installing, returnNative: mode === 'native', onLine: () => {}, onProgress: () => {},
  }).catch(() => null);
  if (!result) return { ok: false, reason: `kit-failed:${stage}`, line: text.retry };
  if (result.kitThrew) {
    const reason = result.detail ?? text.retry;
    return { ok: false, status: result.native ? 'native-restored' : 'native-recovery-failed', reason,
      line: reason + '\n' + text.retry_native + ' — elanous doctor --wsl' };
  }
  if (result.nativeChoice) return result.nativeChoice === 'port-busy'
    ? { ok: false, reason: 'port-busy', line: text.port_busy }
    : { ok: false, reason: 'distro-unknown', line: text.unknown + ' ' + text.continue_hint };
  if (result.declined) {
    const refusal = { ko: '관리자 승인을 거절했습니다.', en: 'Administrator approval declined.' };
    return { ok: false, status: 'declined', reason: 'kit-failed:declined', line: `${refusal[limitedModeLocale(env.ELANOUS_LANG ?? env.LANG ?? Intl.DateTimeFormat().resolvedOptions().locale)]} ${text.retry}` };
  }
  if (result.restartPending) return { ok: true, status: 'pending', line: text.pending };
  const ok = result.ok && !!result.native === (mode === 'native');
  const reason = !result.ok ? `kit-failed:${stage}` : !ok ? 'native-mismatch' : undefined;
  const line = ok ? mode === 'native' ? text.native : text.wsl : text.retry;
  return backupPath ? { ok, reason, backupPath, line: line + '\n' + text.backup.replace('{path}', () => backupPath!) } : { ok, reason, line };
}
