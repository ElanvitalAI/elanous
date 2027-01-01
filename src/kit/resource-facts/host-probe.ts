// kit/resource-facts/host-probe — one host's load, cores, memory and disk, asked over one ssh. Moved out of guardian-agent/hosts.ts so that the
// fleet can ask many hosts at once with the same steps (PLACE-ASKS-TOGETHER).
import { execFile, spawnSync } from 'node:child_process';
import { cpus, hostname, loadavg } from 'node:os';
import { CPU_TICKS, localCpuTicks, cpuTicks, WORK_DISK_FREE_KB, MEM_AVAIL_KB, memGb, parseDiskFreeKb, localWorkDiskFreeMb, localMemAvailGb, type CpuTicks } from './capacity.js';
import { parseTuiCpu, TUI_CPU_PROBE, type TuiCpu } from './tui-cpu.js';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { stateDirSourceForChild } from '../../instance/state-dir-source.js';
import { ps51Argv, decodeProbeOutput as decodeOutput } from '../win-ps/ps51.js';

export interface HostProbe { readonly factsOnly?: boolean; readonly host: string; readonly reachable: boolean; readonly load1: number | null; readonly ncpu: number | null; readonly reserved?: boolean; readonly paid?: boolean; readonly why?: string;
  readonly tuiCpu?: TuiCpu[];
  /** HOST-CAPACITY-ORDER: free RAM (GB · Linux MemAvailable · macOS free+inactive+speculative pages) · absent = unread */
  readonly memAvailGb?: number | null;
  /** The machine's whole RAM (GB). The desk bounds a busy server by it, because free RAM moves with the jobs. */
  readonly memTotalGb?: number | null;
  /** Available MiB of the disk containing fleet-work; null means measurement failed. */
  readonly diskFreeMb?: number | null;
  /** BUSY-CORES-NOT-LOAD: the CPU's running totals (Linux) · absent = no such reading on this host. */
  readonly cpuTicks?: CpuTicks | null;
  /** The HQ host (resource facts `hq` · lease holder ⊕ federation.yaml) — never runs heavy work (HQ_HEAVY_FORBIDDEN). */
  readonly hq?: boolean;
  /** HOST-PROBE-RC-NOT-TRANSPORT: the ssh exit code of a failed probe (255 = transport · 1 = the remote shell answered but the POSIX
   *  probe did not run · 0 = answered, unparsable) · absent or null = no exit status */
  readonly rc?: number | null;
  /** Remote output proves the command answered, even when no measurement or exit code survived. */
  readonly commandFailure?: 'probe-command-failed' | 'unknown';
  readonly rawOutput?: Buffer;
  /** What the resolved facts say this machine is: a spot's own row can miss it. Its disk is held only against this; absent = no hold changes. */
  readonly room?: { readonly paid: boolean; readonly preemptible?: boolean; readonly tags?: readonly string[] };
}

const short = (h: string) => h.split('.')[0]!.toLowerCase();
export type ProbeDeps = { timeoutMs?: number; ssh?: typeof spawnSync; tailnetPresence?: (host: string) => string; localTicks?: () => CpuTicks | null };


/** Live probe: this machine directly (OS hostname or its HQ identity), a tailnet-offline host without ssh (CLOUD-HQ-FORMAL ·
 *  replaces the ssh ProxyCommand hack), others over one ssh (BatchMode · 10 s). Never throws. */
export function probeHost(host: string, deps: ProbeDeps & { windows?: boolean } = {}): HostProbe {
  const steps = probeSteps(host, deps);
  let at = steps.next();
  while (!at.done) at = steps.next((deps.ssh ?? spawnSync)('ssh', at.value.argv, { timeout: at.value.timeout }));
  return at.value;
}
/** The same probe without holding its caller, so many hosts can be asked at once. */
export async function probeHostAsync(host: string, deps: ProbeDeps & { windows?: boolean } = {}, ask: (argv: string[], timeout: number) => Promise<SshSaid> = sshSaid): Promise<HostProbe> {
  const steps = probeSteps(host, deps);
  let at = steps.next();
  while (!at.done) at = steps.next(await ask(at.value.argv, at.value.timeout));
  return at.value;
}
type SshSaid = { readonly status: number | null; readonly stdout?: string | Buffer | null; readonly stderr?: string | Buffer | null; readonly error?: Error };
const sshSaid = (argv: string[], timeout: number): Promise<SshSaid> => new Promise(done => {
  execFile('ssh', argv, { timeout, encoding: 'buffer', maxBuffer: 1 << 20 }, (error, stdout, stderr) => {
    const code = (error as { code?: unknown } | null)?.code;
    const late = error && (error as { killed?: boolean }).killed ? Object.assign(new Error('ssh ETIMEDOUT'), { code: 'ETIMEDOUT' }) : error;
    done({ status: !error ? 0 : typeof code === 'number' ? code : null, stdout, stderr, ...(late && typeof code !== 'number' ? { error: late } : {}) });
  });
});
function* probeSteps(host: string, deps: ProbeDeps & { windows?: boolean }): Generator<{ argv: string[]; timeout: number }, HostProbe, SshSaid> {
  const deadline = deps.timeoutMs === undefined ? null : Date.now() + deps.timeoutMs;
  let me = short(hostname());
  try { me = (require('../../hq/hq.js') as typeof import('../../hq/hq.js')).hqLocalHostName() || me; } catch { /* OS hostname */ }
  if (short(hostname()) === host || me === host) {
    const root = elanousStateRoot();
    const result = spawnSync('sh', ['-c', TUI_CPU_PROBE], { timeout: deps.timeoutMs ?? 10_000, env: { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(root) } });
    const tuiCpu = result.status === 0 && String(result.stdout ?? '').split('\n').some(line => line.startsWith('D|')) ? parseTuiCpu(String(result.stdout).split('\n')) : undefined;
    return { host, ...(tuiCpu ? { tuiCpu } : {}), reachable: true, load1: loadavg()[0]!, ncpu: cpus().length, memAvailGb: localMemAvailGb(), diskFreeMb: localWorkDiskFreeMb(), cpuTicks: (deps.localTicks ?? localCpuTicks)() };
  }
  try {
    const { liveTailnetPresence, cachedTailnetPresence } = require('./availability.js') as typeof import('./availability.js');
    if ((deps.tailnetPresence ?? (deadline === null ? liveTailnetPresence : cachedTailnetPresence))(host) === 'offline') return { host, reachable: false, load1: null, ncpu: null, why: 'tailnet offline' };
  } catch { /* no tailnet view → the ssh probe decides */ }
  const run = function* (argv: string[]): Generator<{ argv: string[]; timeout: number }, { status: number | null; stdout: string; raw: Buffer; err: string | null; transport: boolean; why: string }, SshSaid> {
    const result = yield { argv: ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, ...argv], timeout: deadline === null ? 10_000 : Math.max(1, deadline - Date.now()) };
    const status = result.status ?? null;
    const stdout = String(result.stdout ?? '');
    const raw = Buffer.from(result.stderr?.length ? result.stderr : result.stdout ?? '');
    const err = decodeOutput(raw);
    const transport = (status === null || status === 255)
      && (!raw.length || (result.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' || SSH_TRANSPORT_ERR.test(err ?? raw.toString()));
    return { status, stdout, raw, err, transport, why: err || result.error?.message || `rc ${status}` };
  };
  const parsed = (out: string) => {
    const all = out.replace(/\r/gu, '').trim().split('\n'), total = memGb(all.find(l => l.startsWith(MEM_TOTAL))?.slice(MEM_TOTAL.length));
    const lines = all.filter(l => !l.startsWith(MEM_TOTAL));
    const loadText = (lines[1] ?? '').replace(/[{}]/gu, '').trim().split(/\s+/u)[0] ?? '';
    const ncpu = Number(lines[0]); const load = loadText ? Number(loadText) : NaN;
    return Number.isFinite(ncpu) && ncpu > 0 && Number.isFinite(load) ? { host, reachable: true, load1: load, ncpu, memAvailGb: memGb(lines[2]), ...(total ? { memTotalGb: total } : {}), diskFreeMb: parseDiskFreeKb(lines[3]), ...(lines[4] ? { cpuTicks: cpuTicks(lines[4], new Date().toISOString()) } : {}), ...(lines.slice(4).some(line => line.startsWith('D|')) ? { tuiCpu: parseTuiCpu(lines.slice(4)) } : {}) } : null;
  };
  const failed = { host, reachable: false, load1: null, ncpu: null };
  const attempt = function* (argv: string[]) {
    const r = yield* run(argv);
    const measured = r.status === 0 ? parsed(r.stdout) : null;
    if (measured) return { ...r, probe: measured };
    if (!r.transport && r.err === null) return { ...r, probe: { ...failed, rc: r.status, commandFailure: 'unknown' as const, why: 'undecodable probe output', rawOutput: r.raw } };
    if (!r.transport && r.status === null) return { ...r, probe: { ...failed, rc: null, commandFailure: 'probe-command-failed' as const, why: r.why.slice(0, 120) } };
    return { ...r, probe: null };
  };
  const posix = [`sysctl -n hw.ncpu 2>/dev/null || nproc; cat /proc/loadavg 2>/dev/null || sysctl -n vm.loadavg; printf '%s\\n' "$(${MEM_AVAIL_KB})"; ${WORK_DISK_FREE_KB}; ${CPU_TICKS}; ${MEM_TOTAL_KB}; ${TUI_CPU_PROBE}`];
  const first = yield* attempt(deps.windows ? ps51Argv(WIN_PROBE_PS) : posix);
  if (first.probe) return first.probe;
  if (first.transport) return { ...failed, rc: first.status, why: first.why.slice(0, 80) };

  // Untagged hosts may still be Windows. A real first exit proves reachability even if the retry times out.
  const last = deps.windows ? first : yield* attempt(ps51Argv(WIN_PROBE_PS));
  if (last.probe) return last.probe;
  const rc = last.transport ? (first.status !== 255 ? first.status : last.status) : last.status === 255 ? 1 : last.status;
  const why = deps.windows ? last.why : `${first.why.slice(0, 80)} · ps51: ${last.why}`;
  return { ...failed, rc, why: rc === 0 ? 'unparsable probe' : why.slice(0, 160) };
}
/** ssh's own failure lines (never a remote program's) */
const SSH_TRANSPORT_ERR = /^(ssh: |ssh_exchange_identification:|kex_exchange|client_loop:|mux_client_|Received disconnect|Disconnected from|Connection (timed out|refused|closed|reset)|Connection to \S+ closed|packet_write_wait:|Read from remote host|Permission denied|Host key verification|banner exchange|Could not resolve)/mu;
/** The one named line of the probe: whole RAM in KB. The other lines are read by position. */
const MEM_TOTAL = 'mem_total_kb=';
const MEM_TOTAL_KB = `printf '${MEM_TOTAL}%s\\n' "$(awk '/^MemTotal:/{print $2; exit}' /proc/meminfo 2>/dev/null || echo $(($(sysctl -n hw.memsize) / 1024)))"`;
/** PowerShell 5.1 twin of the POSIX probe: ncpu · load (CPU % × ncpu — Windows has no load average) · free RAM KiB · home-drive free KiB. */
const WIN_PROBE_PS = `$c=[Environment]::ProcessorCount;$l=(Get-CimInstance Win32_Processor|Measure-Object LoadPercentage -Average).Average;` +
  `$o=Get-CimInstance Win32_OperatingSystem;$d=(Get-PSDrive ($env:USERPROFILE.Substring(0,1))).Free;` +
  `"$c";[string]::Format([System.Globalization.CultureInfo]::InvariantCulture,'{0:F2}',[double]($l/100*$c));"$($o.FreePhysicalMemory)";"$([math]::Floor($d/1024))";"${MEM_TOTAL}$($o.TotalVisibleMemorySize)"`;
