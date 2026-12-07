import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { parseRelayOtpEvent, type ReceivedRelayOtpEvent } from '../browser-shared/otp-relay.js';

interface Limits {
  ttl_ms: number;
  event_bytes: number;
  events_per_member_host: number;
  member_hosts: number;
}

async function readEvent(req: Request, limit: number) {
  if (!req.body || Number(req.headers.get('content-length')) > limit) return null;
  const reader = req.body.getReader();
  const buffer = new Uint8Array(limit);
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (size + chunk.value.byteLength > limit) {
        void reader.cancel().catch(() => {});
        return null;
      }
      buffer.set(chunk.value, size);
      size += chunk.value.byteLength;
    }
    return parseRelayOtpEvent(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size))));
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

export function createBrowserOtpFeed() {
  const limits = parse(readFileSync(new URL('../../graphs/policies/browser-otp-relay.yaml', import.meta.url), 'utf8')) as Limits;
  const { ttl_ms: ttlMs, event_bytes: eventBytes, events_per_member_host: perHost, member_hosts: maxHosts } = limits;
  if (![ttlMs, eventBytes, perHost, maxHosts].every((n) => Number.isSafeInteger(n) && n > 0)) throw new Error('Invalid browser OTP relay limits');
  const feeds = new Map<string, ReceivedRelayOtpEvent[]>();
  function expire() {
    const oldest = Date.now() - ttlMs;
    for (const [key, rows] of feeds) {
      const fresh = rows.filter((event) => event.receivedAt > oldest);
      if (fresh.length) feeds.set(key, fresh);
      else feeds.delete(key);
    }
  }
  const timer = setInterval(expire, ttlMs);
  timer.unref();
  const headers = { 'cache-control': 'no-store' };
  return {
    stop() { clearInterval(timer); feeds.clear(); },
    async handle(req: Request, hostKey: string): Promise<Response> {
      if (req.method === 'GET') {
        const oldest = Date.now() - ttlMs;
        return Response.json((feeds.get(hostKey) ?? []).filter((event) => event.receivedAt > oldest), { headers });
      }
      if (req.method !== 'POST') return new Response(null, { status: 405, headers });
      const event = await readEvent(req, eventBytes);
      if (!event) return new Response(null, { status: 400, headers });
      if (!feeds.has(hostKey) && feeds.size >= maxHosts) {
        expire();
        if (feeds.size >= maxHosts) return new Response(null, { status: 429, headers });
      }
      const rows = feeds.get(hostKey) ?? [];
      feeds.set(hostKey, [...rows, { ...event, receivedAt: Date.now() }].slice(-perHost));
      return new Response(null, { status: 204, headers });
    },
  };
}
