// Keeps the computer from sleeping while guests are here, without changing system power settings.
// macOS uses `caffeinate -i -s -w <pid>`; Windows uses `SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)`.
import { dlopen, FFIType } from 'bun:ffi';
import { spawn, spawnSync } from 'node:child_process';

const ES_CONTINUOUS = 0x8000_0000;
const ES_SYSTEM_REQUIRED = 0x0000_0001;
const BATTERY_PROBE_MS = 1_000; // not-policy: bounded local power-source check

export interface StayAwakeBackend {
  /** Acquire a system-sleep inhibitor for `pid` on `platform`. Returns a release callback, or null if not held. */
  acquire(platform: 'darwin' | 'win32', pid: number, onLost: () => void): (() => void) | null;
}

export interface StayAwakeOptions {
  readonly platform?: NodeJS.Platform;
  readonly pid?: number;
  readonly backend?: StayAwakeBackend;
}

let win32Kernel: {
  SetThreadExecutionState: (flags: number) => number;
  GetSystemPowerStatus: (status: Uint8Array) => number;
} | undefined;

function kernel32() {
  return win32Kernel ??= dlopen('kernel32.dll', {
    SetThreadExecutionState: { args: [FFIType.u32], returns: FFIType.u32 },
    GetSystemPowerStatus: { args: [FFIType.ptr], returns: FFIType.i32 },
  }).symbols;
}

const realBackend: StayAwakeBackend = {
  acquire(platform, pid, onLost) {
    if (platform === 'darwin') {
      try {
        const child = spawn('caffeinate', ['-i', '-s', '-w', String(pid)], { stdio: 'ignore' });
        let active = true;
        const gone = () => { if (!active) return; active = false; onLost(); };
        child.once('error', gone);
        child.once('exit', gone);
        child.unref();
        return () => {
          if (!active) return;
          active = false;
          try { child.kill('SIGTERM'); } catch { /* already gone */ }
        };
      } catch {
        return null;
      }
    }
    try {
      const prev = kernel32().SetThreadExecutionState((ES_CONTINUOUS | ES_SYSTEM_REQUIRED) >>> 0);
      if (!prev) return null;
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        try { kernel32().SetThreadExecutionState(ES_CONTINUOUS >>> 0); } catch { /* best-effort release */ }
      };
    } catch {
      return null;
    }
  },
};

/** Returns true when this computer is known to be running on battery power. */
export function isOnBattery(platform: NodeJS.Platform = process.platform): boolean {
  try {
    if (platform === 'darwin') {
      const res = spawnSync('pmset', ['-g', 'batt'], { encoding: 'utf8', timeout: BATTERY_PROBE_MS });
      return res.status === 0 && /Battery Power/u.test(res.stdout ?? '');
    }
    if (platform === 'win32') {
      const status = new Uint8Array(12);
      const ok = kernel32().GetSystemPowerStatus(status);
      return ok !== 0 && status[0] === 0 && status[1] !== 128;
    }
  } catch { /* unknown power source is not reported as battery */ }
  return false;
}

/** Manages at most one native system-sleep inhibitor for the current process. */
export function createStayAwake(o: StayAwakeOptions = {}) {
  const platform = o.platform ?? process.platform;
  const pid = o.pid ?? process.pid;
  const backend = o.backend ?? realBackend;
  let releaseFn: (() => void) | null = null;
  let exitRegistered = false;

  const onExit = () => { release(); };

  function hold(): void {
    if (releaseFn || (platform !== 'darwin' && platform !== 'win32')) return;
    const acquired = backend.acquire(platform, pid, () => {
      releaseFn = null;
      if (exitRegistered) { process.off('exit', onExit); exitRegistered = false; }
    });
    if (!acquired) return;
    releaseFn = acquired;
    if (!exitRegistered) { process.once('exit', onExit); exitRegistered = true; }
  }

  function release(): void {
    if (exitRegistered) { process.off('exit', onExit); exitRegistered = false; }
    const fn = releaseFn;
    releaseFn = null;
    fn?.();
  }

  return {
    sync(active: boolean): void { if (active) hold(); else release(); },
    release,
    isHolding: (): boolean => releaseFn !== null,
  };
}

export type StayAwake = ReturnType<typeof createStayAwake>;
