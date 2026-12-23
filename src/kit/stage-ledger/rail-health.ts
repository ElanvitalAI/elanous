import { resolveDaemonEndpoint } from '../../nexus/daemon-endpoint.js';
import { DEFAULT_NEXUS_HTTP_PORT } from '../../nexus/default-port.js';
import type { RailPolicy } from './rail.js';

export interface RailProbePorts {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  request: (url: string, signal: AbortSignal) => Promise<Response>;
  endpoint: () => string | undefined;
}

/** A stale daemon can answer while the service manager is still restarting.
 * Bound both the response body and the last sleep to the remaining window. */
export async function probeRailBoot(sha: string, boot: RailPolicy['boot'], ports: RailProbePorts = {
  now: () => performance.now(),
  sleep: ms => Bun.sleep(ms),
  request: (url, signal) => fetch(url, { signal, redirect: 'error' }),
  endpoint: () => resolveDaemonEndpoint()?.healthUrl,
}) {
  const expected = sha.toLowerCase().slice(0, 9);
  let nexusVersion: string | null = null;
  const deadline = ports.now() + boot.windowMs;
  const remaining = () => Math.max(0, Math.ceil(deadline - ports.now()));
  while (remaining()) {
    try {
      const url = ports.endpoint() ?? `http://127.0.0.1:${DEFAULT_NEXUS_HTTP_PORT}/v1/health`;
      const response = await ports.request(url, AbortSignal.timeout(Math.min(remaining(), boot.pollMs)));
      if (response.ok) {
        const body = await response.json() as { ok?: boolean; daemonSha?: string; nexusVersion?: unknown };
        nexusVersion = typeof body.nexusVersion === 'string' && body.nexusVersion.trim() && body.nexusVersion !== 'unknown'
          ? body.nexusVersion : null;
        // nexus/api/health captures a nine-character revision at boot.
        if (remaining() && body.ok === true && typeof body.daemonSha === 'string'
          && /^[a-f0-9]{9}$/.test(expected) && body.daemonSha.toLowerCase() === expected)
          return { ok: true, daemonSha: body.daemonSha, nexusVersion };
      } else await response.body?.cancel();
    } catch { /* not listening yet, or a partial reply during restart */ }
    await ports.sleep(Math.min(remaining(), boot.pollMs));
  }
  return { ok: false, reason: 'rail boot health deadline exceeded', nexusVersion };
}
