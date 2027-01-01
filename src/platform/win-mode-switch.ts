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
import { APP_AUTH_SIGNING_KEY_ID } from '../nexus/apps/app-auth-signing-key.js';
import { authStorePath } from '../oauth/store.js';
import { bundledCli, cliReleasePolicy, nodeHttpGet, pickCliSource, saveInstallerScript, savePackageFile } from '../../apps/desktop/src/first-run-cli-release.js';
import type { KitCliPackage } from '../../apps/desktop/src/first-run-setup.js';
import { parseSwitchRefusal, readSwitchHandover, switchRefusal, switchRefusalLine, switchRefusalText, type SwitchRefusal } from './wsl-switch-refusal.js';
import { chatsLine, type ChatsAsk } from './chats-move.js';
import { packageVersion } from '../version/code-revision.js';

function requireMatch(ok: unknown): asserts ok {
  if (!ok) throw new Error('WSL_TRANSFER_INCOMPLETE');
}

/** Why the takeover did not happen, said to the person in the app. Holds the names of keys, never a value. */
export class SwitchRefused extends Error {
  constructor(readonly refusal: SwitchRefusal) { super('WSL_TRANSFER_REFUSED'); }
}

/** Runs one half of the copy. A fault leaves with the name of the step it happened in and its kind; its message may hold a value. */
async function named<T>(side: 'windows' | 'ubuntu', work: (at: (step: string) => void) => Promise<T>): Promise<T> {
  let step = 'start';
  try { return await work(next => { step = next; }); }
  catch (error) {
    if (error instanceof SwitchRefused) throw error;
    const { name, message, code } = error as NodeJS.ErrnoException;
    const kind = message === 'WSL_TRANSFER_INCOMPLETE' ? 'check' : [name, code].filter(Boolean).join(' ');
    throw new SwitchRefused(switchRefusal('not-copied', [], `${side}/${step} ${kind}`) ?? { reason: 'not-copied', names: [], step: `${side}/${step}` });
  }
}

/**
 * The keys Elanous makes by itself at the first start of its service, on each side of the PC. Two sides therefore always hold two
 * values, and nobody ever typed either. A closed list: a key the person put in is never on it.
 */
const SELF_MADE_KEYS: readonly string[] = [APP_AUTH_SIGNING_KEY_ID];
const isSelfMade = (id: string): boolean => SELF_MADE_KEYS.some(key => id === key || id.startsWith(`${key}.${policyPack.windows.upgrade.backup_prefix}`));

/** Nobody has used Elanous on this side: no chat, no sign-in, no key, seat or project beyond what came from Windows. */
async function neverUsed(state: { vault: Record<string, string>; seats: SeatEntry[]; projects: Project[] }): Promise<boolean> {
  const { vault, seats, projects } = state;
  if (!Object.entries(readSecretsFileRaw().secrets).every(([id, value]) => isSelfMade(id) || vault[id] === value)) return false;
  if (!readSeats(seatsFile(getElanousConfigDir())).every(held => seats.some(seat => isDeepStrictEqual(seat, held)))) return false;
  if (!new ProjectStore().list().every(held => projects.some(project => project.id === held.id))) return false;
  if (existsSync(authStorePath())) {
    const { providers } = JSON.parse(readFileSync(authStorePath(), 'utf8')) as { providers?: object };
    if (Object.keys(providers ?? {}).length) return false;
  }
  const { listSessions } = await import('../session/index.js');
  return listSessions({ minMessages: 1 }).length === 0;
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
export async function transferWindowsState(wsl: Pick<WslHost, 'runCli'>, timeoutMs: number, repeat = false, overwrite = false, at: (step: string) => void = () => {}) {
  at('read');
  // The chats go in a step of their own after this one (`wsl-chats`): one that cannot be moved never ends the switch.
  const state = sourceState();
  at('pack');
  const key = randomUUID();
  // Older receivers only know 'state' and must fail before writing a repeat without a backup.
  const data = JSON.stringify({ ...state, repeat, overwrite, stamp: stateStamp() });
  const bundle = await encryptSecretBundle({ version: 1, secrets: { [repeat ? 'repeatState' : 'state']: data } }, key);
  at('send');
  const result = await wsl.runCli(['doctor', 'wsl-receive'], {
    timeoutMs, input: JSON.stringify({ key, bundle }),
  });
  const refusal = parseSwitchRefusal(result.stdout);
  if (result.code !== 0 && refusal) throw new SwitchRefused(refusal);
  at(`answer rc-${result.code ?? 'none'}`);
  const [receipt, path, ...extra] = result.stdout.trim().split(/\r?\n/);
  requireMatch(result.code === 0 && receipt === 'WSL_IMPORT_OK' && !extra.length && (path ? isWslBackupPath(path) : !repeat));
  at('changed-meanwhile');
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

export const receiveWindowsState = (input: string) => named('ubuntu', async at => {
  at('open');
  const before = stateStamp();
  const { key, bundle } = JSON.parse(input);
  const payload = await decryptSecretBundle(bundle, key);
  const state: ReturnType<typeof sourceState> & { repeat?: boolean; overwrite?: boolean; stamp: Stamp } = JSON.parse(payload.secrets.repeatState ?? payload.secrets.state!);
  const { settings, seats, projects, vault } = state;
  const repeat = state.repeat === true;
  const store = new ProjectStore();
  const path = seatsFile(getElanousConfigDir());
  at('settings-version');
  requireMatch(settings && !Object.hasOwn(settings, '__proto__') && settings.version === readUserConfig({ strict: true }).version);
  at('seats');
  const existing = readSeats(path);
  for (const seat of seats) checkSeat(seat, repeat ? [] : existing);
  at('projects');
  for (const project of projects) checkProject(store, project, repeat);
  at('keys');
  const current = readSecretsFileRaw().secrets;
  const changes: Record<string, string> = Object.create(null);
  const conflicts: string[] = [];
  const differing = repeat ? [] : Object.keys(vault).filter(id => Object.hasOwn(current, id) && current[id] !== vault[id]);
  if (differing.length) {
    const own = differing.filter(id => !SELF_MADE_KEYS.includes(id));
    if (own.length) throw new SwitchRefused({ reason: 'other-keys', names: own });
    if (!await neverUsed(state)) throw new SwitchRefused({ reason: 'ubuntu-used', names: [] });
  }
  for (const [id, value] of Object.entries(vault)) {
    requireMatch(typeof value === 'string' && value && !Object.hasOwn(Object.prototype, id));
    if (Object.hasOwn(current, id)) {
      if (current[id] === value) continue;
      const base = `${id}.wsl-prev-${backupTimestamp()}`;
      let backup = base;
      while ([current, vault, changes].some(entries => Object.hasOwn(entries, backup))) backup = `${base}-${randomUUID()}`;
      changes[backup] = current[id]!;
      conflicts.push(id);
    }
    changes[id] = value;
  }
  at('newer');
  if (repeat && newer(stateStamp(), state.stamp)) requireMatch(state.overwrite === true);
  at('backup');
  const backup = repeat || stateFiles().length ? backupWslState() : undefined;
  at('keys-write');
  // Archive and replace under the same vault lock. A newly occupied backup ID aborts the batch.
  if (Object.keys(changes).length) requireMatch((await importSecretBatchAsync(changes, repeat || conflicts.length > 0, conflicts)).imported);
  const importedVault = vaultStamp();
  const restored = readSecretsFileRaw().secrets;
  requireMatch(Object.entries({ ...vault, ...changes }).every(([id, value]) => restored[id] === value));
  at('seats-write');
  let expectedGeneration = before.generation ?? 0;
  for (const seat of seats) if (!existing.some(s => isDeepStrictEqual(s, seat))) {
    await adoptSeat(seat, path);
    expectedGeneration++;
  }
  at('projects-write');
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
  at('settings-write');
  const imported = importWindowsConfig(settings, expectedGeneration, importedVault);
  const saved = readUserConfig({ strict: true });
  // Compared as a file holds it: a Windows that never wrote its settings has no generation, and JSON drops such a field.
  const expected = JSON.stringify({ ...saved, ...settings, stateGeneration: imported.stateGeneration,
    wslBaseline: imported.wslBaseline, global: { ...saved.global, ...settings.global },
    tabs: { ...saved.tabs, ...settings.tabs } });
  requireMatch(isDeepStrictEqual(JSON.parse(expected), saved));
  at('seats-check');
  const adopted = readSeats(path);
  requireMatch(seats.every(seat => adopted.some(s => isDeepStrictEqual(s, seat))));
  return backup;
});

export function windowsModeText(env: NodeJS.ProcessEnv) {
  return policyPack.windows.upgrade[limitedModeLocale(env.ELANOUS_LANG ?? env.LANG ?? Intl.DateTimeFormat().resolvedOptions().locale)];
}

/** Runs in Ubuntu in both directions, while Elanous is stopped on both sides. */
async function moveChatsHere(input: string, drive = windowsToWslPath): Promise<string> {
  const { from, windows, locale } = JSON.parse(input) as ChatsAsk;
  const dir = typeof windows === 'string' ? drive(windows) : null;
  requireMatch((from === 'windows' || from === 'ubuntu') && dir && existsSync(dir));
  const { moveChats } = await import('../session/chats-between-sides.js');
  const sides = { windows: { side: 'windows', dir }, ubuntu: { side: 'ubuntu', dir: getElanousConfigDir() } } as const;
  const origin = policyPack.windows.upgrade[limitedModeLocale(locale)].chats.origin[from];
  return chatsLine(moveChats(sides[from], sides[from === 'windows' ? 'ubuntu' : 'windows'], title => origin.replace('{title}', () => title)));
}

export type WindowsModeAction = 'wsl' | 'native' | 'invalid' | 'wsl-resume' | 'wsl-transfer' | 'wsl-receive' | 'wsl-state' | 'wsl-chats' | 'wsl-work';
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
  /** Where Ubuntu sees a path of Windows. */
  drivePath?: (path: string) => string | null;
  /** The package of this very version for Ubuntu; null = there is none. Not asked when a host is handed in. */
  cliPackage?: () => Promise<KitCliPackage | null>;
}

/** Ubuntu gets the version Windows runs, never «the latest»: the package inside the app, or the signed update feed. */
async function sameVersionPackage(resourcesDir: string | undefined, localAppData: string): Promise<KitCliPackage | null> {
  const policy = cliReleasePolicy();
  const source = await pickCliSource(policy, { appVersion: packageVersion(), bundled: () => resourcesDir ? bundledCli(resourcesDir, policy) : null }, nodeHttpGet);
  if (source.kind === 'latest') return null;
  if (source.kind === 'bundled') return { version: source.version, installer: source.installer, tarball: source.tarball };
  const dir = join(localAppData, 'Elanous', 'setup-kit', 'feed');
  return { version: source.version, installer: saveInstallerScript(dir, source.installer), tarball: savePackageFile(dir, source.tarball, policy.packageName) };
}

export async function runWindowsMode(mode: WindowsModeAction, deps: WindowsModeDeps) {
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const text = windowsModeText(env);
  if (mode === 'wsl-state') return platform === 'linux'
    ? { ok: true, line: JSON.stringify(stateStamp()) } : { ok: false, line: text.unsupported };
  if (mode === 'wsl-work') {
    // What moving away would end in Ubuntu. The app asks before its question.
    if (platform !== 'linux') return { ok: false, line: text.unsupported };
    const { askService, serviceWork } = await import('./service-work.js');
    return { ok: true, line: `ELANOUS_WORK ${serviceWork(await askService())}` };
  }
  if (mode === 'wsl-chats' && platform === 'linux' && (deps.stdinText || !process.stdin.isTTY)) {
    return { ok: true, line: await moveChatsHere(await (deps.stdinText?.() ?? Bun.stdin.text()), deps.drivePath) };
  }
  if (mode === 'wsl-receive' && platform === 'linux' && (deps.stdinText || !process.stdin.isTTY)) {
    const backup = await receiveWindowsState(await (deps.stdinText?.() ?? Bun.stdin.text()));
    return { ok: true, line: backup ? `WSL_IMPORT_OK\n${backup}` : 'WSL_IMPORT_OK' };
  }
  if (platform !== 'win32' || mode === 'invalid' || mode === 'wsl-receive' || mode === 'wsl-chats') return { ok: false, line: text.unsupported };
  const home = deps.home ?? homedir();
  // The installed desktop and its RunOnce entry belong to the Windows profile. An isolated CLI must not move that profile.
  if (!deps.windowsHost && !deps.wslProcess && !sameInstanceRoot(getElanousConfigDir(), prodInstanceRoot(home))) return { ok: false, line: text.unsupported };
  const policy = firstRunPolicy();
  const localAppData = env.LOCALAPPDATA ?? join(home, ...policyPack.windows.local_app_data_under_home);
  const handover = readSwitchHandover(env);
  const options = { home, policy, localAppData, env, locale: env.ELANOUS_LANG ?? env.LANG };
  if (mode === 'wsl-transfer') {
    const wsl = deps.wslProcess ?? createWindowsHost(options);
    const receipt = join(nativePaths(localAppData, home).stateDir, policyPack.windows.upgrade.saved_marker);
    return named('windows', async at => {
      const backup = await transferWindowsState(wsl, policy.member.cliTimeoutMs, existsSync(receipt), deps.yes, at);
      const [cmd, ...args] = policy.restart.win32;
      at('ubuntu-restart');
      requireMatch((await wsl.runDaemonHost(cmd!, args, { timeoutMs: policy.restart.timeoutMs })).code === 0);
      return { ok: true, line: backup ? `WSL_TRANSFER_OK\n${backup}` : 'WSL_TRANSFER_OK' };
    });
  }
  const host = deps.windowsHost ?? createWindowsAppHost({
    ...options, appExe: handover.appExe ?? process.execPath,
    // Reuse the kit's RunOnce lifecycle. Bun needs the entry point and a resume-only action.
    // Started from the app, the app itself opens again: it shows the setup going on, where a bare Bun is an empty black window.
    ...(handover.appExe ? {} : { reg: async (args: readonly string[]) => {
      const entry = process.argv[1];
      if (!entry || /["\r\n]/.test(entry)) return false;
      const command = args.map(arg => arg === `"${process.execPath}"` ? `${arg} "${entry}" doctor wsl-resume` : arg);
      return spawnSync('reg.exe', command, { windowsHide: true, timeout: policy.member.cliTimeoutMs, stdio: 'ignore' }).status === 0;
    } }),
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
  let cliPackage: KitCliPackage | null | undefined;
  if (installing) {
    cliPackage = await (deps.cliPackage ?? (deps.windowsHost ? async () => undefined : () => sameVersionPackage(handover.resourcesDir, localAppData)))();
    if (cliPackage === null) return { ok: false, reason: 'no-same-version', line: switchRefusalText({ reason: 'no-same-version', names: [] }, options.locale) };
  }
  let backupPath: string | undefined;
  const stage = mode === 'native' ? 'native' : pending ? 'attach' : presence === 'missing' ? 'elevate' : 'user';
  const result = await host.runKit({
    overwrite, onBackup: path => { backupPath = path; },
    mode: stage === 'native' ? 'user' : stage,
    ...(cliPackage ? { cliPackage } : {}),
    continueNative: mode === 'native' && deps.continueNative,
    switchToWsl: installing, returnNative: mode === 'native', onLine: () => {}, onProgress: () => {},
  }).catch(() => null);
  if (!result) return { ok: false, reason: `kit-failed:${stage}`, line: text.retry };
  if (result.kitThrew) {
    const reason = result.detail ?? text.retry;
    return { ok: false, status: result.native ? 'native-restored' : 'native-recovery-failed', reason,
      line: reason + '\n' + text.retry_native + ' — elanous doctor --wsl' };
  }
  if (result.refusal) return { ok: false, reason: result.refusal.reason, names: result.refusal.names, step: result.refusal.step, line: switchRefusalText(result.refusal, options.locale) };
  if (result.nativeChoice) return result.nativeChoice === 'port-busy'
    ? { ok: false, reason: 'port-busy', line: text.port_busy }
    : { ok: false, reason: 'distro-unknown', line: text.unknown + ' ' + text.continue_hint };
  if (result.declined) {
    const refusal = { ko: '관리자 승인을 거절했습니다.', en: 'Administrator approval declined.' };
    return { ok: false, status: 'declined', reason: 'kit-failed:declined', line: `${refusal[limitedModeLocale(env.ELANOUS_LANG ?? env.LANG ?? Intl.DateTimeFormat().resolvedOptions().locale)]} ${text.retry}` };
  }
  if (result.restartPending) return { ok: true, status: 'pending', line: result.reopens && handover.appExe ? text.pending_reopen : text.pending, reopens: !!(result.reopens && handover.appExe) };
  const ok = result.ok && !!result.native === (mode === 'native');
  const reason = !result.ok ? `kit-failed:${stage}` : !ok ? 'native-mismatch' : undefined;
  const line = ok ? mode === 'native' ? text.native : text.wsl : text.retry;
  return backupPath ? { ok, reason, backupPath, line: line + '\n' + text.backup.replace('{path}', () => backupPath!) } : { ok, reason, line };
}
