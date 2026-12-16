// ONBOARD-WSL-PRECHECK-ADD-LATER (OP 12-10 · 대표 21:5x/22:0x/22:1x) — can THIS Windows PC take WSL2 now? One engine for doctor
// --onboarding, Settings › Environment › WSL and the onboarding front step. 🔗 graphs/policies/onboarding-tools.yaml `wsl`
//
// A missing precondition is not a failure: the PC finishes onboarding natively and WSL is «added later» once the preconditions hold.
// Every probe is read-only and reads values only (build numbers, yes/no flags) — never a secret. An unreadable probe is «unchecked»
// and does not block (the install itself is the final judge).
//
// Preconditions, in order:
//   build        OS build ≥ wsl.install_min_build (`wsl --install` needs Windows 10 2004 / build 19041+ or Windows 11 — Learn
//                «Install WSL», updated 2026-06-02) — x64 and ARM64 alike for the one-command install
//   policy       HKLM\Software\Policies\WSL AllowWSL = 0 → WSL is turned off by the organisation (WSL.admx · Learn «Intune settings»)
//   virtualization  firmware virtualization on, or a hypervisor already running (Win32_Processor / Win32_ComputerSystem)
//   restart      a restart is pending (Component Based Servicing\RebootPending · WindowsUpdate\Auto Update\RebootRequired)
//   disk         free space on the system drive ≥ wsl.min_free_gb (our threshold — a distribution needs room)
import { spawnWindowsPowerShell } from '../platform/win-powershell-child.cjs';
import { parse as parseYaml } from 'yaml';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export type Run = (cmd: string, args: string[], env?: Readonly<Record<string, string | undefined>>) => { code: number; stdout: string } | null;
export type WslPrecheckId = 'build' | 'policy' | 'virtualization' | 'restart' | 'disk';
export interface WslPrecheckItem {
  id: WslPrecheckId; label: string;
  /** true = holds · false = does not hold · null = could not be read (does not block). */
  ok: boolean | null;
  value: string;
  /** What a person does when it does not hold (one line). */
  how?: string;
  /** A button the screen can offer (e.g. ms-settings:windowsupdate). */
  open?: string;
}
export interface WslPrecheck { ok: boolean; items: WslPrecheckItem[]; windows: WindowsVersion | null }
export interface WindowsVersion { build: number; ubr: number | null; edition: string | null; displayVersion: string | null; product: string | null; arch: string }

export interface WslPolicy {
  installMinBuild: number;
  minFreeGb: number;
  updateUri: string;
  itRequest: string;
}

const POLICY_PATH = join(import.meta.dir, '../../graphs/policies/onboarding-tools.yaml');
export function loadWslPolicy(text = readFileSync(POLICY_PATH, 'utf8')): WslPolicy {
  const w = ((parseYaml(text) ?? {}) as { wsl?: Record<string, unknown> }).wsl ?? {};
  const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : d);
  const str = (v: unknown, d: string) => (typeof v === 'string' && v.trim() ? v : d);
  return {
    installMinBuild: num(w.install_min_build, 19041),
    minFreeGb: num(w.min_free_gb, 10),
    updateUri: str(w.update_uri, 'ms-settings:windowsupdate'),
    itRequest: str(w.it_request, 'Please allow the Windows features «Windows Subsystem for Linux» and «Virtual Machine Platform» on this PC.'),
  };
}

const decode = (s: string) => s.replace(/\u0000/g, '');
/** `reg query <key>` → { name: data } (REG_DWORD 0x… → decimal string). */
export function parseRegQuery(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of decode(text).split(/\r?\n/)) {
    const m = /^\s+(\S+)\s+REG_\w+\s+(.*?)\s*$/.exec(line);
    if (!m) continue;
    const v = m[2]!;
    out[m[1]!] = /^0x[0-9a-f]+$/i.test(v) ? String(parseInt(v, 16)) : v;
  }
  return out;
}

export function readWindowsVersion(run: Run, env: Readonly<Record<string, string | undefined>>): WindowsVersion | null {
  const r = run('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion']);
  if (!r || r.code !== 0) return null;
  const v = parseRegQuery(r.stdout);
  const build = Number(v.CurrentBuild ?? v.CurrentBuildNumber);
  if (!Number.isFinite(build) || build <= 0) return null;
  const arch = (env.PROCESSOR_ARCHITEW6432 ?? env.PROCESSOR_ARCHITECTURE ?? 'unknown').toUpperCase();
  return { build, ubr: v.UBR ? Number(v.UBR) : null, edition: v.EditionID ?? null, displayVersion: v.DisplayVersion ?? null,
    product: v.ProductName ?? null, arch: arch === 'AMD64' ? 'x64' : arch === 'ARM64' ? 'ARM64' : arch.toLowerCase() };
}

export function wslPrecheck(run: Run, env: Readonly<Record<string, string | undefined>>, policy: WslPolicy = loadWslPolicy()): WslPrecheck {
  const items: WslPrecheckItem[] = [];
  const win = readWindowsVersion(run, env);
  // Windows 11 builds start at 22000 — the product name in the registry still says «Windows 10» there, so name it from the build
  const name = win ? `${win.build >= 22000 ? 'Windows 11' : 'Windows 10'}${win.edition ? ` ${win.edition}` : ''}${win.displayVersion ? ` ${win.displayVersion}` : ''} · ${win.build}${win.ubr !== null ? `.${win.ubr}` : ''} · ${win.arch}` : 'unread';
  items.push(win
    ? win.build >= policy.installMinBuild
      ? { id: 'build', label: 'Windows version and build', ok: true, value: `${name} → WSL2 can be installed` }
      : { id: 'build', label: 'Windows version and build', ok: false, value: `${name} → needs build ${policy.installMinBuild} or later`,
        how: `update Windows (Settings › Windows Update) to build ${policy.installMinBuild} or later — Windows 10 version 2004 or later, or Windows 11`, open: policy.updateUri }
    : { id: 'build', label: 'Windows version and build', ok: null, value: 'could not read the Windows build' });

  const pol = run('reg', ['query', 'HKLM\\SOFTWARE\\Policies\\WSL', '/v', 'AllowWSL']);
  const allow = pol && pol.code === 0 ? parseRegQuery(pol.stdout).AllowWSL : undefined;
  items.push(allow === '0'
    ? { id: 'policy', label: 'Organisation policy allows WSL', ok: false, value: 'WSL is turned off by a policy on this PC (AllowWSL = 0)', how: `ask your IT team: «${policy.itRequest}»` }
    : { id: 'policy', label: 'Organisation policy allows WSL', ok: true, value: pol ? 'no policy blocks WSL' : 'no WSL policy found' });

  const v = spawnWindowsPowerShell(run, ['-NoProfile', '-Command',
    "$p = Get-CimInstance Win32_Processor | Select-Object -First 1; $c = Get-CimInstance Win32_ComputerSystem; '{0}|{1}|{2}' -f $p.VirtualizationFirmwareEnabled, $c.HypervisorPresent, $c.Model"], env);
  const [fw, hv, model] = v && v.code === 0 ? decode(v.stdout).trim().split('|') : [];
  const isVm = /virtual|vmware|kvm|qemu|hyper-v/i.test(model ?? '');
  // a running hypervisor reports firmware virtualization as False — the hypervisor itself is the proof
  const virtOk = fw === undefined ? null : /true/i.test(hv ?? '') || /true/i.test(fw);
  items.push(virtOk === null
    ? { id: 'virtualization', label: 'Virtualization', ok: null, value: 'could not read' }
    : virtOk
      ? { id: 'virtualization', label: 'Virtualization', ok: true, value: /true/i.test(hv ?? '') ? 'a hypervisor is already running' : 'on in the firmware' }
      : { id: 'virtualization', label: 'Virtualization', ok: false,
        value: isVm ? `off — this PC is a virtual machine (${model}) without nested virtualization` : 'off in the firmware (BIOS/UEFI)',
        how: isVm ? 'turn on nested virtualization for this VM (host or cloud setting), then check again'
          : 'restart into the BIOS/UEFI setup (often F2, Del or F10), turn on «Intel VT-x» or «AMD-V / SVM», save, then check again' });

  const cbs = run('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending']);
  const wu = run('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired']);
  const pending = (cbs?.code === 0) || (wu?.code === 0);
  items.push(pending
    ? { id: 'restart', label: 'No restart pending', ok: false, value: 'Windows is waiting for a restart', how: 'restart Windows, then check again' }
    : { id: 'restart', label: 'No restart pending', ok: cbs || wu ? true : null, value: cbs || wu ? 'no restart pending' : 'could not read' });

  const d = spawnWindowsPowerShell(run, ['-NoProfile', '-Command', '(Get-PSDrive -Name ($env:SystemDrive.TrimEnd(":"))).Free'], env);
  const free = d && d.code === 0 ? Number(decode(d.stdout).trim()) : NaN;
  const gb = Number.isFinite(free) ? free / 1024 ** 3 : null;
  items.push(gb === null
    ? { id: 'disk', label: `At least ${policy.minFreeGb} GB free`, ok: null, value: 'could not read' }
    : gb >= policy.minFreeGb
      ? { id: 'disk', label: `At least ${policy.minFreeGb} GB free`, ok: true, value: `${gb.toFixed(0)} GB free` }
      : { id: 'disk', label: `At least ${policy.minFreeGb} GB free`, ok: false, value: `${gb.toFixed(1)} GB free`, how: `free up space on the system drive (${policy.minFreeGb} GB or more), then check again` });

  return { ok: items.every((i) => i.ok !== false), items, windows: win };
}

/** «WSL can be added later» — the remaining preconditions in one line (no «failed»). */
export function addLaterLine(p: WslPrecheck): string {
  const left = p.items.filter((i) => i.ok === false);
  return `WSL can be added later — remaining: ${left.map((i) => i.label.toLowerCase()).join(' · ')} (Settings › Environment › WSL, or \`eln doctor --onboarding\` again)`;
}
