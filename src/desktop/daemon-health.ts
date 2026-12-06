export type DaemonProbeResult =
  | { state: 'up'; version: string }
  | { state: 'down' | 'not-elanous' };

export interface ProbeDaemonOptions {
  baseUrl: string;
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
  timeoutMs?: number;
}

/** An HTTP response is not proof of identity: only the Nexus health document is. */
export async function probeDaemon({ baseUrl, fetchImpl = fetch, timeoutMs = 2_000 }: ProbeDaemonOptions): Promise<DaemonProbeResult> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      (async (): Promise<DaemonProbeResult> => {
        const response = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/v1/health`, {
          method: 'GET',
          signal: controller.signal,
        });
        if (!response.ok) return { state: 'not-elanous' };
        let body: unknown;
        try {
          body = await response.json();
        } catch {
          return { state: 'not-elanous' };
        }
        if (body && typeof body === 'object' && 'ok' in body && body.ok === true
          && 'nexusVersion' in body && typeof body.nexusVersion === 'string' && body.nexusVersion.trim()) {
          return { state: 'up', version: body.nexusVersion };
        }
        return { state: 'not-elanous' };
      })(),
      new Promise<DaemonProbeResult>((resolve) => {
        timer = setTimeout(() => {
          controller.abort();
          resolve({ state: 'down' });
        }, Math.min(Math.max(timeoutMs, 0), 2_000));
      }),
    ]);
    return result;
  } catch {
    return { state: 'down' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
