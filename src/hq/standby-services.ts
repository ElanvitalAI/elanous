/**
 * HQ-MOVE-SERVICES-ON-STANDBY (0.4.3 P0 · OP):
 * Standby HQ launchd service plists (installed inactive with `.elanous-hqstate` env),
 * promote preflight verification of standby service plists, and single-owner nexus port
 * arbitration so `promote` + `launchctl bootstrap com.elanous.nexus` incur zero port contention.
 */
import { launchdTimeoutArguments } from '../auth/launchd.js';
import type { SshRunner } from './lease.js';
import type { HqManagedServiceLabel, HqServiceController } from './transfer.js';
import { DEFAULT_NEXUS_HTTP_PORT } from '../nexus/default-port.js';
import { hostPath, hostPathAbsolute } from '../worker/host-layout.js';
import { loadNexusPortPolicy } from '../nexus/universe-ports.js';

export function hqNexusPort(policyPath?: string): number {
  return loadNexusPortPolicy(policyPath).production.nexus;
}

export const defaultHqNexusPort = hqNexusPort();

/** The production nexus port the standby nexus service binds — graphs/policies/nexus-ports.yaml production.nexus (31415 · 대표 12-11).
 *  DR-1213 live run: a Linux standby unit on 31416 left every client's 31415 door empty. */
function productionNexusPort(): number {
  try { return hqNexusPort(); } catch { return DEFAULT_NEXUS_HTTP_PORT; }
}

const standbyManagedServices: readonly HqManagedServiceLabel[] = [
  'com.elanous.postoffice',
  'com.elanous.nexus',
  'com.elanous.train-manager',
  'com.elanous.telegram',
];

const standbyPlistPathFor = (label: string): string => `$HOME/Library/LaunchAgents/${label}.plist`;

/** Service manager of the standby host: macOS launchd plist or Linux systemd --user unit. */
export type StandbyServicePlatform = 'darwin' | 'linux';

/** Same location `sshServiceController` (transfer.ts) starts and stops on Linux. */
const standbyServiceFilePath = (home: string, label: string, platform: StandbyServicePlatform): string =>
  platform === 'linux' ? `${home}/.config/systemd/user/${label}.service` : `${home}/Library/LaunchAgents/${label}.plist`;

export interface StandbyHqServiceSpec {
  readonly label: HqManagedServiceLabel;
  readonly plistPath: string;
  readonly stateDir: string;
  readonly programArguments: readonly string[];
  readonly environment: Readonly<Record<string, string>>;
  readonly runAtLoad: false;
  readonly keepAlive: true;
}

export interface StandbyPlistOptions {
  readonly home: string;
  readonly stateDir?: string;
  readonly cliPath?: string;
  readonly execPath?: string;
  readonly pathEnv?: string;
  readonly nexusPort?: number;
  readonly platform?: StandbyServicePlatform;
}

function xmlEscape(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function shellQuote(text: string): string {
  return `'${text.replaceAll("'", "'\\''")}'`;
}

/**
 * Build canonical inactive launchd service specifications for the 4 HQ services on a standby host.
 * Every service pins `ELANOUS_STATE_DIR` and `ELANOUS_CONFIG_DIR` to `~/.elanous-hqstate` and sets
 * `RunAtLoad = false` so the plist stays dormant on disk until HQ lease acquisition bootstraps it.
 */
export function standbyHqServiceSpecs(opts: StandbyPlistOptions): StandbyHqServiceSpec[] {
  const home = opts.home.replace(/\/+$/u, '');
  const stateDir = opts.stateDir ?? hostPathAbsolute(hostPath('hq', { id: 'state' }), home);
  const cliPath = opts.cliPath ?? `${home}/.local/share/elanous/current/node_modules/elanous/bin/elanous.mjs`;
  const execPath = opts.execPath ?? 'bun';
  const port = opts.nexusPort ?? productionNexusPort();
  const binDir = `${home}/.local/bin`;
  const pathEnv = opts.pathEnv ?? (opts.platform === 'linux'
    ? `${home}/.bun/bin:${binDir}:/usr/local/bin:/usr/bin:/bin`
    : `${binDir}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`);

  const baseEnv: Record<string, string> = {
    HOME: home,
    PATH: pathEnv,
    ELANOUS_STATE_DIR: stateDir,
    ELANOUS_STATE_DIR_SOURCE: 'explicit',
    ELANOUS_HQ_UNIVERSE: 'hqstate',
    ELANOUS_CONFIG_DIR: stateDir,
    // An isolated instance refuses to start without an explicit tool cwd (DR-1213 live run · G6: nexus crash-looped on the Linux standby).
    ELANOUS_TOOL_CWD: stateDir,
  };

  const argsFor = (label: HqManagedServiceLabel): string[] => {
    switch (label) {
      case 'com.elanous.postoffice':
        // The post office is `msg serve --sse` (the HQ launchd job runs it on 17890) — there is no `postoffice run` command (DR-1213).
        return [execPath, cliPath, '--config-dir', stateDir, 'msg', 'serve', '--sse', '--port', '17890'];
      case 'com.elanous.nexus':
        return [execPath, cliPath, '--config-dir', stateDir, 'nexus', 'run', '--port', String(port), '--http-host', '127.0.0.1', '--no-auto-build', '--no-auto-install'];
      case 'com.elanous.train-manager':
        return [execPath, cliPath, '--config-dir', stateDir, 'loop', 'run', 'train-manager'];
      case 'com.elanous.telegram':
        return [execPath, cliPath, '--config-dir', stateDir, 'telegram', 'run'];
    }
  };

  const platform = opts.platform ?? 'darwin';
  return standbyManagedServices.map(label => ({
    label,
    plistPath: standbyServiceFilePath(home, label, platform),
    stateDir,
    programArguments: argsFor(label),
    environment: baseEnv,
    runAtLoad: false as const,
    keepAlive: true as const,
  }));
}

/** Render a launchd XML plist for an inactive standby HQ service. */
export function renderStandbyServicePlist(spec: StandbyHqServiceSpec): string {
  const argsXml = launchdTimeoutArguments(spec.programArguments)
    .map(arg => `    <string>${xmlEscape(arg)}</string>`)
    .join('\n');
  const envXml = Object.entries(spec.environment)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `    <key>${xmlEscape(k)}</key>\n    <string>${xmlEscape(v)}</string>`)
    .join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    `  <key>Label</key>`,
    `  <string>${xmlEscape(spec.label)}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    argsXml,
    '  </array>',
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    envXml,
    '  </dict>',
    '  <key>RunAtLoad</key>',
    '  <false/>',
    '  <key>KeepAlive</key>',
    '  <true/>',
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

/**
 * TRAIN-HELPER-FROM-INSTALL: a service must run code from the installed package. `seat-state/` holds operational
 * state (queues, journals); a service that executes a script from there breaks when that folder lacks its helpers.
 */
export function standbyServiceCodeFromSeatState(spec: StandbyHqServiceSpec): string[] {
  return spec.programArguments.filter(arg => /(^|\/)seat-state\//u.test(arg));
}

function systemdQuote(arg: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/u.test(arg) ? arg : `"${arg.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

/**
 * Render a systemd --user unit for an inactive standby HQ service. No [Install] section: the unit is never enabled,
 * it starts only when the HQ lease drives `systemctl --user start` (transfer ⑧b) — the Linux twin of RunAtLoad=false.
 */
export function renderStandbyServiceSystemdUnit(spec: StandbyHqServiceSpec): string {
  const env = Object.entries(spec.environment)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `Environment=${systemdQuote(`${k}=${v}`)}`);
  return [
    '[Unit]',
    `Description=elanous HQ ${spec.label} (standby · lease-driven · installed package)`,
    'After=network-online.target',
    '',
    '[Service]',
    ...env,
    // systemd resolves a bare ExecStart name in its own fixed dirs, not Environment=PATH (bun lives in ~/.bun/bin).
    `ExecStart=${spec.programArguments[0]?.startsWith('/') ? '' : '/usr/bin/env '}${spec.programArguments.map(systemdQuote).join(' ')}`,
    'Restart=always',
    'RestartSec=5',
    '',
  ].join('\n');
}

export interface StandbyPlistCheckResult {
  readonly ok: boolean;
  readonly host: string;
  readonly present: readonly string[];
  readonly missing: readonly string[];
  readonly measurement: string;
}

/**
 * Verify that all 4 lease-driven HQ service plists exist on the target standby host (promote preflight check).
 */
export function checkStandbyServicePlists(input: {
  readonly host: string;
  readonly controller?: Pick<HqServiceController, 'plistExists'>;
  readonly run?: SshRunner;
  readonly services?: readonly string[];
}): StandbyPlistCheckResult {
  const services = input.services ?? standbyManagedServices;
  const present: string[] = [];
  const missing: string[] = [];

  for (const label of services) {
    let exists = false;
    if (input.controller?.plistExists) {
      exists = input.controller.plistExists(input.host, label);
    } else if (input.run) {
      if (!/^[A-Za-z0-9._-]+$/.test(label)) throw new Error(`invalid service label: ${label}`);
      const plist = standbyPlistPathFor(label);
      const unit = `$HOME/.config/systemd/user/${label}.service`;
      const r = input.run(input.host, `case "$(uname -s)" in Linux) file="${unit}" ;; Darwin) file="${plist}" ;; *) echo "unsupported service platform" >&2; exit 1 ;; esac; test -f "$file" && grep -q "ELANOUS_STATE_DIR" "$file"`);
      exists = r.status === 0;
    }
    if (exists) present.push(label);
    else missing.push(label);
  }

  const ok = missing.length === 0;
  const measurement = ok
    ? `host=${input.host} plists=${present.length}/${services.length} all present`
    : `host=${input.host} plists=${present.length}/${services.length} missing=${missing.join(',')}`;
  return { ok, host: input.host, present, missing, measurement };
}

export interface StandbyPlistInstallResult {
  readonly ok: boolean;
  readonly host: string;
  readonly installed: readonly string[];
  readonly alreadyPresent: readonly string[];
  readonly failed: readonly string[];
  readonly measurement: string;
}

/**
 * Install missing or outdated standby HQ service files (inactive: written to `~/Library/LaunchAgents` without
 * calling `launchctl bootstrap`) so lease transfer never encounters a missing plist.
 */
export function ensureStandbyServicePlists(input: {
  readonly host: string;
  readonly home: string;
  readonly run: SshRunner;
  readonly stateDir?: string;
  readonly cliPath?: string;
  readonly execPath?: string;
  readonly nexusPort?: number;
  readonly platform?: StandbyServicePlatform;
}): StandbyPlistInstallResult {
  const platform = input.platform ?? 'darwin';
  const specs = standbyHqServiceSpecs({
    home: input.home,
    platform,
    ...(input.stateDir ? { stateDir: input.stateDir } : {}),
    ...(input.cliPath ? { cliPath: input.cliPath } : {}),
    ...(input.execPath ? { execPath: input.execPath } : {}),
    ...(input.nexusPort ? { nexusPort: input.nexusPort } : {}),
  });
  const installed: string[] = [];
  const alreadyPresent: string[] = [];
  const failed: string[] = [];

  for (const spec of specs) {
    if (standbyServiceCodeFromSeatState(spec).length > 0) {
      failed.push(spec.label);
      continue;
    }
    // Regenerate pre-marker units, handwritten units that execute seat-state code, and nexus units missing the policy port.
    const portCheck = spec.label === 'com.elanous.nexus'
      ? ` && grep -Fq ${shellQuote(String(spec.programArguments[spec.programArguments.indexOf('--port') + 1] ?? ''))} ${shellQuote(spec.plistPath)}`
      : '';
    const existsRes = input.run(input.host, `test -f ${shellQuote(spec.plistPath)} && grep -q ${shellQuote(spec.stateDir)} ${shellQuote(spec.plistPath)} && grep -Fq ELANOUS_HQ_UNIVERSE ${shellQuote(spec.plistPath)}${portCheck} && ! grep -Eq '(^|[ /="])seat-state/[^ ]*\\.(py|sh|mjs|js|ts)' ${shellQuote(spec.plistPath)}`);
    if (existsRes.status === 0) {
      alreadyPresent.push(spec.label);
      continue;
    }
    const body = platform === 'linux' ? renderStandbyServiceSystemdUnit(spec) : renderStandbyServicePlist(spec);
    const b64 = Buffer.from(body, 'utf8').toString('base64');
    const dir = spec.plistPath.slice(0, spec.plistPath.lastIndexOf('/'));
    const reload = platform === 'linux' ? ' && { systemctl --user daemon-reload || true; }' : '';
    const writeRes = input.run(
      input.host,
      `mkdir -p ${shellQuote(dir)} && printf '%s' ${shellQuote(b64)} | base64 -d > ${shellQuote(spec.plistPath)} && chmod 644 ${shellQuote(spec.plistPath)}${reload}`,
    );
    if (writeRes.status === 0) installed.push(spec.label);
    else failed.push(spec.label);
  }

  const ok = failed.length === 0;
  const measurement = ok
    ? `host=${input.host} platform=${platform} installed=${installed.length} existing=${alreadyPresent.length} total=${specs.length} (inactive)`
    : `host=${input.host} failed=${failed.join(',')}`;
  return { ok, host: input.host, installed, alreadyPresent, failed, measurement };
}

export interface NexusPortOwnershipInput {
  readonly port: number;
  readonly listenerPid: number | null;
  readonly healthOk: boolean;
  readonly selfPid?: number;
}

export interface NexusPortOwnershipDecision {
  readonly action: 'bind' | 'exit-zero-already-held' | 'fail-foreign-occupant';
  readonly exitCode: 0 | 1;
  readonly portConflict: boolean;
  readonly detail: string;
}

/**
 * Single-owner nexus port arbitration:
 * - Free port (or already owned by self) -> bind normally.
 * - Occupied by another healthy nexus (`/v1/health` 200) -> exit 0 cleanly (no crashloop, no contention).
 * - Occupied by an unhealthy/foreign process -> fail closed (exit 1).
 */
export function resolveNexusPortOwnership(input: NexusPortOwnershipInput): NexusPortOwnershipDecision {
  if (input.listenerPid === null) {
    return { action: 'bind', exitCode: 0, portConflict: false, detail: `port=${input.port} free -> bind` };
  }
  if (input.selfPid !== undefined && input.listenerPid === input.selfPid) {
    return { action: 'bind', exitCode: 0, portConflict: false, detail: `port=${input.port} owned by self pid=${input.selfPid}` };
  }
  if (input.healthOk) {
    return {
      action: 'exit-zero-already-held',
      exitCode: 0,
      portConflict: false,
      detail: `port=${input.port} already held by healthy nexus pid=${input.listenerPid} -> exit 0`,
    };
  }
  return {
    action: 'fail-foreign-occupant',
    exitCode: 1,
    portConflict: true,
    detail: `port=${input.port} occupied by non-healthy listener pid=${input.listenerPid}`,
  };
}

/** Exact-PID stop script for the temporary nexus started by `promoteHq` before launchd takes over port 31416. */
export const stopPromoteNexusScript = `set -u
pidf="$HOME/.elanous-hqstate/nexus-promote.pid"
if [ ! -f "$pidf" ]; then echo "promote-nexus=absent"; exit 0; fi
pid=$(tr -cd '0-9' < "$pidf")
if [ -n "$pid" ] && ps -o command= -p "$pid" 2>/dev/null | grep -q 'nexus run'; then
  kill "$pid" 2>/dev/null || true
  n=0
  while ps -p "$pid" >/dev/null 2>&1 && [ "$n" -lt 20 ]; do n=$((n+1)); sleep 0.5; done
  if ps -p "$pid" >/dev/null 2>&1; then echo "promote-nexus=$pid still running" >&2; exit 1; fi
  rm -f "$pidf"
  echo "promote-nexus=stopped pid=$pid"
  exit 0
fi
rm -f "$pidf"
echo "promote-nexus=stale-pid-cleared"`;

/**
 * Hand off port 31416 from the temporary `promoteHq` nexus process (exact PID) before launchd bootstraps
 * `com.elanous.nexus`, guaranteeing zero port 31416 contention on standby promotion.
 */
export function handoffPromoteNexusToLaunchd(host: string, run: SshRunner): { ok: boolean; measurement: string } {
  const r = run(host, `bash -c ${shellQuote(stopPromoteNexusScript)}`);
  const detail = (r.status === 0 ? r.stdout : r.stderr || r.stdout).trim() || `exit=${r.status}`;
  return { ok: r.status === 0, measurement: detail };
}
