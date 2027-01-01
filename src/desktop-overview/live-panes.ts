// DESKTOP-OVERVIEW-GRID — the live side of /v1/desktop/overview: the desktop's terminal panes as the daemon holds them
// (src/web-terminal/preview-tap-registry.ts — the same shells the desktop's center split and the terminal page attach to).
// Reads on request only; a new pane is a normal web-terminal shell (`split-…` id), so the chat page's split adopts it when the
// person opens it (acp/server.ts terminal/spawn adopts a live shell by id).

import { execFile } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { nexusRootDir } from '../nexus/paths.js';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { resourceLedgerPath } from '../resource-ledger/resource-ledger.js';
import { debug } from '../debug/log.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import type { DesktopPaneSource } from '../nexus/api/desktop-overview-route.js';
import { loadDesktopOverviewPolicy } from '../nexus/api/desktop-overview-route.js';
import { desktopPaneEventEnv, ensureDesktopPaneEventHost } from './pane-events-host.js';
import { listAllPreviewTerminals } from '../web-terminal/preview-tap-registry.js';
import { ENV_DESKTOP_TERMINAL } from '../onboarding/desktop-terminal.js';

/**
 * The environment a desktop pane's shell starts with: the desktop marker (DESKTOP-ELN-NO-SETUP — an `eln` here goes straight
 * to its chat screen) and the pane-event wire when its host can listen.
 */
export function desktopPaneSpawnEnv(terminalId: string): Record<string, string> {
  let events: Record<string, string> | null = null;
  try {
    const socket = ensureDesktopPaneEventHost(effectiveInstanceRoot(), loadDesktopOverviewPolicy().panes.childrenKept,
      () => listAllPreviewTerminals().filter((entry) => entry.isAlive).map((entry) => entry.terminalId), undefined, {
        appendEvent(event) {
          try {
            const store = new WorkerRegistryStore(join(nexusRootDir(), 'worker-registry.sqlite'), undefined, { worldLedgerPath: resourceLedgerPath() });
            try { return store.appendEvent(event); } finally { store.close(); }
          } catch (error) {
            debug.log('desktop.overview', 'worker-event-log-failed', { error: String(error) });
            throw error;
          }
        },
      });
    events = desktopPaneEventEnv(terminalId, socket);
  } catch { events = null; }
  return withDesktopMarker(events);
}

/** A desktop pane's env: its event wire (when any) plus the desktop marker. Pure. */
export function withDesktopMarker(events: Record<string, string> | null): Record<string, string> {
  return { ...(events ?? {}), [ENV_DESKTOP_TERMINAL]: '1' };
}

/** What the machine knows about the shells of the terminals: a command holds them · nobody can tell. A shell in neither runs nothing. */
export interface ShellWork { readonly running: ReadonlySet<number>; readonly unsure: ReadonlySet<number> }

/** `ps -A -o pid=,ppid=,pgid=,tpgid=,stat=` → a terminal held by another process group: a command runs there. A child that is not in
 *  front (`sleep 60 &`, or a helper of the prompt) may be work or not: not known. Pure. */
export function posixShellWork(table: string, shells: readonly number[]): ShellWork {
  const running = new Set<number>();
  const unsure = new Set<number>();
  for (const line of table.split('\n')) {
    const [id, up, group, front, state = ''] = line.trim().split(/\s+/);
    const [pid, parent, own, foreground] = [id, up, group, front].map(Number);
    if (!pid || !own) continue;
    if (shells.includes(pid) && foreground && foreground > 0 && foreground !== own) running.add(pid);
    if (parent && shells.includes(parent) && !state.startsWith('Z')) unsure.add(parent);
  }
  return { running, unsure };
}

export interface ProcessRow { readonly pid: number; readonly parent: number; readonly name: string }

/** Windows has no group in front of a terminal: a program the shell started and that is still there is the running command. What
 *  PowerShell does inside itself (Start-Sleep, a copy) starts no program and is not seen: a shell without one is «not known», never
 *  idle. Pure. */
export function windowsShellWork(rows: readonly ProcessRow[], shells: readonly number[]): ShellWork {
  const console = /^(conhost|openconsole)\.exe$/i;
  return { running: new Set(rows.filter((row) => shells.includes(row.parent) && row.pid !== row.parent && !console.test(row.name)).map((row) => row.parent)), unsure: new Set(shells) };
}

/** One picture of the running processes, straight from Windows (a PowerShell question takes most of a second). */
async function windowsProcesses(): Promise<ProcessRow[]> {
  const { dlopen, FFIType, ptr } = await import('bun:ffi');
  const kernel = dlopen('kernel32.dll', {
    CreateToolhelp32Snapshot: { args: [FFIType.u32, FFIType.u32], returns: FFIType.i64 },
    Process32FirstW: { args: [FFIType.i64, FFIType.ptr], returns: FFIType.i32 },
    Process32NextW: { args: [FFIType.i64, FFIType.ptr], returns: FFIType.i32 },
    CloseHandle: { args: [FFIType.i64], returns: FFIType.i32 },
  });
  const PROCESSES = 0x2;
  // PROCESSENTRY32W on 64-bit Windows: 568 bytes; pid at 8, parent at 32, the program's name (260 wide letters) at 44.
  const entry = Buffer.alloc(568);
  entry.writeUInt32LE(entry.length, 0);
  const snapshot = kernel.symbols.CreateToolhelp32Snapshot(PROCESSES, 0);
  if (snapshot === -1n) throw new Error('no process list');
  const rows: ProcessRow[] = [];
  try {
    for (let more = kernel.symbols.Process32FirstW(snapshot, ptr(entry)); more !== 0; more = kernel.symbols.Process32NextW(snapshot, ptr(entry))) {
      rows.push({ pid: entry.readUInt32LE(8), parent: entry.readUInt32LE(32), name: entry.toString('utf16le', 44, 564).split('\0')[0]! });
    }
  } finally { kernel.symbols.CloseHandle(snapshot); kernel.close(); }
  return rows;
}

/** The screen of `sleep 60` or a silent build looks idle; the machine itself knows. Null = it could not say. */
export async function readShellWork(pids: readonly number[]): Promise<ShellWork | null> {
  if (pids.length === 0) return null;
  if (process.platform === 'win32') {
    try { return windowsShellWork(await windowsProcesses(), pids); } catch (err) {
      debug.log('desktop.overview', 'command-running-unknown', { reason: err instanceof Error ? err.message : String(err) }, { level: 'warn' });
      return null;
    }
  }
  return new Promise((resolve) => {
    execFile('ps', ['-A', '-o', 'pid=,ppid=,pgid=,tpgid=,stat='], { encoding: 'utf8', timeout: 2_000, maxBuffer: 8 << 20 }, (error, stdout) => resolve(error ? null : posixShellWork(stdout, pids)));
  });
}

/** One shell: true = a command runs · false = nothing does · undefined = nobody can tell (then closing it asks). Pure. */
export function commandRunningFor(work: ShellWork | null, pid: number): boolean | undefined {
  if (!work || pid <= 0) return undefined;
  return work.running.has(pid) || (work.unsure.has(pid) ? undefined : false);
}

export async function listDesktopPanes(): Promise<DesktopPaneSource[]> {
  const { findPreviewTerminalsById } = await import('../web-terminal/preview-tap-registry.js');
  const live = listAllPreviewTerminals();
  const pidOf = (id: string): number => findPreviewTerminalsById(id).find((m) => m.pt.isAlive)?.pt.shellPid ?? 0;
  const work = await readShellWork(live.filter((entry) => entry.isAlive).map((entry) => pidOf(entry.terminalId)).filter((pid) => pid > 0));
  return live.map((entry) => {
    const pt = findPreviewTerminalsById(entry.terminalId).find((m) => m.pt.isAlive)?.pt ?? findPreviewTerminalsById(entry.terminalId)[0]?.pt;
    let lines: string[] | undefined;
    try { lines = pt ? pt.renderForLLM().split('\n') : undefined; } catch { lines = undefined; }
    const shellPid = entry.isAlive ? pidOf(entry.terminalId) : 0;
    const commandRunning = entry.isAlive ? commandRunningFor(work, shellPid) : undefined;
    return { terminalId: entry.terminalId, cwd: pt?.cwd ?? null, alive: entry.isAlive, lastOutputAt: entry.lastOutputAt, lines,
      ...(commandRunning === undefined ? {} : { commandRunning }), ...(shellPid > 0 ? { shellPid } : {}) };
  });
}

export async function writeDesktopPane(terminalId: string, bytes: string): Promise<boolean> {
  const { findPreviewTerminalsById } = await import('../web-terminal/preview-tap-registry.js');
  const pt = findPreviewTerminalsById(terminalId).find((m) => m.pt.isAlive)?.pt;
  if (!pt) return false;
  return pt.write(bytes);
}

/** The id form of the desktop's own panes (apps/pwa/src/components/terminal/pane-split-state.ts newSplitTerminalId). */
export function newDesktopPaneId(now = Date.now()): string {
  return `split-${now.toString(36)}${randomInt(36 ** 4).toString(36).padStart(4, '0')}`;
}

/** The session the Overview's own panes are registered under until the chat page attaches. */
const OVERVIEW_SESSION = 'desktop-overview';

export async function spawnDesktopPane(opts: { cwd: string; command: string; /** Else the person's own shell. */ shell?: { readonly path: string; readonly args: readonly string[] } }): Promise<string> {
  const { PreviewTerminal } = await import('../preview/terminal.js');
  const { registerPreviewTerminalForWebTap, unregisterPreviewTerminalForWebTap } = await import('../web-terminal/preview-tap-registry.js');
  const terminalId = newDesktopPaneId();
  const env = desktopPaneSpawnEnv(terminalId);
  const pt: InstanceType<typeof PreviewTerminal> = new PreviewTerminal({
    cols: 120, rows: 32, cwd: opts.cwd, termName: 'xterm-256color', useRegistry: true,
    ...(env ? { env } : {}), ...(opts.shell ? { shell: opts.shell.path, shellArgs: opts.shell.args } : {}),
    onExit: () => { try { unregisterPreviewTerminalForWebTap(pt); } catch { /* best effort */ } },
  });
  pt.start();
  registerPreviewTerminalForWebTap(pt, OVERVIEW_SESSION, terminalId, { terminalOutput: async () => true });
  if (opts.command) pt.write(`${opts.command}\r`);
  return terminalId;
}

/** A pane without a project starts in the person's home folder. */
export const defaultPaneFolder = (): string => homedir();
