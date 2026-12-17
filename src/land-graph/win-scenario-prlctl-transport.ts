// 관측 = prlctl 상태 줄 · 게스트 결과 파일(UTF-8, base64 로 회수) · 되돌림 기록.
// 판단 근거 = 명시 대상(--prl-host · --prl-vm · --prl-snapshot)만 · VM 은 세계 원장에 넣지 않는다.
// 수복과 인계 = 성공·실패 무관 스냅샷 되돌림 → suspended 확인 · 못 하면 restore.ok=false 로 OP 에게 정직하게.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { DeploySettings, ScenarioTransport } from './win-scenario-runner.js';

export type PrlTarget = { host: string; vm: string; snapshot: string };
/** One prlctl call. `host` 'local' runs prlctl here, otherwise over ssh BatchMode. */
export type PrlRun = (args: string[], timeoutMs: number) => { status: number | null; stdout: string; timedOut?: boolean };

const NAME = /^[\w{}][\w .{}-]{0,79}$/; // no leading '-': never read as a prlctl option
const HOST = /^(local|[a-zA-Z0-9][\w.-]{0,62})$/;
export function prlTarget(o: { prlHost?: string; prlVm?: string; prlSnapshot?: string }): PrlTarget {
  if (!o.prlHost || !HOST.test(o.prlHost) || !o.prlVm || !NAME.test(o.prlVm) || !o.prlSnapshot || !NAME.test(o.prlSnapshot))
    throw Error('--prl-host / --prl-vm / --prl-snapshot');
  return { host: o.prlHost, vm: o.prlVm, snapshot: o.prlSnapshot };
}

const sh = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'";
/** Base64 frames come back on stdout: both branches need the same large buffer (default 1 MiB → ENOBUFS). */
export const PRL_MAX_BUFFER = 64 << 20;
export function prlRun(host: string, spawn: typeof spawnSync = spawnSync): PrlRun {
  return (args, timeoutMs) => {
    const r = host === 'local'
      ? spawn('prlctl', args, { timeout: timeoutMs, encoding: 'utf8', maxBuffer: PRL_MAX_BUFFER })
      : spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', host, ['prlctl', ...args].map(sh).join(' ')],
        { timeout: timeoutMs, encoding: 'utf8', maxBuffer: PRL_MAX_BUFFER });
    const timedOut = (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT';
    return { status: r.error ? null : r.status, stdout: r.stdout ?? '', ...(timedOut ? { timedOut } : {}) };
  };
}

/** Guest-side helper bound to one VM and one private temp folder. Every value crosses as ASCII
 *  (base64): prlctl breaks long or quoted arguments and the console answers in the guest code page. */
export function guest(run: PrlRun, vm: string, timeoutMs: number, id = randomUUID()) {
  const dir = `(Join-Path $env:TEMP 'eln-prl-${id}')`;
  const ps = (body: string, ms = timeoutMs) =>
    run(['exec', vm, '--current-user', 'powershell', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-Command', body], ms);
  const must = (r: ReturnType<PrlRun>, what: string) => {
    if (r.timedOut) throw Object.assign(Error(what + ' timeout'), { code: 'ETIMEDOUT' });
    if (r.status !== 0) throw Error(what);
    return r;
  };
  return {
    dir,
    /** Right after resume the guest tools answer late; poll a no-op until they do. */
    async ready(maxMs = 90_000, gapMs = 2_000) {
      for (const end = Date.now() + maxMs; ;) {
        if (ps('exit 0', 30_000).status === 0) return;
        if (Date.now() >= end) throw Object.assign(Error('guest not ready'), { code: 'ETIMEDOUT' });
        await new Promise(r => setTimeout(r, gapMs));
      }
    },
    mkdir() { must(ps(`New-Item -ItemType Directory -Force -Path ${dir} | Out-Null`), 'guest mkdir'); },
    put(name: string, bytes: Buffer, chunk = 1000) {
      if (!/^[\w.-]+$/.test(name)) throw Error('guest name');
      const b64 = bytes.toString('base64');
      const part = `(Join-Path ${dir} '${name}.b64')`;
      for (let i = 0; i < b64.length || i === 0; i += chunk)
        must(ps(`Add-Content -NoNewline -Encoding ascii -LiteralPath ${part} -Value '${b64.slice(i, i + chunk)}'`), 'guest put');
      must(ps(`[IO.File]::WriteAllBytes((Join-Path ${dir} '${name}'), [Convert]::FromBase64String((Get-Content -Raw -LiteralPath ${part}).Trim()))`), 'guest put');
    },
    get(name: string): Buffer {
      if (!/^[\w.-]+$/.test(name)) throw Error('guest name');
      const r = must(ps(`[Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path ${dir} '${name}')))`), 'guest get');
      return Buffer.from(r.stdout.trim(), 'base64');
    },
    /** Run a pushed .ps1 as the logged-in user. Output goes to files, never to the console. */
    script(name: string, ms = timeoutMs) {
      if (!/^[\w][\w.-]*\.ps1$/.test(name)) throw Error('guest name');
      return must(ps(`Set-Location ${dir}; & (Join-Path ${dir} '${name}')`, ms), 'guest script');
    },
    exec(body: string, ms = timeoutMs) { return must(ps(`Set-Location ${dir}; ${body}`, ms), 'guest exec'); },
  };
}

/** A failed `prlctl status` is «unknown», never the last word of its error text (a «… suspended» failure is not a restore). */
const state = (run: PrlRun, vm: string) => {
  const r = run(['status', vm], 30_000);
  if (r.status !== 0 || r.timedOut) return 'unknown';
  return r.stdout.trim().split(/\s+/).at(-1) || 'unknown';
};
type Restore = { ok: boolean; state: string; switched: boolean; ms: number; unstuck?: string };
/** prlctl states that should pass in seconds; 12-17 06:16 «restoring» and 12-16 «suspending» stayed for tens of minutes. */
const STUCK = new Set(['suspending', 'restoring', 'resuming', 'pausing', 'stopping', 'starting', 'snapshoting', 'reverting']);

/** PRL-STUCK-RECOVER (RTCU 12-17): the HANDOFF-rtcu6 hand procedure as code — find the ONE prl_vm_app process of this VM (its
 *  command line names the VM's UUID or home path), kill exactly that PID, never by name. Zero or several candidates = no kill. */
export type PrlUnstick = (vm: string) => { killed: number | null; why: string };
export function prlUnstick(host: string, spawn: typeof spawnSync = spawnSync): PrlUnstick {
  const sh = (cmd: string) => host === 'local'
    ? spawn('sh', ['-c', cmd], { timeout: 30_000, encoding: 'utf8' })
    : spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', host, cmd], { timeout: 30_000, encoding: 'utf8' });
  return vm => {
    const info = prlRun(host, spawn)(['list', '-i', vm], 30_000);
    const id = /^ID:\s*\{?([0-9a-f-]{36})\}?/im.exec(info.stdout)?.[1];
    const home = /^Home:\s*(.+?)\/?\s*$/m.exec(info.stdout)?.[1];
    if (!id) return { killed: null, why: 'vm id unreadable' };
    const ps = sh('ps -axo pid=,command=');
    const rows = String(ps.stdout ?? '').split('\n').map(l => l.trim()).filter(l => /prl_vm_app/.test(l)
      && (l.toLowerCase().includes(id.toLowerCase()) || (!!home && l.includes(home))));
    if (rows.length !== 1) return { killed: null, why: `${rows.length} prl_vm_app candidates for ${id}` };
    const pid = Number(rows[0]!.split(/\s+/)[0]);
    if (!Number.isSafeInteger(pid) || pid <= 1) return { killed: null, why: 'pid unreadable' };
    const k = sh(`kill -9 ${pid}`);
    return k.status === 0 ? { killed: pid, why: `kill -9 ${pid} (prl_vm_app of ${id})` } : { killed: null, why: `kill ${pid} rc ${k.status}` };
  };
}

/** Snapshot → resume → fn → snapshot again, whatever fn did. The VM ends suspended or the result says so. A VM stuck in a
 *  transitional state is unstuck once (exact PID) and switched again — the restore row names what was killed. */
export async function withSnapshot<T>(t: PrlTarget, run: PrlRun, fn: () => Promise<T>, unstick?: PrlUnstick) {
  let unstuck: string | undefined;   // any unstick of this run (before or after fn) stays on the final restore row
  const back = (): Restore => {
    const t0 = Date.now();
    let switched = run(['snapshot-switch', t.vm, '--id', t.snapshot], 120_000).status === 0;
    if (!switched && unstick && STUCK.has(state(run, t.vm))) {
      const u = unstick(t.vm); unstuck = unstuck ? `${unstuck} · ${u.why}` : u.why;
      if (u.killed !== null) switched = run(['snapshot-switch', t.vm, '--id', t.snapshot], 120_000).status === 0;
    }
    let now = state(run, t.vm);
    if (switched && now === 'running') { run(['suspend', t.vm], 120_000); now = state(run, t.vm); }
    return { ok: switched && now === 'suspended', state: now, switched, ms: Date.now() - t0, ...(unstuck ? { unstuck } : {}) };
  };
  const before = back();
  if (!before.switched) return { error: 'snapshot-switch', restore: before } as const;
  if (run(['resume', t.vm], 120_000).status !== 0 && state(run, t.vm) !== 'running')
    return { error: 'resume', restore: back() } as const;
  try {
    return { value: await fn(), restore: back() } as const;
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error), restore: back() } as const;
  }
}

const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const ps1 = (text: string) => Buffer.concat([BOM, Buffer.from(text, 'utf8')]);

/** ScenarioTransport for a Parallels guest. The UIA runner runs directly in the logged-in session
 *  (`--current-user`), so no scheduled task, password or elevation is involved. */
export function prlctlTransport(o: { run: PrlRun; vm: string; dir: string; timeoutMs: number;
  config: (steps: unknown[], settings?: DeploySettings) => unknown; python: string }): ScenarioTransport {
  const g = guest(o.run, o.vm, o.timeoutMs);
  let ids: string[] = [];
  return {
    async deploy(steps, settings) {
      ids = steps.map(s => s.id);
      await g.ready();
      g.mkdir();
      g.put('uia_runner.py', readFileSync(resolve(import.meta.dir, '../../scripts/win-scenario/uia_runner.py')));
      g.put('scenario.json', Buffer.from(JSON.stringify(o.config(steps, settings))));
    },
    async *run() {
      try {
        g.exec(`$env:PYTHONUTF8='1'; & '${o.python}' -I -u (Join-Path ${g.dir} 'uia_runner.py') *> (Join-Path ${g.dir} 'runner.log')`);
      } finally {
        for (const id of ids) {
          let line: string;
          try { line = g.get(id + '.step.json').toString('utf8').trim(); } catch { break; }
          yield line;
          if (JSON.parse(line).result !== 'pass') break;
        }
      }
    },
    async fetch(files) { for (const file of files) writeFileSync(join(o.dir, file), g.get(file), { mode: 0o600 }); },
  };
}

/** Smallest real-machine scene: no installer, no Python. PowerShell facts plus one screen frame. */
const PROBE_PS1 = `$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$cv = Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion'
$wg = try { (& winget --version) -join '' } catch { $null }
$facts = [ordered]@{
  ps = $PSVersionTable.PSVersion.ToString(); edition = $PSVersionTable.PSEdition
  build = [int]$cv.CurrentBuild; ubr = $cv.UBR; display = $cv.DisplayVersion
  arch = $env:PROCESSOR_ARCHITECTURE; pwsh7 = [bool](Get-Command pwsh -ErrorAction SilentlyContinue)
  winget = $wg; win11 = ([int]$cv.CurrentBuild -ge 22000); culture = (Get-Culture).Name
}
try {
  # PowerShell 5.1 is not DPI aware: without this the frame is only the top-left of a scaled screen.
  Add-Type -Namespace Eln -Name Dpi -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();'
  [void][Eln.Dpi]::SetProcessDPIAware()
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  $b = [Windows.Forms.SystemInformation]::VirtualScreen
  $bmp = New-Object Drawing.Bitmap $b.Width, $b.Height
  $gfx = [Drawing.Graphics]::FromImage($bmp); $gfx.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size)
  $bmp.Save((Join-Path (Get-Location) 'probe.png'), [Drawing.Imaging.ImageFormat]::Png); $facts.frame = $true; $facts.frame_size = "$($b.Width)x$($b.Height)"
} catch { $facts.frame = $false }
[IO.File]::WriteAllText((Join-Path (Get-Location) 'probe.json'), ($facts | ConvertTo-Json -Compress), (New-Object Text.UTF8Encoding $false))
`;

export async function vmProbe(t: PrlTarget, dir: string, run: PrlRun = prlRun(t.host), timeoutMs = 120_000) {
  const steps: { step: string; ms: number }[] = [];
  const timed = <T>(step: string, fn: () => T) => { const t0 = Date.now(); const v = fn(); steps.push({ step, ms: Date.now() - t0 }); return v; };
  const out = await withSnapshot(t, run, async () => {
    const g = guest(run, t.vm, timeoutMs);
    const t0 = Date.now(); await g.ready(); steps.push({ step: 'ready', ms: Date.now() - t0 });
    timed('mkdir', () => g.mkdir());
    timed('put', () => g.put('probe.ps1', ps1(PROBE_PS1)));
    timed('script', () => g.script('probe.ps1'));
    const facts = timed('get', () => JSON.parse(g.get('probe.json').toString('utf8')));
    if (facts.frame) writeFileSync(join(dir, 'probe.png'), timed('frame', () => g.get('probe.png')), { mode: 0o600 });
    return facts as Record<string, unknown>;
  });
  // A probe without its screen frame proves nothing about the desktop: no frame = fail, not pass.
  const framed = 'value' in out && (out.value as Record<string, unknown>).frame === true;
  const result = { result: 'value' in out && out.restore.ok && framed ? 'pass' : 'fail', target: { vm: t.vm, snapshot: t.snapshot },
    steps, ...out };
  writeFileSync(join(dir, 'probe-run.json'), JSON.stringify(result, null, 1), { mode: 0o600 });
  return result;
}
