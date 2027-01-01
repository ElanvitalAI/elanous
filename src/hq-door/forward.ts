// HQ-OUTSIDE — one request of the door to the headquarters' service and its answer back. Only a few named headers travel either way: no cookie, no
// origin, no address of a visitor goes in; no cookie, no redirect and no permission for another site comes out.
import { createHash } from 'node:crypto';
import limits from '../../graphs/policies/hq-door.yaml';
import { debug } from '../debug/log.js';
import { outsideLimits, type OutsideRule } from './outside.js';

const IN = ['content-type', 'accept', 'accept-language', 'last-event-id', 'if-none-match', 'range'];
const OUT = ['content-type', 'content-disposition', 'content-range', 'accept-ranges', 'etag', 'retry-after'];
const say = (reason: string, status: number): Response => Response.json({ ok: false, reason }, { status, headers: { 'cache-control': 'no-store' } });

/** What a finger says yes to: this method, this address, this very body. The page makes the same sum before it asks. */
export const requestSum = (method: string, url: URL, body: Uint8Array): string => createHash('sha256').update(`${method}\n${url.pathname}${url.search}\n`).update(body).digest('hex');

/** Null when it is larger than `most`; it never holds more than that. */
async function bodyOf(req: Request, most: number): Promise<Uint8Array | null> {
  if (Number(req.headers.get('content-length') ?? 0) > most) return null;
  const pieces: Uint8Array[] = [];
  let size = 0;
  for await (const piece of (req.body ?? []) as AsyncIterable<Uint8Array>) { size += piece.byteLength; if (size > most) return null; pieces.push(piece); }
  return new Uint8Array(Buffer.concat(pieces));
}

export type Outside = (req: Request, url: URL, rule: OutsideRule, stands: () => boolean, yes: (what: string) => boolean) => Promise<Response>;
export function createOutside(service: (req: Request) => Promise<Response>): Outside {
  let underWay = 0;
  // `stands`: may this answer still run to this browser? If not, it is cut within `look_ms`.
  return async (req, url, rule, stands, yes) => {
    if (underWay >= outsideLimits.underWayMost) return say('busy', 429);
    underWay += 1;
    const stop = new AbortController();
    let over = false, look: ReturnType<typeof setInterval> | undefined;
    const end = (): void => { if (over) return; over = true; underWay -= 1; clearInterval(look); stop.abort(); };
    try {
      const body = req.method === 'GET' ? new Uint8Array() : await bodyOf(req, rule.file ? outsideLimits.fileBytes : outsideLimits.bodyBytes);
      if (!body) { end(); return say('too-large', 413); }
      if (rule.yes && !yes(requestSum(req.method, url, body))) { end(); return say('ask-finger', 403); }
      const headers = new Headers();
      for (const name of IN) { const value = req.headers.get(name); if (value) headers.set(name, value); }
      const answer = await service(new Request(`http://hq.invalid${url.pathname}${url.search}`, { method: req.method, headers, ...(req.method === 'GET' ? {} : { body: body as BodyInit }), signal: stop.signal, redirect: 'manual' }));
      if (answer.status >= 300 && answer.status < 400 && answer.status !== 304) { end(); return say('not-here', 502); }
      const back = new Headers({ 'cache-control': 'no-store' });
      for (const name of OUT) { const value = answer.headers.get(name); if (value) back.set(name, value); }
      if (!answer.body) { end(); return new Response(null, { status: answer.status, headers: back }); }
      const from = answer.body.getReader();
      // wait-reason: a session that was ended, or has run out, takes its running answers with it
      look = setInterval(() => { if (!stands()) { debug.log('hq-door', 'answer-cut', {}); end(); } }, limits.look_ms);
      const through = new ReadableStream<Uint8Array>({
        async pull(to) {
          try { const { done, value } = await from.read(); if (over || done) { end(); to.close(); } else to.enqueue(value); } catch { end(); try { to.close(); } catch { /* closed already */ } }
        },
        cancel() { end(); },
      });
      return new Response(through, { status: answer.status, headers: back });
    } catch (error) {
      const cut = over; end();
      debug.log('hq-door', 'service-silent', { error: error instanceof Error ? error.name : 'unknown', cut }, { level: 'warn' });
      return say('server', 502);
    }
  };
}
