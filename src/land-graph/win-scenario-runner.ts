// 관측 = 단계 JSON 줄, PNG 해시와 기존 win-receipt 행.
// 판단 근거 = 순서가 맞는 전체 단계와 UIA expect, CLI 종료 코드.
// 수복과 인계 = 실패 영수와 마지막 프레임, 보안 데스크톱은 영수 없이 OP에게 인계.
import Ajv from 'ajv';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { parse } from 'yaml';
import { resourceFacts, type HostFact } from '../kit/resource-facts/index.js';
import { SHA40 } from '../kit/smart-merge/delta.js';
import { winPolicy, type winStore } from './win-real-machine.js';
import { runnerPolicy } from './win-receipt-runner.js';

type Policy = { evidence_labels: string[]; installer: string; cli: string; python: string; poll_ms: number; hash_prefix: number; timeout_sec: Record<string, number> };
function policy() {
  const { scenario: p } = winPolicy() as ReturnType<typeof winPolicy> & { scenario: Policy };
  if (![p.poll_ms, p.hash_prefix, ...Object.values(p.timeout_sec)].every(n => Number.isSafeInteger(n) && n > 0)
    || !/^[A-Za-z]:(?:\/[\w-]+)+\.exe$/.test(p.python) || !p.installer.includes('{head}')) throw Error('scenario policy');
  return p;
}

type Step = {
  id: string; action: 'launch' | 'wait_window' | 'click' | 'invoke' | 'type' | 'expect' | 'run_cli';
  timeout_sec: number; target: string | { title_re: string; control_type?: string; auto_id?: string; name?: string };
  new_only?: boolean;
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
    return { ...s, ...(check ? { new_only: s.new_only ?? true } : {}), timeout_sec: p.timeout_sec[s.timeout_sec] };
  });
}

export interface ScenarioTransport {
  deploy(steps: Step[]): Promise<void>;
  run(): AsyncIterable<string>;
  fetch(artifacts: string[]): Promise<void>;
}

type Host = Pick<HostFact, 'host' | 'health' | 'tags' | 'roles' | 'hq' | 'paid' | 'paidApproved' | 'registryHealth'>;
type Input = {
  root: string; store: ReturnType<typeof winStore>; pr: number; head: string; scenario: string; dryRun?: boolean;
  hosts?: readonly Host[]; transport?: (host: string, dir: string) => ScenarioTransport;
};
type Evidence = { reason?: 'stale-window'; id: string; result: 'pass' | 'fail' | 'timeout' | 'needs-human'; ms: number; sha256?: string; rc?: number };

export function parseStep(line: string, step: Step): Evidence {
  const { id, result, ms, sha256, rc, reason, uia, last_line } = JSON.parse(line);
  if (id !== step.id || !['pass','fail','timeout','needs-human'].includes(result) ||
      !Number.isSafeInteger(ms) || ms < 0 || (result === 'needs-human' && reason !== 'uac') ||
      (sha256 !== undefined && (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256))) ||
      (result === 'pass' && (!sha256 || (step.action === 'run_cli' && rc !== step.expect?.rc))))
    throw Error('invalid evidence');
  const label = (value: unknown) => typeof value === 'string' && policy().evidence_labels.includes(value) ? value : '<user>';
  const control = uia && ['Window', 'Button', 'Edit', 'Text', 'Pane', 'Document', 'CheckBox'].includes(uia.type)
    ? { name: label(uia.name), type: uia.type } : undefined;
  return { id, result: result === 'pass' && ms >= step.timeout_sec * 1000 ? 'timeout' : result, ms, sha256,
    ...(result === 'fail' && reason === 'stale-window' ? { reason } : {}),
    ...(control ? { uia: control } : {}), ...(Number.isSafeInteger(rc) ? { rc, last_line: label(last_line) } : {}) };
}

export async function runScenario(o: Input) {
  if (!SHA40.test(o.head) || !Number.isSafeInteger(o.pr) || o.pr <= 0 || !/^[a-z][a-z0-9-]*$/.test(o.scenario))
    throw Error('scenario arguments');
  const p = runnerPolicy();
  const cfg = policy();
  const steps = validateScenario(parse(readFileSync(resolve(import.meta.dir, '../../graphs/policies/win-scenarios',
    o.scenario + '.yaml'), 'utf8')));
  if (o.dryRun) return { result: 'dry-run', steps };
  const host = (o.hosts ?? resourceFacts({ fresh: true }).hosts).find(h => !h.hq && (!h.paid || h.paidApproved)
    && h.health === 'healthy' && (!h.registryHealth || h.registryHealth === 'ready') && h.tags?.includes(p.host_tag)
    && (h.tags.includes('role:' + p.host_role) || h.roles.some(r => r === p.host_role))
    && /^[a-zA-Z0-9][\w.-]*$/.test(h.host))?.host;
  if (!host) throw Error('no eligible Windows test host');
  const relative = join(String(o.pr), o.head, randomUUID());
  const dir = join(o.root, winPolicy().receipt_dir, relative);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const transport = o.transport?.(host, dir) ?? sshTransport(host, dir, o.head);
  const rows: Evidence[] = [];
  let reason = 'deploy';
  let lastFrame: string | undefined;
  let complete = false;
  try {
    await transport.deploy(steps);
    reason = 'invalid-evidence';
    for await (const line of transport.run()) {
      const row = parseStep(line, steps[rows.length]);
      if (row.result === 'needs-human') return { result: 'needs-human', reason: 'uac' };
      rows.push(row);
      if (row.result !== 'pass') { reason = row.reason ?? row.result; break; }
    }
    complete = rows.length === steps.length && rows.every(r => r.result === 'pass');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ETIMEDOUT') reason = 'timeout';
  }
  try {
    const frames = rows.filter(r => r.sha256);
    const files = frames.map(r => r.id + '.png');
    if (files.length) {
      const original = reason;
      reason = 'frame';
      await transport.fetch(files);
      for (const [i, file] of files.entries()) {
        const path = join(dir, file);
        if (createHash('sha256').update(readFileSync(path)).digest('hex') !== frames[i].sha256) throw Error(reason);
        lastFrame = file;
      }
      reason = complete ? 'pass' : original;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ETIMEDOUT') reason = 'timeout';
  }
  const result = reason === 'pass' ? 'pass' : 'fail';
  const summary = rows.map(r => [r.id, r.result, r.sha256?.slice(0, cfg.hash_prefix) ?? '-', r.ms + 'ms'].join(' '));
  const log = join(dir, 'steps.json');
  writeFileSync(log, JSON.stringify({ rows, summary, reason, lastFrame }), { mode: 0o600 });
  const passed = rows.filter(r => r.result === 'pass').length;
  // winStore accepts counts only. Its logSha256 binds the full step summary to this receipt.
  const receipt = o.store.write({ pr: o.pr, head: o.head, host, result, log,
    summary: passed + ' pass · ' + (result === 'pass' ? 0 : 1) + ' fail' });
  return { result, reason, receipt, summary, log: join(relative, 'steps.json'),
    lastFrame: lastFrame && join(relative, lastFrame) };
}

function sshTransport(host: string, dir: string, head: string): ScenarioTransport {
  const p = runnerPolicy();
  const cfg = policy();
  const id = randomUUID();
  const remote = p.remote_root + '/' + id;
  const options = ['-o', 'BatchMode=yes'];
  const timeout = p.timeout_sec * 1000;
  const command = (body: string) => [...options, host, 'pwsh', '-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from("$ErrorActionPreference='Stop';" + body, 'utf16le').toString('base64')];
  function call(cmd: string, args: string[]) {
    const r = spawnSync(cmd, args, { timeout, stdio: 'ignore' });
    if (r.error || r.status !== 0) throw r.error ?? Error(cmd);
  }
  let outputs: string[] = [];
  return {
    async deploy(steps) {
      outputs = steps.map(step => remote + '/' + step.id + '.step.json');
      const file = join(dir, 'scenario.json');
      writeFileSync(file, JSON.stringify({ steps, evidence_labels: cfg.evidence_labels, cli: cfg.cli, installer: cfg.installer.replace('{head}', head), poll_ms: cfg.poll_ms }),
        { mode: 0o600 });
      call('ssh', command(`if (!$IsWindows) { exit 1 }
        New-Item -Type Directory -Path '${remote}' | Out-Null
        $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        icacls.exe '${remote}' /inheritance:r /grant:r ("*" + $sid + ":(OI)(CI)F") | Out-Null
        if ($LASTEXITCODE -ne 0) { exit 1 }`));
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
            if (($line | ConvertFrom-Json).result -ne 'pass') { break }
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
      call('scp', [...options, ...files.map(file => host + ':' + remote + '/' + file), dir]);
    },
  };
}
