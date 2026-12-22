// 관측 = 단계 JSON 줄, 가린 PNG와 녹화 프레임, timeline.json, 설치 판정(install{rc,dir,key,fresh,busy}).
// 판단 근거 = expect, 정책 skip 사유, 프로세스 시작 시각과 창 신선도, 기다린 설치 rc ⊕ 폴더 ⊕ Uninstall 키.
// 수복과 인계 = partial은 영수 없이, fail은 실패 행과 마지막 프레임으로 인계, 보안 데스크톱은 영수 없이 OP에게 인계.
import { ps51Argv } from '../kit/win-ps/ps51.js';
import Ajv from 'ajv';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { parse } from 'yaml';
import { resourceFacts, type HostFact } from '../kit/resource-facts/index.js';
import { SHA40 } from '../kit/smart-merge/delta.js';
import { leaseSshArgs } from '../kit/win-ps/lease-ssh.js';
import { winPolicy, type winStore } from './win-real-machine.js';
import { runnerPolicy } from './win-receipt-runner.js';
import { selfKillName } from '../kit/win-ps/installer-name.js';
import { configuredGuardianVision, draftVisionPlan, type GuardianVision, type VisionPlan, type VisionSnapshot } from './win-scenario-vision-plan.js';
export { selfKillName };

type Install = { args: string[]; dir: string; exe: string; uninstall_display_re: string };
export type WinArch = 'arm64' | 'x86_64';
type InstallLedger = { measured_sec: number; x86_64: number; arm64: number };
type Policy = { evidence_labels: string[]; installers: Record<string, string>; install: Record<string, Install>; skip_reasons: string[];
  capture: { fps: number; stop_timeout_sec: number; mask_name_re: string }; cli: string; python: string; poll_ms: number; hash_prefix: number; timeout_sec: Record<string, number>;
  timeout_by_arch: { install: InstallLedger } };
/** Ledger ceiling covers the measurement: strictly above the sample, at least 3/2 of it, never below the flat install budget. */
export function installLedgerCovers(flat: number, led: InstallLedger | undefined): boolean {
  if (!led || ![flat, led.measured_sec, led.x86_64, led.arm64].every(n => Number.isSafeInteger(n) && n > 0)) return false;
  const expected = Math.max(flat, Math.ceil(led.measured_sec * 3 / 2));
  return led.x86_64 === flat && led.arm64 === expected && led.arm64 > led.measured_sec;
}
function policy() {
  const { scenario: p } = winPolicy() as ReturnType<typeof winPolicy> & { scenario: Policy };
  const keys = Object.keys(p.installers ?? {});
  if (![p.capture.fps, p.capture.stop_timeout_sec, p.poll_ms, p.hash_prefix, ...Object.values(p.timeout_sec)].every(n => Number.isSafeInteger(n) && n > 0)
    || !installLedgerCovers(p.timeout_sec.install, p.timeout_by_arch?.install)
    || !/^[A-Za-z]:(?:\/[\w-]+)+\.exe$/.test(p.python) || !keys.length
    || keys.sort().join() !== Object.keys(p.install ?? {}).sort().join()
    || !keys.every(k => p.installers[k].includes('{head}') && validInstall(p.install[k]) && !selfKillName(p.installers[k], p.install[k].exe)))
    throw Error('scenario policy'); // kit/win-ps/installer-name (WIN-INSTALLER-NAME-SELF-KILL)
  return p;
}
/** One arch tag raises the install ceiling. Empty or both tags stay on the flat ledger (no silent raise). */
export function archFromTags(tags: readonly string[] | undefined): WinArch | undefined {
  const hits = (tags ?? []).filter(t => t === 'arch:arm64' || t === 'arch:x86_64');
  if (hits.length !== 1) return undefined;
  return hits[0] === 'arch:arm64' ? 'arm64' : 'x86_64';
}
export function installCeilingSec(arch: WinArch | undefined): number {
  const p = policy();
  return arch ? p.timeout_by_arch.install[arch] : p.timeout_sec.install;
}
function applyInstallCeiling(steps: Step[], arch: WinArch | undefined): Step[] {
  if (!arch) return steps;
  const ceiling = installCeilingSec(arch);
  return steps.map(s => s.timeout_key === 'install' ? { ...s, timeout_sec: ceiling } : s);
}
function scenarioArch(target: string | undefined, hosts: readonly Host[]): WinArch | undefined {
  if (!target) return undefined;
  if (target.startsWith('prl:')) {
    const prefix = runnerPolicy().prl.vm_tag + ':';
    const carriers = hosts.filter(h => h.tags?.some(t =>
      t.startsWith(prefix) && target === 'prl:' + t.slice(prefix.length) + '@' + h.host));
    if (carriers.length !== 1 || carriers[0].tags?.filter(t => t.startsWith(prefix)).length !== 1) return undefined;
    return archFromTags(carriers[0].tags);
  }
  return archFromTags(hosts.find(h => h.host === target)?.tags);
}

// WIN-INSTALL-PROBE-WAIT: the launch step is judged by the waited installer rc ⊕ install folder ⊕ Uninstall entry
// ⊕ fresh (this run wrote it, not an earlier install's trace) ⊕ no installer process left.
function validInstall(i: Install | undefined): boolean {
  if (!i || !Array.isArray(i.args) || !i.args.every(a => typeof a === 'string') || typeof i.dir !== 'string'
    || !i.dir.length || typeof i.exe !== 'string' || !/^[\w .-]+\.exe$/i.test(i.exe) || typeof i.uninstall_display_re !== 'string' || !i.uninstall_display_re.length) return false;
  new RegExp(i.uninstall_display_re);
  return true;
}

type Step = {
  id: string; action: 'launch' | 'wait_window' | 'click' | 'invoke' | 'type' | 'expect' | 'run_cli';
  timeout_sec: number; timeout_key?: string; target: string | { title_re: string; control_type?: string; auto_id?: string; name?: string };
  new_only?: boolean; skip?: string;
  window?: { title_re: string };
  expect?: { exists?: boolean; value?: string; absent_re?: string; rc?: number };
  irreversible: boolean; approved?: boolean; needs_human?: 'uac'; text?: string;
};
const str = { type: 'string', minLength: 1 };
const valid = new Ajv().compile<Omit<Step, 'timeout_sec'> & { timeout_sec: string }>({
  type: 'object', additionalProperties: false, required: ['id','action','target','timeout_sec','irreversible'],
  properties: {
    id: { ...str, pattern: '^[a-z][a-z0-9-]*$' },
    action: { enum: ['launch','wait_window','click','invoke','type','expect','run_cli'] },
    irreversible: { type: 'boolean' }, approved: { const: true }, needs_human: { const: 'uac' },
    new_only: { type: 'boolean' },
    timeout_sec: str, text: str,
    window: { type: 'object', required: ['title_re'], additionalProperties: false, properties: { title_re: str } },
    target: { oneOf: [str, { type: 'object', required: ['title_re'], additionalProperties: false,
      properties: { title_re: str, control_type: str, auto_id: str, name: str } }] },
    expect: { type: 'object', minProperties: 1, additionalProperties: false,
      properties: { exists: { const: true }, value: str, absent_re: str, rc: { const: 0 } } },
  },
});

export function validateScenario(doc: unknown): Step[] {
  const p = policy();
  if (!doc || typeof doc !== 'object' || !('steps' in doc) || !Array.isArray(doc.steps) || !doc.steps.length)
    throw Error('scenario steps');
  const ids = new Set<string>();
  return doc.steps.map((s: unknown) => {
    if (!valid(s) || ids.has(s.id) || !Object.hasOwn(p.timeout_sec, s.timeout_sec)) throw Error('scenario step');
    ids.add(s.id);
    if (s.irreversible && !s.approved) throw Error('approval required');
    const cli = s.action === 'run_cli';
    const launch = s.action === 'launch';
    if ((launch || cli) !== !!s.window || (launch || cli) && (!s.irreversible || s.target !== (launch ? 'signed_installer' : 'elanous doctor --fix')) ||
        (!launch && !cli && typeof s.target === 'string') || (s.action === 'type') !== !!s.text ||
        (s.action === 'expect' || cli) !== !!s.expect || cli !== (s.expect?.rc !== undefined) ||
        (cli && Object.keys(s.expect!).length !== 1)) throw Error('scenario target/expect');
    if (s.window) new RegExp(s.window.title_re);
    if (typeof s.target !== 'string') new RegExp(s.target.title_re);
    if (s.expect?.absent_re) new RegExp(s.expect.absent_re);
    const check = s.action === 'wait_window' || s.action === 'expect';
    if (!check && s.new_only !== undefined) throw Error('scenario new_only');
    return { ...s, ...(check ? { new_only: s.new_only ?? true } : {}), timeout_key: s.timeout_sec, timeout_sec: p.timeout_sec[s.timeout_sec] };
  });
}

export interface ScenarioTransport {
  /** Read-only preflight. A failure may select another host before any deployment. */
  probe?(): Promise<void>;
  deploy(steps: Step[], settings: DeploySettings): Promise<void>;
  run(): AsyncIterable<string>;
  fetch(artifacts: string[]): Promise<void>;
}

type Host = Pick<HostFact, 'host' | 'health' | 'tags' | 'roles' | 'hq' | 'paid' | 'paidApproved' | 'registryHealth'>;
type Input = {
  root: string; store: ReturnType<typeof winStore>; pr: number; head: string; scenario: string; dryRun?: boolean;
  guardianVision?: GuardianVision;
  installer?: string; skip?: string[]; capture?: boolean;
  hosts?: readonly Host[]; transport?: (host: string, dir: string) => ScenarioTransport;
  /** Explicit target outside the world ledger (Parallels VM). Needs `transport`; skips ledger host choice. */
  target?: string;
};
const INSTALL_REASONS = ['install-rc', 'install-dir', 'install-key', 'install-stale', 'install-busy'] as const;
type InstallReason = typeof INSTALL_REASONS[number];
/** Installer probe of a launch step: rc = the waited process exit code (null = killed at the step deadline). */
type InstallProbe = { rc: number | null; dir: boolean; key: boolean; fresh: boolean; busy: boolean; ms: number };
type Evidence = { reason?: string; new_only?: false; id: string; result: 'skip' | 'pass' | 'fail' | 'timeout' | 'needs-human'; ms: number; sha256?: string; rc?: number; install?: InstallProbe };

type Capture = Policy['capture'] & { vision?: 'uia-v1' };
/** What a transport deploys besides the steps: the chosen installer's staged path ⊕ its install probe ⊕ optional capture. */
export type DeploySettings = { installer: string; install: Install; capture?: Capture };
/** The deploy settings of one installer key (policy `installers` ⊕ `install` share their keys). */
export function deploySettings(head: string, key = 'atelier', capture?: Capture): DeploySettings {
  const cfg = policy();
  if (!Object.hasOwn(cfg.installers, key)) throw Error('unknown installer');
  return { installer: cfg.installers[key].replace('{head}', head), install: cfg.install[key], ...(capture ? { capture } : {}) };
}
/** Same config the ssh transport deploys, for other transports. */
export function scenarioConfig(steps: unknown[], head: string, settings: DeploySettings = deploySettings(head)) {
  const cfg = policy();
  return { steps, evidence_labels: cfg.evidence_labels, cli: cfg.cli, ...settings, poll_ms: cfg.poll_ms };
}

function parseInstall(raw: unknown): InstallProbe | undefined {
  if (raw === undefined) return undefined;
  const r = raw as Partial<InstallProbe> | null;
  if (!r || typeof r !== 'object' || !(r.rc === null || Number.isSafeInteger(r.rc)) || typeof r.dir !== 'boolean'
    || typeof r.key !== 'boolean' || typeof r.fresh !== 'boolean' || typeof r.busy !== 'boolean'
    || !Number.isSafeInteger(r.ms) || r.ms! < 0) throw Error('invalid evidence');
  return { rc: r.rc!, dir: r.dir, key: r.key, fresh: r.fresh, busy: r.busy, ms: r.ms! };
}
export const scenarioPython = () => policy().python;

export function parseStep(line: string, step: Step): Evidence {
  const { id, result, ms, sha256, rc, reason, uia, last_line, new_only, install: rawInstall } = JSON.parse(line);
  const optedOut = step.new_only === false || new_only === false;
  const flag = optedOut ? { new_only: false as const } : {};
  if (step.skip) {
    if (id !== step.id || result !== 'skip' || reason !== step.skip || ms !== 0 || sha256 !== undefined || rawInstall !== undefined)
      throw Error('invalid skip');
    return { id, result, ms, reason, ...flag };
  }
  const launch = step.action === 'launch';
  const install = launch ? parseInstall(rawInstall) : undefined;
  if (!launch && rawInstall !== undefined) throw Error('invalid evidence');
  // A launch passes only with every probe: waited rc 0 ⊕ folder ⊕ Uninstall entry ⊕ fresh ⊕ no installer left.
  if (launch && result === 'pass' && !(install && install.rc === 0 && install.dir && install.key && install.fresh && !install.busy))
    throw Error('invalid evidence');
  if (id !== step.id || !['pass','fail','timeout','needs-human'].includes(result) ||
      !Number.isSafeInteger(ms) || ms < 0 || (result === 'needs-human' && reason !== 'uac') ||
      (sha256 !== undefined && (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256))) ||
      (result === 'pass' && (!sha256 || (step.action === 'run_cli' && rc !== step.expect?.rc))))
    throw Error('invalid evidence');
  const label = (value: unknown) => typeof value === 'string' && policy().evidence_labels.includes(value) ? value : '<user>';
  const control = uia && ['Window', 'Button', 'Edit', 'Text', 'Pane', 'Document', 'CheckBox'].includes(uia.type)
    ? { name: label(uia.name), type: uia.type } : undefined;
  if (optedOut && step.expect?.exists && (result === 'pass' || reason === 'opt-out-window'))
    return { id, result: 'fail', reason: 'opt-out-window', ms, sha256, ...flag };
  return { id, ...flag, result: result === 'pass' && ms >= step.timeout_sec * 1000 ? 'timeout' : result, ms, sha256,
    ...(result === 'fail' && (reason === 'stale-window' || launch && INSTALL_REASONS.includes(reason)) ? { reason } : {}),
    ...(install ? { install } : {}),
    ...(control ? { uia: control } : {}), ...(Number.isSafeInteger(rc) ? { rc, last_line: label(last_line) } : {}) };
}

/** Every ledger host the scenario runner accepts (tag ⊕ role ⊕ health ⊕ registry ready · never HQ · paid only approved) — the one
 *  selection rule, shared by the single run and the fan-out (RTCU-FANOUT-ONE-SENTENCE). */
export function eligibleWinHosts(hosts: readonly Host[]): string[] {
  const p = runnerPolicy();
  return hosts.filter(h => !h.hq && (!h.paid || h.paidApproved)
    && h.health === 'healthy' && (!h.registryHealth || h.registryHealth === 'ready') && h.tags?.includes(p.host_tag)
    && (h.tags.includes('role:' + p.host_role) || h.roles.some(r => r === p.host_role))
    && /^[a-zA-Z0-9][\w.-]*$/.test(h.host)).map(h => h.host);
}

const SNAPSHOT_REASONS = new Set(['uia-frozen', 'dpi-unavailable', 'scale-mismatch', 'save-failed', 'save-timeout', 'capture-failed', 'capture-timeout']);

type Clip = {
  id: string; caption: string; start_ms: number; end_ms: number; result: string; reason?: string;
  /** 'none' = masked final frame could not be captured — no image is stored, only the reason and the moment */
  snapshot_source?: 'window' | 'foreground' | 'screen' | 'none';
  snapshot_reason?: 'uia-frozen' | 'dpi-unavailable' | 'scale-mismatch' | 'save-failed' | 'save-timeout' | 'capture-failed' | 'capture-timeout'; snapshot_ms?: number;
  frames: [number, number] | null; masks: { kind: string; rect: number[] }[];
};

async function collectTimeline(dir: string, transport: ScenarioTransport, rows: Evidence[], complete: boolean, onSnapshot: (s: VisionSnapshot) => void) {
  const path = join(dir, 'timeline.json');
  const timeline: { complete: boolean; steps: Clip[]; reason?: string } = { complete: false, steps: [] };
  try {
    await transport.fetch(['timeline.json']);
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    if (!Array.isArray(raw.steps) || raw.steps.length !== rows.length) throw Error('timeline');
    if (raw.reason === 'recording-unavailable' || raw.reason === 'recording-truncated')
      timeline.reason = raw.reason;
    let count = 0;
    const limit = runnerPolicy().timeout_sec * policy().capture.fps + rows.length;
    for (const [i, row] of rows.entries()) {
      const clip: Clip = raw.steps[i];
      const { start_ms, end_ms, frames, masks, snapshot_source, snapshot_reason, snapshot_ms } = clip;
      const frozen = snapshot_source === 'none';
      if (snapshot_source !== undefined && (!['fail', 'timeout'].includes(row.result) || (frozen ? !!row.sha256 : !row.sha256) ||
          !['window', 'foreground', 'screen', 'none'].includes(snapshot_source))) throw Error('timeline snapshot');
      if (frozen ? !snapshot_reason || !SNAPSHOT_REASONS.has(snapshot_reason) || !Number.isSafeInteger(snapshot_ms) || snapshot_ms! < start_ms
          : snapshot_reason !== undefined || snapshot_ms !== undefined) throw Error('timeline snapshot');
      if (clip.id !== row.id || (row.result === 'skip' && masks?.length) ||
          !Number.isSafeInteger(start_ms) || start_ms < 0 ||
          end_ms !== start_ms + row.ms || !Array.isArray(masks)) throw Error('timeline');
      // A step between ticks owns no frame. Nonempty inclusive ranges
      // partition the recording without repeating a boundary frame.
      if (frames !== null) {
        if (timeline.reason === 'recording-unavailable' || row.result === 'skip' || !Array.isArray(frames) || frames.length !== 2 ||
            frames[0] !== count + 1 || !Number.isSafeInteger(frames[1]) || frames[1] < frames[0] || frames[1] > limit)
          throw Error('timeline frames');
        count = frames[1];
      }
      timeline.steps.push({ id: row.id, caption: 'win_scenario.caption.' + row.id, start_ms, end_ms,
        result: row.result, ...(row.reason ? { reason: row.reason } : {}), frames,
        ...(snapshot_source ? { snapshot_source } : {}), ...(frozen ? { snapshot_reason, snapshot_ms } : {}),
        masks: masks.map(({ kind, rect }) => {
          if (!['policy','password'].includes(kind) || !Array.isArray(rect) || rect.length !== 4 ||
              !rect.every(Number.isSafeInteger)) throw Error('timeline mask');
          return { kind, rect };
        }) });
    }
    if (!count && !timeline.reason && rows.some(row => row.result === 'pass')) throw Error('empty recording');
    if (count) {
      mkdirSync(join(dir, 'frames'), { mode: 0o700 });
      const names = Array.from({ length: count }, (_, i) => 'frames/' + String(i + 1).padStart(5, '0') + '.png');
      await transport.fetch(names);
      for (const name of names) if (!statSync(join(dir, name)).size) throw Error('missing frame');
    }
    const lastReason = timeline.steps.at(-1)?.snapshot_reason;
    if (lastReason) return lastReason;
    if (complete && timeline.reason === 'recording-truncated') return timeline.reason;
    if (complete && raw.complete !== true) throw Error('incomplete timeline');
    timeline.complete = complete;
    if (complete && !timeline.reason) {
      const skipped = rows.some(row => row.result === 'skip');
      const lines = ['# Windows capture', '',
        'Status: ' + (skipped ? 'Partial (skipped steps).' : 'Complete.'), '',
        'Source: [validated timeline](timeline.json) · [step evidence](steps.json).', '',
        'Recording: masked PNG sequence in `frames/`; this is not an encoded video.',
        'Review the images before sharing. Mask metadata does not certify that every secret was detected.', '',
        '| Step | Result | Start (ms) | End (ms) | Frames |',
        '| --- | --- | --- | --- | --- |'];
      for (const clip of timeline.steps) {
        const frameLink = (n: number) => {
          const name = String(n).padStart(5, '0') + '.png';
          return '[' + name + '](frames/' + name + ')';
        };
        lines.push('| ' + [clip.id, clip.result, clip.start_ms, clip.end_ms,
          clip.frames ? clip.frames.map(frameLink).join(' – ') : 'None'].join(' | ') + ' |');
      }
      writeFileSync(join(dir, 'capture.md'), lines.join('\n') + '\n', { mode: 0o600 });
    }
    const last = timeline.steps.at(-1);
    const vision = raw.steps.at(-1)?.vision;
    if (last?.snapshot_source === 'window' && vision)
      onSnapshot({ origin: vision.origin, tree: vision.tree, masks: last.masks });
    return timeline.reason;
  } finally {
    writeFileSync(path, JSON.stringify(timeline), { mode: 0o600 });
  }
}

type ScenarioResult = {
  result: 'pass' | 'fail' | 'partial' | 'needs-human' | 'dry-run';
  reason?: string; summary?: string[]; log?: string; lastFrame?: string; recording?: string;
  steps?: Step[]; installer?: string; capture?: Policy['capture'];
  skipped?: { id: string; reason: string }[];
  plan?: VisionPlan;
  planLog?: string;
  receipt?: ReturnType<Input['store']['write']>;
};

export async function runScenario(o: Input): Promise<ScenarioResult> {
  if (!SHA40.test(o.head) || !Number.isSafeInteger(o.pr) || o.pr <= 0 || !/^[a-z][a-z0-9-]*$/.test(o.scenario))
    throw Error('scenario arguments');
  const cfg = policy();
  const loaded = validateScenario(parse(readFileSync(resolve(import.meta.dir, '../../graphs/policies/win-scenarios',
    o.scenario + '.yaml'), 'utf8')));
  const hosts = o.hosts ?? (o.dryRun ? [] : resourceFacts({ fresh: true }).hosts);
  const candidates = o.target ? [o.target] : eligibleWinHosts(hosts);
  let host = candidates[0];
  let steps = applyInstallCeiling(loaded, scenarioArch(host, hosts));
  const key = o.installer ?? 'atelier';
  const capture: Capture | undefined = o.guardianVision || o.capture ? { ...cfg.capture, vision: 'uia-v1' } : undefined;
  const settings = deploySettings(o.head, key, capture);
  const installer = settings.installer;
  const skipped = (o.skip ?? []).map(value => {
    const [id, reason, ...extra] = value.split('=');
    const step = steps.find(s => s.id === id);
    if (!step || step.skip || extra.length || !cfg.skip_reasons.includes(reason)) throw Error('invalid skip');
    step.skip = reason;
    return { id, reason };
  });
  if (o.dryRun) return { result: 'dry-run', steps, installer, capture, skipped };
  if (o.target !== undefined && (!o.transport || !/^prl:[\w.@ {}-]+$/.test(o.target))) throw Error('scenario target');
  if (!host) throw Error('no eligible Windows test host');
  const relative = join(String(o.pr), o.head, randomUUID());
  const dir = join(o.root, winPolicy().receipt_dir, relative);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  let transport: ScenarioTransport | undefined;
  const attempts: { host: string; status: 'ready' | 'unavailable'; reason?: 'unreachable' }[] = [];
  // Reachability receipt of the one failover loop below (slot order = candidate order).
  const preflight: Array<{ slot: number; reachable: boolean }> = [];
  const rows: Evidence[] = [];
  let reason = 'deploy';
  let lastFrame: string | undefined;
  let verified: Buffer | undefined;
  let snapshot: VisionSnapshot | undefined;
  let complete = false;
  try {
    // Preparation only: deployment stages files, while run() starts device input.
    // Never fail over after run() begins, even if it produced no evidence yet.
    for (const [slot, candidate] of candidates.entries()) {
      host = candidate;
      steps = applyInstallCeiling(loaded, scenarioArch(host, hosts));
      for (const skip of skipped) steps.find(step => step.id === skip.id)!.skip = skip.reason;
      let reachable = false;
      try {
        transport = o.transport?.(host, dir) ?? sshTransport(host, dir);
        // Reachability check inside the single failover loop, before any deployment side effect.
        await transport.probe?.();
        reachable = true;
        await transport.deploy(steps, settings);
        attempts.push({ host, status: 'ready' });
        break;
      } catch (error) {
        // An unreachable probe is recorded as the existing failover reason for this candidate.
        attempts.push({ host, status: 'unavailable', ...(reachable ? {} : { reason: 'unreachable' as const }) });
        transport = undefined;
        if (candidate === candidates.at(-1)) {
          preflight.push({ slot, reachable });
          writeFileSync(join(dir, 'preflight.json'), JSON.stringify(preflight), { mode: 0o600 });
          if (preflight.every(p => !p.reachable)) return { result: 'needs-human', reason: 'no reachable Windows test host' };
          throw error;
        }
      } finally {
        if (preflight.length === slot) preflight.push({ slot, reachable });
      }
    }
    writeFileSync(join(dir, 'preflight.json'), JSON.stringify(preflight), { mode: 0o600 });
    if (!transport) throw Error('no prepared Windows test host');
    reason = 'invalid-evidence';
    for await (const line of transport.run()) {
      const row = parseStep(line, steps[rows.length]);
      if (row.result === 'needs-human') {
        rows.push(row);
        reason = 'uac';
        break;
      }
      rows.push(row);
      if (row.result !== 'pass' && row.result !== 'skip') { reason = row.reason ?? row.result; break; }
    }
    complete = rows.length === steps.length && rows.every(r => r.result === 'pass' || r.result === 'skip');
    if (complete) reason = 'pass';
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ETIMEDOUT') reason = 'timeout';
  }
  try {
    const frames = rows.filter(r => r.sha256);
    const files = frames.map(r => r.id + '.png');
    if (files.length) {
      const original = reason;
      reason = 'frame';
      await transport!.fetch(files);
      for (const [i, file] of files.entries()) {
        const path = join(dir, file);
        const bytes = readFileSync(path);
        if (createHash('sha256').update(bytes).digest('hex') !== frames[i].sha256) throw Error(reason);
        lastFrame = file;
        if (capture && file === rows.at(-1)?.id + '.png') verified = bytes;
      }
      reason = complete ? 'pass' : original;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ETIMEDOUT') reason = 'timeout';
  }
  let recording: string | undefined;
  if (capture && transport) {
    let timelineFailed = false;
    try { recording = await collectTimeline(dir, transport, rows, reason === 'pass', value => { snapshot = value; }); }
    catch { timelineFailed = true; if (reason === 'pass') reason = 'timeline'; }
    // Never present an earlier successful step as the final snapshot when
    // the final step has no verified snapshot or the timeline could not be checked.
    if ((recording && SNAPSHOT_REASONS.has(recording)) || (timelineFailed && !rows.at(-1)?.sha256)) {
      lastFrame = undefined;
    }
  }
  if (rows.at(-1)?.result === 'needs-human') return { result: 'needs-human', reason: 'uac' };
  if (skipped.length && reason === 'pass') reason = 'skip';
  const result = reason === 'pass' ? 'pass' : 'fail';
  const summary = rows.map(r => [r.id, r.result, r.sha256?.slice(0, cfg.hash_prefix) ?? '-', r.ms + 'ms',
    ...(r.new_only === false ? ['new_only=false'] : []), ...(r.result === 'skip' ? [r.reason] : [])].join(' '));
  const log = join(dir, 'steps.json');
  writeFileSync(log, JSON.stringify({ rows, summary, reason, lastFrame, recording, attempts }), { mode: 0o600 });
  const details = { reason, summary, recording, log: join(relative, 'steps.json'),
    lastFrame: lastFrame && join(relative, lastFrame) };
  if (skipped.length) return { result: 'partial', skipped, ...details };
  const passed = rows.filter(r => r.result === 'pass').length;
  // winStore accepts counts only. Its logSha256 binds the full step summary to this receipt.
  const receipt = o.store.write({ pr: o.pr, head: o.head, host, result, log,
    summary: passed + ' pass · ' + (result === 'pass' ? 0 : 1) + ' fail' });
  const failed = rows.at(-1);
  if (failed && steps[rows.length - 1]?.action === 'expect' && (failed.result === 'fail' || failed.result === 'timeout')) {
    const brain = o.guardianVision ?? (snapshot && await configuredGuardianVision());
    const plan = await draftVisionPlan(brain, dir, failed.id, verified, snapshot, cfg.capture.stop_timeout_sec * 1000);
    // Keep the receipt-bound steps log immutable; planning is a separate, non-executing row.
    const planLog = join(relative, 'vision-plan.json');
    writeFileSync(join(dir, 'vision-plan.json'), JSON.stringify({ after: failed.id, dryRun: true,
      executed: 0, ...plan }), { mode: 0o600, flag: 'wx' });
    return { result, receipt, ...details, plan, planLog };
  }
  return { result, receipt, ...details };
}

/** The ssh argv of one Windows PowerShell 5.1 call (lease alias -F when the host has one · BatchMode · Stop on error) — exported for
 *  the transport's own tests. */
export const sshPsArgv = (host: string, body: string): string[] =>
  [...leaseSshArgs(host), '-o', 'BatchMode=yes', host, ...ps51Argv("$ErrorActionPreference='Stop';" + body)];
/** Deploy step: refuse a non-Windows host (5.1 has no $IsWindows), then a private folder for the run. */
export const deployBody = (remote: string): string => `if ($env:OS -ne 'Windows_NT') { exit 1 }
        New-Item -Type Directory -Path '${remote}' | Out-Null
        $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        icacls.exe '${remote}' /inheritance:r /grant:r ("*" + $sid + ":(OI)(CI)F") | Out-Null
        if ($LASTEXITCODE -ne 0) { exit 1 }`;

function sshTransport(host: string, dir: string): ScenarioTransport {
  const p = runnerPolicy();
  const cfg = policy();
  const id = randomUUID();
  const remote = p.remote_root + '/' + id;
  const options = [...leaseSshArgs(host), '-o', 'BatchMode=yes'];
  const timeout = p.timeout_sec * 1000;
  // WIN-SCENARIO-RUNNER-PS51 (12-17 06:05 run1 install FAIL «pwsh» not found): Windows PowerShell 5.1 ships with every Windows —
  // pwsh 7 does not (mbpo VM · Azure blank · elangram's ssh PATH has neither). One launcher for every Windows ssh call (kit/win-ps).
  const command = (body: string) => sshPsArgv(host, body);
  function call(cmd: string, args: string[]) {
    const r = spawnSync(cmd, args, { timeout, stdio: 'ignore' });
    if (r.error || r.status !== 0) throw r.error ?? Error(cmd);
  }
  let outputs: string[] = [];
  return {
    async probe() { call('ssh', command("if ($env:OS -ne 'Windows_NT') { exit 1 }; exit 0")); },
    async deploy(steps, settings) {
      outputs = steps.map(step => remote + '/' + step.id + '.step.json');
      const file = join(dir, 'scenario.json');
      writeFileSync(file, JSON.stringify({ steps, evidence_labels: cfg.evidence_labels, cli: cfg.cli, ...settings, poll_ms: cfg.poll_ms }),
        { mode: 0o600 });
      call('ssh', command(deployBody(remote)));
      call('scp', [...options, resolve(import.meta.dir, '../../scripts/win-scenario/uia_runner.py'), file, host + ':' + remote + '/']);
    },
    async *run() {
      // OpenSSH runs outside the interactive desktop. Use only the already logged-in
      // account's interactive token, with no password, elevation or UAC changes.
      const body = `
        $name = 'uia-${id}'
        $who = [Security.Principal.WindowsIdentity]::GetCurrent().Name
        $principal = New-ScheduledTaskPrincipal -UserId $who -LogonType Interactive -RunLevel Limited
        $action = New-ScheduledTaskAction -Execute '${cfg.python}' -Argument '-I -u ${remote}/uia_runner.py' -WorkingDirectory '${remote}'
        $limit = New-TimeSpan -Seconds ${p.timeout_sec}
        $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit $limit -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
        Register-ScheduledTask -TaskName $name -Action $action -Principal $principal -Settings $settings | Out-Null
        try {
          Start-ScheduledTask -TaskName $name
          $end = [DateTime]::UtcNow + $limit
          foreach ($file in @('${outputs.join("','")}')) {
            while (!(Test-Path -LiteralPath $file)) {
              if ([DateTime]::UtcNow -ge $end) { exit 1 }
              Start-Sleep -Milliseconds ${cfg.poll_ms}
            }
            $line = Get-Content -LiteralPath $file -Raw -Encoding utf8
            $line
            if (($line | ConvertFrom-Json).result -notin @('pass','skip')) { break }
          }
        } finally { Unregister-ScheduledTask -TaskName $name -Confirm:$false }`;
      const child = spawn('ssh', command(body), { timeout, stdio: ['ignore', 'pipe', 'ignore'] });
      const closed = new Promise<boolean>(done => {
        child.once('error', () => done(false));
        child.once('close', code => done(code === 0));
      });
      for await (const line of createInterface({ input: child.stdout })) yield line;
      if (!await closed) throw Error('ssh');
    },
    async fetch(files) {
      if (files[0].startsWith('frames/')) {
        // One SFTP glob avoids opening an SSH connection for each numbered frame.
        call('scp', [...options, host + ':' + remote + '/frames/[0-9][0-9][0-9][0-9][0-9].png', join(dir, 'frames')]);
      } else {
        call('scp', [...options, ...files.map(file => host + ':' + remote + '/' + file), dir]);
      }
    },
  };
}
