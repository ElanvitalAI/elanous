import { setTimeout as delay } from 'node:timers/promises';
import canvas from '../../../../graphs/policies/atelier-canvas.yaml';
import { isLoopbackHost } from '../../../../src/nexus/api/connect-info.js';
import { readLocalNexusToken } from '../../../../src/nexus/local-endpoint.js';
import { daemonBaseUrl, probeDaemon } from '../daemon-probe.js';
import { weaveToRunCanvas } from './canvas-weave.js';

export const elanousPolicy = canvas.elanous_run as {
  enabled: boolean; probe_timeout_ms: number; poll_ms: number; run_timeout_ms: number; route: string;
};
type Policy = typeof elanousPolicy;
type Reason = 'absent' | 'refused' | 'dropped' | 'timeout';
export interface RemoteCard {
  id: string;
  state: 'running' | 'done' | 'failed' | 'stopped' | 'interrupted';
  output?: Record<string, unknown>;
  reason?: string;
}
interface Connection {
  policy?: Policy;
  locate?: () => Promise<string | null>;
  readCredential?: () => string | undefined;
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
}
interface Run {
  yaml: string;
  input: Record<string, unknown>;
  locale: 'ko' | 'en';
  signal?: AbortSignal;
  onCard?: (id: string, card: RemoteCard) => void;
}
const ms = (value: number, max: number) => Math.min(max, Math.max(1, Math.trunc(value) || 1));

export async function findElanous(policy: Policy = elanousPolicy, deps: Connection = {}): Promise<
  { baseUrl: string; credential: string | undefined } | { absent: true; reason: Reason }
> {
  const absent = { absent: true, reason: 'absent' } as const;
  if (!policy.enabled) return absent;
  const timeoutMs = ms(policy.probe_timeout_ms, elanousPolicy.probe_timeout_ms);
  const timer = new AbortController();
  try {
    return await Promise.race([
      delay(timeoutMs, { absent: true, reason: 'timeout' } as const, { signal: timer.signal }),
      (async () => {
        const baseUrl = await (deps.locate ?? daemonBaseUrl)();
        const host = baseUrl ? new URL(baseUrl).hostname.replace(/^\[|\]$/g, '') : '';
        if (!baseUrl || !isLoopbackHost(host) || timer.signal.aborted) return absent;
        const health = await probeDaemon({ baseUrl, timeoutMs, fetchImpl: deps.fetchImpl });
        if (health.state !== 'up' || timer.signal.aborted) return absent;
        return { baseUrl, credential: (deps.readCredential ?? readLocalNexusToken)() };
      })(),
    ]);
  } catch { return absent; }
  finally { timer.abort(); }
}

export async function runViaElanous({ yaml, input, locale, signal, onCard }: Run, deps: Connection = {}): Promise<
  { done: boolean } | { fallback: { fromCard: string; reason: Reason } }
> {
  const model = weaveToRunCanvas(yaml);
  if ('refused' in model) throw Error(model.refused);
  const ids = model.cards.slice(1).map(card => card.id);
  const last = new Map<string, RemoteCard>();
  function fallback(reason: Reason) {
    const fromCard = ids.find(id => last.get(id)?.state !== 'done');
    return fromCard ? { fallback: { fromCard, reason } } : { done: true };
  }
  const policy = deps.policy ?? elanousPolicy;
  const found = await findElanous(policy, deps);
  if (signal?.aborted) return { done: false };
  if ('absent' in found) return fallback(found.reason);
  const headers = new Headers({ 'content-type': 'application/json' });
  if (found.credential) headers.set('authorization', 'Bearer ' + found.credential);
  const send = deps.fetchImpl ?? fetch;
  const deadline = AbortSignal.timeout(ms(policy.run_timeout_ms, elanousPolicy.run_timeout_ms));
  const active = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const path = found.baseUrl + elanousPolicy.route;
  let url: string | undefined;
  let finished = false;
  try {
    const start = await send(path, { method: 'POST', headers, redirect: 'error', signal: active,
      body: JSON.stringify({ yaml, input, locale }) });
    if (start.status !== 201) return fallback('refused');
    const { runId } = await start.json() as { runId: string };
    if (!runId) return fallback('refused');
    url = path + '/' + encodeURIComponent(runId);
    for (;;) {
      active.throwIfAborted();
      const response = await send(url, { method: 'GET', headers, signal: active, redirect: 'error' });
      if (!response.ok) return fallback(response.status === 403 || response.status === 401 ? 'refused' : 'dropped');
      const snapshot = await response.json() as { cards: RemoteCard[]; done: boolean; interrupted?: boolean };
      for (const card of snapshot.cards) {
        active.throwIfAborted();
        if (last.get(card.id)?.state === card.state) continue;
        last.set(card.id, card);
        onCard?.(card.id, card);
      }
      if (snapshot.done) {
        finished = true;
        return snapshot.interrupted ? fallback('dropped') : { done: true };
      }
      await delay(ms(policy.poll_ms, elanousPolicy.run_timeout_ms), undefined, { signal: active });
    }
  } catch {
    if (signal?.aborted) return { done: false };
    return fallback(deadline.aborted ? 'timeout' : 'dropped');
  } finally {
    if (url && !finished) {
      await send(url, { method: 'DELETE', headers, redirect: 'error',
        signal: AbortSignal.timeout(ms(policy.probe_timeout_ms, elanousPolicy.probe_timeout_ms)) }).catch(() => {});
    }
  }
}
