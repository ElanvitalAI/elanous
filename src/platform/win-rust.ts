import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { loadShellProfilesPolicy } from './default-shell.js';
import { gte, valid } from 'semver';
import { redactSecretText } from '../debug/secret-redaction.js';
import { parse } from 'yaml';
import type { AdminRunner, OnboardingDeps, OnboardingToolRow } from '../cli/doctor-onboarding.js';
import { whereHits } from './win-where.js';
import { ensureWinUserPathDir, normalizeWinPathKey, type WinNodeInstallDeps } from './win-node-install.js';

type RustMessages = Record<'no_uac' | 'menu' | 'notice' | 'usage' | 'user_step' | 'admin_step' | 'verify_step' |
  'override' | 'file' | 'conflict' | 'restart' | 'host' | 'checksum' | 'arm' | 'missing' | 'installed' |
  'version' | 'cargo' | 'ok' | 'build' | 'unset' | 'switch_default' | 'minimum' |
  'linker_ok' | 'linker_needed' | 'need' | 'retry' | 'winget' | 'path' | 'restart_cargo' |
  'doctor_missing' | 'doctor_unknown' | 'doctor_other' | 'doctor_linker' | 'doctor_old' | 'doctor_cargo' | 'doctor_conflict' | 'doctor_gnu', string>;

export function rustPolicy(text?: string) {
  const ledger = () => readFileSync(join(import.meta.dir, '../../graphs/policies/dev-toolchains.yaml'), 'utf8');
  const supplied = text !== undefined;
  text ??= ledger();
  const rust = parse(text)?.dev_toolchains?.rust;
  if (rust?.channel !== 'stable' || rust.windows_target !== 'x86_64-pc-windows-msvc' || !valid(rust.min_version))
    throw new Error('Invalid dev_toolchains.rust');
  if (supplied) {
    const fallback = parse(ledger()).dev_toolchains.rust;
    rust.shell_order ??= fallback.shell_order;
    rust.stderr_tail_lines ??= fallback.stderr_tail_lines;
    const defaults = fallback.messages;
    for (const lang of ['ko', 'en']) Object.assign(defaults[lang], rust.messages?.[lang]);
    rust.messages = defaults;
  }
  const hint = (lang: 'ko' | 'en') => {
    const value = rust.default_hint?.[lang];
    return typeof value === 'string' && value.trim() ? value : rust.messages[lang].build;
  };
  rust.default_hint = { ko: hint('ko'), en: hint('en') };
  return rust as { shell_order: ('powershell' | 'pwsh')[]; install_timeout_ms: number; stderr_tail_lines: number; menu_command: string; messages: Record<'ko' | 'en', RustMessages>; channel: string; windows_target: string; min_version: string; replace_gnu_default?: boolean; default_hint: Record<'ko' | 'en', string> };
}

function locale(env: OnboardingDeps['env']) {
  return /^ko/i.test(env.LANG || Intl.DateTimeFormat().resolvedOptions().locale) ? 'ko' : 'en';
}

const userPath = "[Environment]::GetEnvironmentVariable('Path','User')";
const cargoBin = (env: OnboardingDeps['env'], home: string) => win32.join(env.CARGO_HOME || win32.join(env.USERPROFILE || home, '.cargo'), 'bin');

// The compiler and Windows SDK are recommended components of the workload.
export const buildTools = 'winget install Microsoft.VisualStudio.2022.BuildTools --override "--add Microsoft.VisualStudio.Workload.VCTools --passive --wait --includeRecommended" --accept-package-agreements --accept-source-agreements';

type UserStage = 'download' | 'sha256' | 'rustup-init' | 'toolchain' | 'path';
const mark = (id: UserStage) => `[Console]::Error.WriteLine(); [Console]::Error.WriteLine('ELN_RUST_STAGE=${id}')`;

function userFix(policy: ReturnType<typeof rustPolicy>, hasRustup: boolean, update: boolean, switchDefault: boolean, linker: boolean) {
  const { channel, windows_target: target } = policy;
  const native = "$ErrorActionPreference='Continue'";
  const restore = "$ErrorActionPreference='Stop'";
  const install = hasRustup
    ? `${mark('toolchain')}; ${native}; & $rustup toolchain install ${channel}-${target}; if ($LASTEXITCODE) { exit $LASTEXITCODE }; ${restore}`
    : [
      mark('download'),
      "$tmp=New-Item -ItemType Directory -Path (Join-Path $env:TEMP ([guid]::NewGuid()))",
      "try { $exe=Join-Path $tmp.FullName 'rustup-init.exe'",
      `Invoke-WebRequest -UseBasicParsing 'https://static.rust-lang.org/rustup/dist/${target}/rustup-init.exe' -OutFile $exe`,
      mark('sha256'),
      `$digest=Invoke-WebRequest -UseBasicParsing 'https://static.rust-lang.org/rustup/dist/${target}/rustup-init.exe.sha256'`,
      "$expected=([Text.Encoding]::ASCII.GetString($digest.RawContentStream.ToArray()).Trim() -split '\\s+')[0]",
      "$sha=[System.Security.Cryptography.SHA256]::Create()",
      "try { $stream=[IO.File]::OpenRead($exe)",
      "try { $actual=[BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-','') } finally { $stream.Dispose() }",
      "} finally { $sha.Dispose() }",
      "if ($actual -ine $expected) { [Console]::WriteLine('RUSTUP_SHA256_MISMATCH'); throw 'SHA256' }",
      mark('rustup-init'),
      ...(linker ? [] : ["$env:RUSTUP_INIT_SKIP_MSVC_CHECK='yes'"]),
      native,
      `& $exe -y --default-toolchain none --default-host ${target} --profile minimal --no-modify-path`,
      "if ($LASTEXITCODE) { exit $LASTEXITCODE }",
      mark('toolchain'),
      "$rustup=Join-Path $bin 'rustup.exe'",
      `& $rustup toolchain install ${channel}-${target} --profile minimal; if ($LASTEXITCODE) { exit $LASTEXITCODE }`,
      // Keep an existing default when reinstalling proxies into a new CARGO_HOME.
      `if (!(& $rustup default)) { & $rustup default ${channel}-${target}; if ($LASTEXITCODE) { exit $LASTEXITCODE } }`,
      `} finally { ${restore}; Remove-Item -LiteralPath $tmp.FullName -Recurse -Force }`,
    ].join('; ');
  const script = [
    "$ErrorActionPreference='Stop'",
    "trap { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }",
    "$homeDir=if ($env:CARGO_HOME) { $env:CARGO_HOME } else { Join-Path $env:USERPROFILE '.cargo' }",
    "$bin=Join-Path $homeDir 'bin'",
    ...((update || switchDefault) && hasRustup ? ["$rustup=Join-Path $bin 'rustup.exe'; if (!(Test-Path -LiteralPath $rustup)) { $rustup='rustup.exe' }"] : []),
    ...(update ? [install] : []),
    ...(switchDefault && !update ? [mark('toolchain')] : []),
    ...(switchDefault ? [native, `& $rustup default ${channel}-${target}; if ($LASTEXITCODE) { exit $LASTEXITCODE }`, restore] : []),
    // WIN-RUST-USER-PATH-EXPAND-SZ — the PATH stage itself runs in addWindowsRust through ensureWinUserPathDir
    // (raw REG_EXPAND_SZ round-trip · add only · WM_SETTINGCHANGE). This script never writes HKCU\Environment.
    mark('path'),
  ];
  return `powershell -NoProfile -NonInteractive -Command "${script.join('; ')}"`;
}

// rustup prints either an inline reason or a separate "active because" line.
function overrideSource(show: string) {
  const active = show.split(/^active toolchain[ \t]*\r?$/im)[1];
  const reason = active?.match(/^(?:active because:\s*|\S+ \()(.+?)\)?$/im)?.[1];
  if (!reason) return;
  const file = reason.match(/\brust-toolchain(?:\.toml)?\b/i)?.[0];
  if (file) return file;
  if (/^(?:directory override|overridden by (?!environment variable))/i.test(reason)) return 'directory';
}

const { profiles } = loadShellProfilesPolicy();

function rustShell(env: OnboardingDeps['env'], exists: OnboardingDeps['exists'], policy = rustPolicy()) {
  for (const kind of policy.shell_order) {
    if (kind !== 'powershell' && kind !== 'pwsh') continue;
    const profile = profiles[kind];
    for (const location of profile.locations ?? []) {
      const root = location.root && env[location.root];
      if (!root || !win32.isAbsolute(root)) continue;
      const exe = win32.join(root, location.path);
      if (exists(exe)) return exe;
    }
  }
  return profiles.pwsh.executable;
}

export function rustRow(deps: OnboardingDeps, policy = rustPolicy(), direct = false): OnboardingToolRow & { needsDefaultChoice?: boolean; restartRequired?: boolean; linkerReady?: boolean; cargoPath?: string; doctorIssue?: string } {
  const env = deps.env;
  const m = policy.messages[locale(env)];
  const base = { tool: 'rust', label: 'Rust', side: 'native' as const, installed: false, onPath: null, path: null, version: null, signedIn: null };
  if (/arm64/i.test(env.PROCESSOR_ARCHITEW6432 || env.PROCESSOR_ARCHITECTURE || ''))
    return { ...base, status: 'human', human: m.arm };
  function probe(cmd: string, ...args: string[]) {
    const res = deps.run(cmd, args);
    return res?.code === 0 ? res.stdout.trim() : '';
  }
  const bin = cargoBin(env, deps.home);
  const local = win32.join(bin, 'rustup.exe');
  const rustup = deps.exists(local) ? local : whereHits(probe('where', '$PATH:rustup.exe'), 'rustup.exe', env, deps.exists)[0];
  const target = `${policy.channel}-${policy.windows_target}`;
  const rustc = win32.join(bin, 'rustc.exe');
  const cargoExe = win32.join(bin, 'cargo.exe');
  const version = rustup && probe(rustup, 'run', target, 'rustc', '-V').match(/^rustc (\d+\.\d+\.\d+)\b/)?.[1];
  const cargo = !!version && deps.exists(cargoExe) && /^cargo \d/.test(probe(cargoExe, `+${target}`, '-V'));
  const compilerOk = !direct || !version || /^rustc \d+\.\d+\.\d+\b/.test(probe(rustc, '-V'));
  const ready = compilerOk && !!version && gte(version, policy.min_version) && cargo && deps.exists(rustc);
  const defaultToolchain = rustup && (ready || policy.replace_gnu_default === true) ? probe(rustup, 'default') : '';
  const switchDefault = policy.replace_gnu_default === true && /^\S+-windows-gnu(?:\s|$)/.test(defaultToolchain);
  // Present anywhere in the (expanded) user PATH counts — the repair only adds, it never reorders existing entries.
  const registered = ready && probe(rustShell(env, deps.exists, policy), '-NoProfile', '-Command',
    `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${userPath}`).split(';').some(entry => normalizeWinPathKey(entry) === normalizeWinPathKey(bin));
  const first = (name: string) => whereHits(probe('where.exe', name), name, env, deps.exists)[0] ?? '';
  const paths = [[first('cargo'), cargoExe], [first('rustc'), rustc]] as const;
  const conflict = paths.find(([actual, expected]) => actual && actual.toLowerCase() !== expected.toLowerCase());
  const onPath = !conflict && paths.every(([actual]) => !!actual);
  const hostOf = (...args: string[]) => probe(rustc, ...args, '-vV').match(/^host:\s*(\S+)/m)?.[1];
  const host = ready && (onPath || direct) ? hostOf() : undefined;
  // A preserved GNU (or project override) host needs the explicit MSVC selector.
  const selected = host && host !== policy.windows_target;
  const hostOk = host === policy.windows_target || (selected && hostOf(`+${target}`) === policy.windows_target);
  const vswhere = win32.join(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  const linker = !!probe(vswhere, '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath');
  const summary = [
    version ? m.version.replace('{channel}', policy.channel).replace('{version}', version) : m.missing,
    m.cargo.replace('{selector}', selected ? ` +${target}` : '').replace('{status}', cargo ? m.ok : m.need),
    linker ? m.linker_ok : m.linker_needed,
  ].join(' · ');
  const doctorIssue = version && !gte(version, policy.min_version) ? m.doctor_old.replace('{version}', version).replace('{minimum}', policy.min_version).replace('{target}', target)
    : version && !cargo ? m.doctor_cargo.replace('{target}', target)
    : conflict ? m.doctor_conflict.replace('{path}', conflict[0]).replace('{bin}', bin)
    : /^\S+-windows-gnu(?:\s|$)/.test(defaultToolchain) ? m.doctor_gnu.replace('{target}', target) : undefined;
  const row = { ...base, linkerReady: linker, installed: !!version, onPath, path: rustup || null, version: version || null, summary, ...(doctorIssue ? { doctorIssue } : {}) };
  if (conflict && registered) return { ...row, status: 'human', human: m.conflict.replace('{path}', conflict[0]) };
  if (!ready || !registered || switchDefault) return { ...row, status: 'fixable', fix: userFix(policy, !!rustup, !ready, switchDefault, linker),
    human: [conflict && m.conflict.replace('{path}', conflict[0]), switchDefault ? m.switch_default.replace('{target}', target)
      : ready ? m.path : m.minimum.replace('{channel}', policy.channel).replace('{version}', policy.min_version),
      m.retry].filter(Boolean).join(' · ') };
  if ((onPath || direct) && !hostOk) return { ...row, status: 'human', human: m.host };
  // A stale parent PATH must not defer the linker to a second UAC approval.
  if (!direct && !onPath && linker) return { ...row, status: 'human', human: m.restart };
  if (linker && selected) {
    const current = host.endsWith('-gnu') ? 'GNU' : host;
    const source = overrideSource(probe(rustup, 'show'));
    const hint = source
      ? [m.override, source === 'directory' ? m.unset : m.file.replace('{file}', source), m.build].join(' · ')
      : policy.default_hint[locale(env)];
    const human = hint.replace('{host}', current).replaceAll('{target}', target);
    return { ...row, status: 'human', needsDefaultChoice: true, human };
  }
  // WIN-RUST-PATH-REFRESH-NOTICE — the doctor's own PATH predates the install: say how to reach cargo right now.
  if (linker) return { ...row, status: 'ok', ...(direct && !onPath ? {
    human: m.restart_cargo.replace('{cargo}', /\s/.test(cargoExe) ? `& "${cargoExe}"` : cargoExe), restartRequired: true, cargoPath: cargoExe } : {}) };
  const winget = !!probe('where', 'winget');
  return { ...row, status: 'fixable', ...(winget ? { fix: buildTools, admin: true } : {}),
    human: [!direct && !onPath && m.restart, m.installed, !winget && m.winget, m.retry].filter(Boolean).join(' · ') };
}

/** Read-only optional doctor view of the same probe used by --add. It never exposes a repair line to --fix. */
export function windowsRustDoctorRow(deps: OnboardingDeps): OnboardingToolRow {
  const policy = rustPolicy();
  const m = policy.messages[locale(deps.env)];
  const observed: { cmd: string; args: string[]; result: ReturnType<OnboardingDeps['run']> }[] = [];
  const target = `${policy.channel}-${policy.windows_target}`;
  let inventory = null as ReturnType<OnboardingDeps['run']>;
  const row = rustRow({ ...deps, run(cmd, args, env) {
    if (args[0] === 'run' && args[1] === target) {
      inventory = deps.run(cmd, ['toolchain', 'list']);
      const names = inventory?.code === 0 ? inventory.stdout.split(/\r?\n/).map(s => s.trim().split(/\s/)[0]) : [];
      // Do not run a missing toolchain: rustup exits nonzero for that normal case.
      if (!inventory || inventory.code !== 0 || !names.includes(target)) {
        const result = { code: 0, stdout: '' };
        observed.push({ cmd, args, result });
        return result;
      }
    }
    const result = deps.run(cmd, args, env);
    observed.push({ cmd, args, result });
    return result;
  } }, policy);
  const { fix: _fix, admin: _admin, human: _human, doctorIssue, ...facts } = row;
  const optional = (summary: string): OnboardingToolRow => ({ ...facts, optional: true, tier: 'optional', status: 'info', summary });
  if (/arm64/i.test(deps.env.PROCESSOR_ARCHITEW6432 || deps.env.PROCESSOR_ARCHITECTURE || '')) return optional(m.doctor_unknown);
  const lookup = observed.find(x => x.cmd === 'where' && x.args[0] === '$PATH:rustup.exe');
  const rustcLookup = observed.find(x => x.cmd === 'where.exe' && x.args[0] === 'rustc');
  if (!row.path) {
    if ((!lookup?.result || lookup.result.code > 1) || (!rustcLookup?.result || rustcLookup.result.code > 1)) return optional(m.doctor_unknown);
    const other = rustcLookup.result.code === 0 ? rustcLookup.result.stdout.trim().split(/\r?\n/)[0] : '';
    if (!other) return optional(m.doctor_missing);
    const details = deps.run(other, ['-vV']);
    if (!details || details.code !== 0) return optional(m.doctor_unknown);
    const release = details.stdout.match(/^release:\s*(\S+)/m)?.[1];
    const host = details.stdout.match(/^host:\s*(\S+)/m)?.[1];
    if (!release || !host) return optional(m.doctor_unknown);
    return optional(m.doctor_other.replace('{toolchains}', `${release} ${host}`));
  }
  if (!row.version) {
    if (!inventory || inventory.code !== 0) return optional(m.doctor_unknown);
    const lines = inventory.stdout.trim().split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    if (lines.some(s => s.split(/\s/)[0] === target)) return optional(m.doctor_unknown);
    return optional(lines.length ? m.doctor_other.replace('{toolchains}', lines.join(', ')) : m.doctor_missing);
  }
  // A failed-to-start probe is not evidence of a broken installation.
  if (observed.some(x => (!x.result && !/vswhere\.exe$/i.test(x.cmd) && x.args[0] !== 'show') ||
    (x.args[0] === 'default' && x.result?.code !== 0))) return optional(m.doctor_unknown);
  if (doctorIssue) return optional(doctorIssue);
  const vs = observed.find(x => /vswhere\.exe$/i.test(x.cmd));
  if (!vs?.result || vs.result.code !== 0) {
    if (!vs || deps.exists(vs.cmd)) return optional(m.doctor_unknown);
    return optional(m.doctor_linker);
  }
  if (!vs.result.stdout.trim()) return optional(m.doctor_linker);
  return optional(m.version.replace('{channel}', policy.channel).replace('{version}', row.version));
}

export interface RustHost {
  probe: OnboardingDeps;
  run: (line: string) => { code: number; output: string; stderr?: string; spawnError?: { exe: string; code: string } };
  admin?: AdminRunner;
  /** HKCU\Environment Path door (default = ensureWinUserPathDir through probe.run). */
  userPath?: Pick<WinNodeInstallDeps, 'getUserPath' | 'setUserPath' | 'broadcastEnvChange' | 'run' | 'env'>;
}

// Keep stage boundaries separate from installer stdout, including long rustup logs.
type RustSpawn = (exe: string, args: string[], options: {
  encoding: 'utf8'; windowsHide: boolean; timeout: number; env: NodeJS.ProcessEnv;
}) => Pick<SpawnSyncReturns<string>, 'status' | 'stdout' | 'stderr' | 'error'>;

export function liveRustRunner(env: OnboardingDeps['env'], exists: OnboardingDeps['exists'] = existsSync,
  spawn: RustSpawn = spawnSync): RustHost['run'] {
  const policy = rustPolicy();
  const timeout = Math.max(1, policy.install_timeout_ms);
  return line => {
    const script = line.slice(line.indexOf('"') + 1, -1);
    const exe = rustShell(env, exists, policy);
    // Let Windows PowerShell rebuild its module paths instead of inheriting pwsh's search order.
    const childEnv = { ...env };
    for (const key of Object.keys(childEnv)) if (key.toLowerCase() === 'psmodulepath') delete childEnv[key];
    const r = spawn(exe, ['-NoProfile', '-NonInteractive', '-Command', script],
      { encoding: 'utf8', windowsHide: true, timeout, env: childEnv as NodeJS.ProcessEnv });
    const code = (r.error as NodeJS.ErrnoException | undefined)?.code;
    if (code && !r.stderr && !r.stdout && code !== 'ETIMEDOUT')
      return { code: 1, output: '', spawnError: { exe, code } };
    return { code: r.status ?? 1, output: r.stdout ?? '', stderr: [r.stderr, code].filter(Boolean).join('\n') };
  };
}

type Step = { id: UserStage | 'build-tools' | 'verify'; code: number; reason: string; stderr: string };

function safeTail(stderr = '') {
  return redactSecretText(stderr.trim().split(/[\r\n]+/).at(-1) ?? '')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/(?:[a-z]:[\\/]|[\\/]|https?:|bearer\s|authorization|password|secret|token|api[-_]?key|\S+=|gh[pousr]_|sk-).*$/i, '[redacted]')
    .replace(/[A-Za-z0-9_+-]{24,}/g, '[redacted]');
}

export function formatRustStep(step: Step) {
  return `id=${step.id} code=${step.code} reason=${step.reason} stderr=${step.stderr || '-'}`;
}

function userResults(res: ReturnType<RustHost['run']>, line: string, tailLines: number, probe: OnboardingDeps): Step[] {
  const parts = (res.stderr ?? '').split(/^ELN_RUST_STAGE=(download|sha256|rustup-init|toolchain|path)\r?$/m);
  const mismatch = /^RUSTUP_SHA256_MISMATCH\r?$/m.test(res.output);
  if (parts.length === 1) {
    const first = line.match(/ELN_RUST_STAGE=([a-z0-9-]+)/)?.[1] ?? 'path';
    // Older runners returned just the errno. Never pass arbitrary child stderr through as a path.
    const error = res.spawnError ?? (res.code && !res.output && res.stderr?.trim() === 'ENOENT'
      ? { exe: rustShell(probe.env, probe.exists), code: 'ENOENT' } : undefined);
    if (error) return [{ id: first as UserStage, code: res.code, reason: 'spawn_failed', stderr: `${error.exe} ${error.code}` }];
    parts.unshift('', mismatch ? 'sha256' : first);
  }
  const steps: Step[] = [];
  for (let i = 1; i < parts.length; i += 2) {
    const id = parts[i] as UserStage;
    const code = i + 2 >= parts.length ? res.code : 0;
    const stderr = code && id === 'rustup-init'
      ? parts[i + 1]!.trim().split(/[\r\n]+/).slice(-Math.max(1, Math.trunc(tailLines) || 1)).map(safeTail).join(' | ')
      : safeTail(parts[i + 1]);
    steps.push({ id, code, reason: !code ? 'ok' : mismatch ? 'checksum_mismatch' : `${id}_failed`, stderr });
  }
  return steps;
}

export function addWindowsRust({ probe, run, admin, userPath: pathDeps }: RustHost, progress: (line: string) => void, policy = rustPolicy()) {
  const m = policy.messages[locale(probe.env)];
  const steps: Step[] = [];
  const record = (step: Step) => {
    steps.push(step);
    progress(formatRustStep(step));
  };
  let row = rustRow(probe, policy);
  const user = row.status === 'fixable' && !!row.fix && !row.admin;
  if (row.fix) progress(m.notice);
  if (row.status === 'fixable' && !row.linkerReady) {
    const winget = probe.run('where', ['winget']);
    const available = winget?.code === 0 && !!winget.stdout.trim();
    progress(m.admin_step);
    const { SSH_CONNECTION, SSH_CLIENT, SSH_TTY, SESSIONNAME } = probe.env;
    const remote = SSH_CONNECTION || SSH_CLIENT || SSH_TTY || /^services$/i.test(SESSIONNAME ?? '');
    const desktop = !remote && available && admin && probe.run(rustShell(probe.env, probe.exists, policy), ['-NoProfile', '-NonInteractive', '-Command',
      '[Environment]::UserInteractive -and ([Diagnostics.Process]::GetCurrentProcess().SessionId -ne 0)'])?.stdout.trim() === 'True';
    const result = desktop && admin ? admin([buildTools]) : undefined;
    // Recheck VC.Tools before deciding whether rustup-init can use its MSVC check.
    if (result?.approved) row = rustRow(probe, policy);
    const code = result?.approved && row.linkerReady ? result.codes[0] ?? 1 : result?.codes[0] || 1;
    const reason = remote ? 'no_uac' : !available ? 'winget_missing' : !result ? 'no_uac' : !result.approved ? 'approval_failed' : code ? 'install_failed' : 'ok';
    record({ id: 'build-tools', code, reason, stderr: safeTail(result?.stderr) });
  }
  if (user && row.fix && !row.admin) {
    progress(m.user_step);
    const res = run(row.fix);
    const results = userResults(res, row.fix, policy.stderr_tail_lines, probe);
    const path = results.at(-1);
    if (path?.id === 'path' && !path.code) {
      const added = ensureWinUserPathDir(cargoBin(probe.env, probe.home),
        pathDeps ?? { run: (cmd, args, env) => probe.run(cmd, [...args], env), env: probe.env });
      if (!added.ok) Object.assign(path, { code: 1, reason: 'path_failed', stderr: safeTail(added.error) });
    }
    for (const step of results) record(step);
  }
  progress(m.verify_step);
  let failure: Step | undefined;
  row = rustRow({ ...probe, run(cmd, args) {
    const res = probe.run(cmd, args);
    // A miss from where.exe is expected until the parent shell refreshes PATH.
    if (res?.code && !/^where(?:\.exe)?$/i.test(cmd)) {
      const tool = win32.basename(cmd, '.exe').toLowerCase();
      failure ??= { id: 'verify', code: res.code, reason: `${tool}_failed`, stderr: safeTail(res.stderr) };
    }
    return res;
  } }, policy, true);
  const ready = row.status === 'ok';
  record(!ready && failure ? failure : { id: 'verify', code: ready ? 0 : 1, reason: row.status, stderr: '' });
  // A recoverable linker failure must not hide a failed user installation.
  const firstFailure = steps.find(s => s.code && s.id !== 'build-tools' && s.id !== 'verify') ?? steps.find(s => s.code);
  if (firstFailure?.reason === 'checksum_mismatch') row.human = [m.checksum, m.retry].join(' · ');
  if (firstFailure?.reason === 'no_uac') row.human = m.no_uac;
  return { ...row, steps, firstFailure };
}

export function rustUsage(env: OnboardingDeps['env']) {
  return rustPolicy().messages[locale(env)].usage;
}
