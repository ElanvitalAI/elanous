import { spawnSync } from "node:child_process";

export type NexusPortProbeVerdict = "occupied" | "available";
/** Injectable pre-bind probe. Failures and timeouts fail-open as available.
 *  The scan stays synchronous, so probes must return a verdict directly. */
export type NexusPortProbe = (port: number) => NexusPortProbeVerdict;

export function nexusPortProbeUrl(port: number): string {
  return `http://127.0.0.1:${port}/v1/health`;
}

export function readProbeVerdict(result: unknown): NexusPortProbeVerdict {
  return result === "occupied" ? "occupied" : "available";
}

/** Default occupancy probe used by `startNexusHttpServer`: a short-timeout
 *  GET of `/v1/health` on loopback. Any HTTP response means occupied —
 *  including 3xx. `redirect: 'manual'` judges the first hop so an
 *  unreachable Location cannot flip the verdict to available, and the
 *  local probe cannot follow off-box. Network errors and timeouts are
 *  available.
 *
 *  Runs in a subprocess so a peer daemon's event loop can answer while this
 *  scan stays synchronous. Same-process occupants cannot reply while the
 *  thread is blocked — that is not the production collision (two PIDs). */
export function probeLoopbackHealth(port: number, timeout: number): NexusPortProbeVerdict {
  const url = JSON.stringify(nexusPortProbeUrl(port));
  try {
    const result = spawnSync(
      process.execPath,
      [
        "-e",
        `await fetch(${url}, { signal: AbortSignal.timeout(${timeout}), redirect: 'manual' }); process.stdout.write('occupied');`,
      ],
      { encoding: "utf8", timeout: timeout + 500 },
    );
    return (result.stdout ?? "").trim() === "occupied"
      ? "occupied"
      : "available";
  } catch {
    return "available";
  }
}

export function isPortBusy(err: unknown): boolean {
  if (!err) return false;
  // Bun.serve errors expose `.code === 'EADDRINUSE'` (Node-compatible)
  // alongside an SDK-side `.errno`. Fall back to message-string match
  // for runtimes that only stringify.
  const e = err as { code?: string; errno?: number; message?: string };
  if (e.code === "EADDRINUSE") return true;
  if (e.errno === -48 || e.errno === -98) return true; // darwin / linux
  const msg = e.message ?? String(err);
  return /EADDRINUSE|address already in use/i.test(msg);
}
