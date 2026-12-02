/**
 * CLOUD-VM-HAND-READY — Linux cloud VM remote hand readiness & Guardian sanitize kit.
 *
 * Resolves all 5 blockers for running remote hand tabs on Linux cloud VMs:
 *   1. OpenRouter static API key provisioned via encrypted cred-push bundle (never logged or printed).
 *   2. VM -> HQ passwordless SSH key so remote `.hq-bin/eln` wrappers reach HQ msg/work/release/checklist.
 *   3. Linux home paths (`/home/<user>/<hqDir>/{seats,work,tmp}`) — never macOS `/Users/...`.
 *   4. Native `node-pty` runtime verified / rebuilt with `build-essential` + `python3`.
 *   5. Persistent `els serve` under `systemd --user` (`elanous-els.service` + `loginctl enable-linger`)
 *      instead of ephemeral `nohup`, plus Tailscale online verification.
 *
 * Also renders the Linux golden-image bake script and policy loader for `graphs/policies/cloud-vm-hand-ready.yaml`.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { DEFAULT_SEAT_STATE_SEGMENTS } from '../resource-facts/defaults.js';
import { openRemoteHand, probeRemoteHostLayout, type RemoteHandDeps, type RemoteHandPlatform } from './index.js';

const HQ_DIR_NAME = DEFAULT_SEAT_STATE_SEGMENTS[0]!;
const HOST_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;

export type CloudVmCheckId =
  | 'tailscale_online'
  | 'openrouter_key'
  | 'hq_ssh_key'
  | 'linux_seat_paths'
  | 'node_pty_native'
  | 'els_systemd_user';

export interface CloudVmHandReadyPolicy {
  readonly version: number;
  readonly handsPerVm: number;
  readonly provider: string;
  readonly models: readonly string[];
  readonly shell: string;
  readonly systemdUnitName: string;
  readonly systemdRestart: string;
  readonly systemdRestartSec: number;
  readonly lingerRequired: boolean;
  readonly elsHttpPort: number;
  readonly requiredChecks: readonly CloudVmCheckId[];
  readonly goldenImagePackages: readonly string[];
}

export const CLOUD_VM_POLICY_PATH = resolve(import.meta.dir, '../../../graphs/policies/cloud-vm-hand-ready.yaml');

const DEFAULT_CLOUD_VM_POLICY: CloudVmHandReadyPolicy = {
  version: 1,
  handsPerVm: 2,
  provider: 'openrouter',
  models: ['openrouter:neon', 'openrouter:glm'],
  shell: '/bin/bash',
  systemdUnitName: 'elanous-els.service',
  systemdRestart: 'always',
  systemdRestartSec: 5,
  lingerRequired: true,
  elsHttpPort: 17891,
  requiredChecks: [
    'openrouter_key',
    'hq_ssh_key',
    'linux_seat_paths',
    'node_pty_native',
    'els_systemd_user',
    'tailscale_online',
  ],
  goldenImagePackages: ['build-essential', 'python3', 'git', 'curl', 'openssh-client'],
};

export function loadCloudVmHandReadyPolicy(policyPath = CLOUD_VM_POLICY_PATH): CloudVmHandReadyPolicy {
  if (!existsSync(policyPath)) return DEFAULT_CLOUD_VM_POLICY;
  try {
    const raw = parseYaml(readFileSync(policyPath, 'utf8')) as {
      version?: unknown;
      hand_defaults?: { hands_per_vm?: unknown; provider?: unknown; models?: unknown; shell?: unknown };
      systemd?: { unit_name?: unknown; restart?: unknown; restart_sec?: unknown; linger_required?: unknown; els_http_port?: unknown };
      checks?: { required?: unknown };
      golden_image?: { apt_packages?: unknown };
    } | null;
    if (!raw || typeof raw !== 'object') return DEFAULT_CLOUD_VM_POLICY;
    const strArr = (v: unknown, fb: readonly string[]): readonly string[] =>
      Array.isArray(v) && v.every(x => typeof x === 'string' && x.trim()) ? v.map(x => x.trim()) : fb;
    const posInt = (v: unknown, fb: number): number =>
      typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : fb;
    return {
      version: posInt(raw.version, DEFAULT_CLOUD_VM_POLICY.version),
      handsPerVm: posInt(raw.hand_defaults?.hands_per_vm, DEFAULT_CLOUD_VM_POLICY.handsPerVm),
      provider: typeof raw.hand_defaults?.provider === 'string' && raw.hand_defaults.provider.trim()
        ? raw.hand_defaults.provider.trim() : DEFAULT_CLOUD_VM_POLICY.provider,
      models: strArr(raw.hand_defaults?.models, DEFAULT_CLOUD_VM_POLICY.models),
      shell: typeof raw.hand_defaults?.shell === 'string' && raw.hand_defaults.shell.trim()
        ? raw.hand_defaults.shell.trim() : DEFAULT_CLOUD_VM_POLICY.shell,
      systemdUnitName: typeof raw.systemd?.unit_name === 'string' && raw.systemd.unit_name.trim()
        ? raw.systemd.unit_name.trim() : DEFAULT_CLOUD_VM_POLICY.systemdUnitName,
      systemdRestart: typeof raw.systemd?.restart === 'string' && raw.systemd.restart.trim()
        ? raw.systemd.restart.trim() : DEFAULT_CLOUD_VM_POLICY.systemdRestart,
      systemdRestartSec: posInt(raw.systemd?.restart_sec, DEFAULT_CLOUD_VM_POLICY.systemdRestartSec),
      lingerRequired: typeof raw.systemd?.linger_required === 'boolean'
        ? raw.systemd.linger_required : DEFAULT_CLOUD_VM_POLICY.lingerRequired,
      elsHttpPort: posInt(raw.systemd?.els_http_port, DEFAULT_CLOUD_VM_POLICY.elsHttpPort),
      requiredChecks: strArr(raw.checks?.required, DEFAULT_CLOUD_VM_POLICY.requiredChecks) as readonly CloudVmCheckId[],
      goldenImagePackages: strArr(raw.golden_image?.apt_packages, DEFAULT_CLOUD_VM_POLICY.goldenImagePackages),
    };
  } catch {
    return DEFAULT_CLOUD_VM_POLICY;
  }
}

/** Render the persistent `systemd --user` unit for `els serve` on Linux cloud VMs (replaces ephemeral `nohup`). */
export function renderElsSystemdUnit(opts: {
  readonly remoteHome: string;
  readonly elsBin?: string;
  readonly httpPort?: number;
  readonly restart?: string;
  readonly restartSec?: number;
}): string {
  const home = opts.remoteHome.replace(/\/+$/, '');
  if (!home.startsWith('/') || /[\s'"$`\\]/.test(home)) {
    throw new Error(`els systemd unit: unsafe remote home ${opts.remoteHome}`);
  }
  const policy = loadCloudVmHandReadyPolicy();
  const elsBin = opts.elsBin ?? `${home}/.local/share/elanous/bin/els`;
  const port = opts.httpPort ?? policy.elsHttpPort;
  const restart = opts.restart ?? policy.systemdRestart;
  const restartSec = opts.restartSec ?? policy.systemdRestartSec;
  const logDir = `${home}/${HQ_DIR_NAME}/logs`;
  return [
    '[Unit]',
    'Description=elanous ELS — persistent remote hand terminal server',
    'After=network-online.target default.target',
    '',
    '[Service]',
    'Type=simple',
    `WorkingDirectory=${home}/${HQ_DIR_NAME}`,
    `Environment="HOME=${home}"`,
    `Environment="PATH=${home}/.bun/bin:${home}/.local/bin:${home}/.local/share/elanous/bin:/usr/local/bin:/usr/bin:/bin"`,
    `ExecStart=${elsBin} serve --http --port ${port}`,
    `Restart=${restart}`,
    `RestartSec=${restartSec}`,
    `StandardOutput=append:${logDir}/els-serve.log`,
    `StandardError=append:${logDir}/els-serve.err.log`,
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
}

/** Render the Linux cloud golden-image bake script (packages + node-pty + directories + systemd user unit + linger). */
export function renderCloudVmGoldenImageScript(opts: {
  readonly remoteHome: string;
  readonly user: string;
  readonly policy?: CloudVmHandReadyPolicy;
}): string {
  const policy = opts.policy ?? loadCloudVmHandReadyPolicy();
  const home = opts.remoteHome.replace(/\/+$/, '');
  if (!home.startsWith('/') || home.startsWith('/Users/') || /[\s'"$`\\]/.test(home)) {
    throw new Error(`golden image: Linux home required, got ${opts.remoteHome}`);
  }
  if (!/^[a-z_][a-z0-9_-]{0,31}$/i.test(opts.user)) {
    throw new Error(`golden image: invalid linux user ${opts.user}`);
  }
  const unitBody = renderElsSystemdUnit({
    remoteHome: home,
    httpPort: policy.elsHttpPort,
    restart: policy.systemdRestart,
    restartSec: policy.systemdRestartSec,
  });
  return [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    '# CLOUD-VM-HAND-READY golden image bootstrap (Linux)',
    `sudo apt-get update -y && sudo apt-get install -y ${policy.goldenImagePackages.join(' ')}`,
    `mkdir -p "${home}/${HQ_DIR_NAME}/seats" "${home}/${HQ_DIR_NAME}/work" "${home}/${HQ_DIR_NAME}/tmp" "${home}/${HQ_DIR_NAME}/logs" "${home}/.config/systemd/user"`,
    'if [ -d "$HOME/.local/share/elanous/current" ]; then',
    '  (cd "$HOME/.local/share/elanous/current" && bun install --frozen-lockfile && bun -e "await import(\'node-pty\')")',
    'fi',
    `cat <<'UNIT' > "${home}/.config/systemd/user/${policy.systemdUnitName}"`,
    unitBody.trimEnd(),
    'UNIT',
    `sudo loginctl enable-linger "${opts.user}" || true`,
    'systemctl --user daemon-reload || true',
    `systemctl --user enable --now "${policy.systemdUnitName}" || true`,
    'tailscale status >/dev/null 2>&1 || echo "WARN: tailscale login required"',
    '',
  ].join('\n');
}

export interface CloudVmCheckResult {
  readonly id: CloudVmCheckId;
  readonly ok: boolean;
  readonly remediated: boolean;
  readonly detail: string;
}

export interface CloudVmReadinessReport {
  readonly host: string;
  readonly ready: boolean;
  readonly platform: RemoteHandPlatform | 'unknown';
  readonly remoteHome: string | null;
  readonly remoteSeatsRoot: string | null;
  readonly checks: readonly CloudVmCheckResult[];
  readonly remediated: readonly CloudVmCheckId[];
  readonly failures: readonly string[];
  readonly systemdActive: boolean;
  readonly rebootVerified: boolean;
  readonly goldenImageReady: boolean;
}

export interface CloudVmSanitizeDeps {
  readonly probeLayout: (host: string) => { readonly platform: RemoteHandPlatform; readonly home: string; readonly remoteSeatsRoot: string };
  readonly checkTailscale: (host: string) => { readonly ok: boolean; readonly detail: string };
  readonly checkOpenRouterKey: (host: string) => { readonly present: boolean };
  readonly pushOpenRouterKey: (host: string) => { readonly ok: boolean; readonly detail: string };
  readonly checkHqSsh: (host: string, hqSsh: string) => { readonly ok: boolean; readonly detail: string };
  readonly provisionHqSsh: (host: string, hqSsh: string) => { readonly ok: boolean; readonly detail: string };
  readonly ensureLinuxDirs: (host: string, remoteHome: string) => { readonly ok: boolean; readonly detail: string };
  readonly checkNodePty: (host: string) => { readonly ok: boolean; readonly detail: string };
  readonly repairNodePty: (host: string) => { readonly ok: boolean; readonly detail: string };
  readonly checkElsSystemd: (host: string, unitName: string) => { readonly active: boolean; readonly enabled: boolean; readonly linger: boolean; readonly detail: string };
  readonly installElsSystemd: (host: string, unitName: string, unitBody: string) => { readonly ok: boolean; readonly detail: string };
  readonly verifyRebootAutoStart?: (host: string, unitName: string) => { readonly ok: boolean; readonly detail: string };
}

/** Never leak raw secret strings into readiness reports or failure details. */
function redactSecrets(text: string): string {
  return text
    .replace(/sk-or-v1-[a-zA-Z0-9_-]+/g, '[REDACTED_OR_KEY]')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]')
    .replace(/(OPENROUTER_API_KEY|API_KEY|TOKEN|SECRET)=[^\s'"]+/gi, '$1=[REDACTED]');
}

/**
 * Guardian sanitize readiness step for a Linux cloud VM.
 * Verifies & remediates all 5 CLOUD-VM-HAND-READY blockers (fail-closed if any required check remains red).
 */
export function sanitizeCloudVmHost(
  host: string,
  opts: { readonly hqSsh: string; readonly policy?: CloudVmHandReadyPolicy },
  deps: CloudVmSanitizeDeps,
): CloudVmReadinessReport {
  if (!HOST_RE.test(host)) throw new Error(`cloud-vm sanitize: invalid host ${host}`);
  const policy = opts.policy ?? loadCloudVmHandReadyPolicy();
  const checks: CloudVmCheckResult[] = [];
  const remediated: CloudVmCheckId[] = [];
  const failures: string[] = [];

  // 1. Tailscale connectivity (fail-closed if logged out, e.g. logged-out cloud node)
  const ts = deps.checkTailscale(host);
  checks.push({ id: 'tailscale_online', ok: ts.ok, remediated: false, detail: redactSecrets(ts.detail) });
  if (!ts.ok) failures.push('tailscale-logged-out');

  // 2. Remote Linux layout & home path (refuse macOS /Users/... on Linux)
  let platform: RemoteHandPlatform | 'unknown' = 'unknown';
  let remoteHome: string | null = null;
  let remoteSeatsRoot: string | null = null;
  try {
    const layout = deps.probeLayout(host);
    platform = layout.platform;
    remoteHome = layout.home;
    remoteSeatsRoot = layout.remoteSeatsRoot;
    if (platform === 'linux' && remoteHome.startsWith('/Users/')) {
      checks.push({ id: 'linux_seat_paths', ok: false, remediated: false, detail: 'macos-home-on-linux' });
      failures.push('linux-seat-paths-invalid');
    } else {
      const dirRes = deps.ensureLinuxDirs(host, remoteHome);
      checks.push({ id: 'linux_seat_paths', ok: dirRes.ok, remediated: dirRes.ok, detail: redactSecrets(dirRes.detail) });
      if (dirRes.ok) remediated.push('linux_seat_paths');
      else failures.push('linux-seat-paths-failed');
    }
  } catch (error) {
    checks.push({ id: 'linux_seat_paths', ok: false, remediated: false, detail: redactSecrets(error instanceof Error ? error.message : String(error)) });
    failures.push('linux-layout-probe-failed');
  }

  // 3. OpenRouter static key via encrypted cred-push bundle
  const orCheck = deps.checkOpenRouterKey(host);
  if (orCheck.present) {
    checks.push({ id: 'openrouter_key', ok: true, remediated: false, detail: 'present' });
  } else {
    const pushed = deps.pushOpenRouterKey(host);
    const verified = pushed.ok && deps.checkOpenRouterKey(host).present;
    checks.push({ id: 'openrouter_key', ok: verified, remediated: verified, detail: redactSecrets(pushed.detail) });
    if (verified) remediated.push('openrouter_key');
    else failures.push('openrouter-key-missing');
  }

  // 4. VM -> HQ SSH key for `.hq-bin/eln` federation wrappers
  const sshCheck = deps.checkHqSsh(host, opts.hqSsh);
  if (sshCheck.ok) {
    checks.push({ id: 'hq_ssh_key', ok: true, remediated: false, detail: redactSecrets(sshCheck.detail) });
  } else {
    const prov = deps.provisionHqSsh(host, opts.hqSsh);
    const verified = prov.ok && deps.checkHqSsh(host, opts.hqSsh).ok;
    checks.push({ id: 'hq_ssh_key', ok: verified, remediated: verified, detail: redactSecrets(prov.detail) });
    if (verified) remediated.push('hq_ssh_key');
    else failures.push('hq-ssh-key-missing');
  }

  // 5. Native `node-pty` (install build-essential + rebuild if absent)
  const ptyCheck = deps.checkNodePty(host);
  if (ptyCheck.ok) {
    checks.push({ id: 'node_pty_native', ok: true, remediated: false, detail: redactSecrets(ptyCheck.detail) });
  } else {
    const repaired = deps.repairNodePty(host);
    const verified = repaired.ok && deps.checkNodePty(host).ok;
    checks.push({ id: 'node_pty_native', ok: verified, remediated: verified, detail: redactSecrets(repaired.detail) });
    if (verified) remediated.push('node_pty_native');
    else failures.push('node-pty-unavailable');
  }

  // 6. Persistent `els serve` under `systemd --user` + linger (replaces ephemeral nohup)
  let systemdActive = false;
  let rebootVerified = false;
  const sysCheck = deps.checkElsSystemd(host, policy.systemdUnitName);
  const sysAlreadyOk = sysCheck.active && sysCheck.enabled && (!policy.lingerRequired || sysCheck.linger);
  if (sysAlreadyOk) {
    systemdActive = true;
    checks.push({ id: 'els_systemd_user', ok: true, remediated: false, detail: redactSecrets(sysCheck.detail) });
  } else if (remoteHome && !remoteHome.startsWith('/Users/')) {
    const unitBody = renderElsSystemdUnit({
      remoteHome,
      httpPort: policy.elsHttpPort,
      restart: policy.systemdRestart,
      restartSec: policy.systemdRestartSec,
    });
    const installed = deps.installElsSystemd(host, policy.systemdUnitName, unitBody);
    const after = installed.ok ? deps.checkElsSystemd(host, policy.systemdUnitName) : sysCheck;
    const nowOk = installed.ok && after.active && after.enabled && (!policy.lingerRequired || after.linger);
    systemdActive = nowOk;
    checks.push({ id: 'els_systemd_user', ok: nowOk, remediated: nowOk, detail: redactSecrets(installed.detail) });
    if (nowOk) remediated.push('els_systemd_user');
    else failures.push('els-systemd-not-ready');
  } else {
    checks.push({ id: 'els_systemd_user', ok: false, remediated: false, detail: 'remote-home-unavailable' });
    failures.push('els-systemd-not-ready');
  }

  if (systemdActive && deps.verifyRebootAutoStart) {
    const rb = deps.verifyRebootAutoStart(host, policy.systemdUnitName);
    rebootVerified = rb.ok;
    if (!rb.ok) failures.push('els-reboot-autostart-failed');
  } else if (systemdActive) {
    rebootVerified = true;
  }

  const ready = failures.length === 0 && checks.every(c => c.ok);
  const goldenImageReady = ready && platform === 'linux' && systemdActive && rebootVerified;
  return {
    host,
    ready,
    platform,
    remoteHome,
    remoteSeatsRoot,
    checks,
    remediated,
    failures,
    systemdActive,
    rebootVerified,
    goldenImageReady,
  };
}

/** Open `handsPerVm` remote hand tabs on a verified Linux cloud VM with OpenRouter provider/model defaults. */
export function openCloudVmHands(
  input: {
    readonly host: string;
    readonly seats: readonly string[];
    readonly ws: string;
    readonly hqSeatsRoot: string;
    readonly hqSsh: string;
    readonly elsBin: string;
    readonly timeoutSec: number;
    readonly report: CloudVmReadinessReport;
    readonly policy?: CloudVmHandReadyPolicy;
  },
  deps?: RemoteHandDeps,
): Array<{ readonly seat: string; readonly address: string; readonly pane: string; readonly model: string }> {
  if (!input.report.ready || input.report.platform !== 'linux' || !input.report.remoteSeatsRoot) {
    throw new Error(`cloud-vm open hands refused on ${input.host}: not ready (${input.report.failures.join(', ') || 'unverified'})`);
  }
  const policy = input.policy ?? loadCloudVmHandReadyPolicy();
  const opened: Array<{ readonly seat: string; readonly address: string; readonly pane: string; readonly model: string }> = [];
  for (let i = 0; i < input.seats.length; i++) {
    const seat = input.seats[i]!;
    const model = policy.models[i % policy.models.length] ?? 'openrouter:neon';
    const res = openRemoteHand(
      {
        seat,
        host: input.host,
        ws: input.ws,
        seatsRoot: input.hqSeatsRoot,
        remoteSeatsRoot: input.report.remoteSeatsRoot,
        platform: 'linux',
        hqSsh: input.hqSsh,
        elsBin: input.elsBin,
        timeoutSec: input.timeoutSec,
        provider: policy.provider,
        model,
      },
      deps,
    );
    opened.push({ seat, address: res.address, pane: res.pane, model });
  }
  return opened;
}

export { probeRemoteHostLayout };
