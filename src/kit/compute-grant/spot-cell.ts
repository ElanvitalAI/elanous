import { createSpotHeal } from './spot-heal.js';
// Runs under the unprivileged golden-image user. Root supplies identity on stdin. The seat stays in memory.
import { readFileSync } from 'node:fs';
import { loadavg, availableParallelism } from 'node:os';
import { join } from 'node:path';
import { pullLoop } from './spot-loop.js';
import { sha256 } from './policy.js';
import { elanousStateRoot } from '../../autopilot/state-paths.js';

class Refused extends Error {}

export async function runSpotHeartbeat(base: string, nonceUrl: string,
  send: (url: string, init: RequestInit) => Promise<Response> = fetch,
  local: { heal?: ReturnType<typeof createSpotHeal>; sleep?: (ms: number) => Promise<unknown>;
    now?: () => number; notice?: () => unknown } = {}) {
  if (!/^https:\/\/[a-z0-9.-]+$/.test(base) || nonceUrl !== base + '/v1/spot/nonce') throw Error('Invalid relay URL');
  const imds = 'http://169.254.169.254/latest/';
  const get = async (path: string, init: RequestInit) => {
    const r = await send(imds + path, { ...init, redirect: 'error', signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw Error('Instance identity unavailable');
    return r.text();
  };
  async function fromMetadata() {
    const session = await get('api/token', { method: 'PUT', headers: { 'X-aws-ec2-metadata-token-ttl-seconds': '60' } });
    const identity = (key: string) => get('dynamic/instance-identity/' + key, { headers: { 'X-aws-ec2-metadata-token': session } });
    const document = await identity('document'), pkcs7 = await identity('pkcs7');
    return { document, pkcs7 };
  }
  const { document, pkcs7 } = process.env.SPOT_ID_STDIN === '1'
    ? JSON.parse(readFileSync(0, 'utf8')) : await fromMetadata();
  const post = async (url: string, body: object, token?: string) => {
    const r = await send(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
      body: JSON.stringify(body) });
    if (r.status === 401 || r.status === 403) throw new Refused('Spot authorization refused');
    if (!r.ok) throw Error('Relay refused spot request (' + r.status + ')');
    return await r.json() as { nonce: string; token: string; heartbeatMs: number; expires: number };
  };
  const { nonce } = await post(nonceUrl, {});
  const seat = await post(base + '/v1/spot/hello', { document, pkcs7, nonce });
  const beat = { instanceId: JSON.parse(document).instanceId, documentHash: sha256(document) };
  const heal = local.heal ?? createSpotHeal();
  const now = local.now ?? Date.now;
  let leaseRed = false;
  const jobs = pullLoop(base, seat.token, send);
  try { while (!jobs.retired() && now() < seat.expires) {
    let notice;
    if (local.notice) notice = local.notice();
    else try { notice = JSON.parse(readFileSync(join(elanousStateRoot(), 'spot', 'notice.json'), 'utf8')); } catch { /* no notice */ }
    try {
      const health = notice ? 'GREEN' : heal.probe(!!jobs.ticket());
      // A going-away notice drains before the heartbeat (preemption fast path); otherwise the pull follows it.
      if (notice) await jobs.tick(notice, true);
      const count = heal.rows.length;
      const result = await post(base + '/v1/spot/heartbeat', { ...beat, ...jobs.ticket(), notice: notice ?? (health === 'retire' ? { reason: 'local-heal-exhausted' } : undefined), heal: heal.rows, load: loadavg()[0] / availableParallelism() }, seat.token);
      heal.ack(count);
      if (leaseRed) { heal.lease('GREEN'); leaseRed = false; }
      seat.expires = result.expires;
      if (health === 'retire') return;
      if (!notice) await jobs.tick(notice, health === 'GREEN');
    } catch (error) {
      if (error instanceof Refused) { heal.lease('retire'); throw error; }
      if (!leaseRed) { heal.lease('RED'); leaseRed = true; }
      process.stderr.write('Heartbeat unavailable, retrying within the seat lease.\n');
    }
    await (local.sleep ?? Bun.sleep)(seat.heartbeatMs);
  }
    heal.lease('retire');
  } finally { jobs.close(); }
}
