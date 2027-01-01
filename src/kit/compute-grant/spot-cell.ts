import { createSpotSubagentPort, type SpotSubagentRuntime } from './spot-subagent-live.js';
import { deviceIdentity } from './worker-device.js';
import { workerCapabilities } from './worker-local.js';
import { browserCapabilities } from './browser-member.js';
import { subagentCapacity, type SpotSubagentPort } from './spot-subagent.js';
import { bootstrapPolicy, validateLeases, type RuntimeLease } from './spot-bootstrap.js';
import { activateSpotLeases, spotRuntimeReady } from './spot-bootstrap-runtime.js';
import { createSpotHeal } from './spot-heal.js';
// Runs under the unprivileged golden-image user. Root supplies identity on stdin. The seat stays in memory.
import { readFileSync } from 'node:fs';
import { loadavg, availableParallelism } from 'node:os';
import { join } from 'node:path';
import { remoteSubagentHost, type RemoteSubagentPlacement } from './spot-subagent-host.js';
import { pullLoop } from './spot-loop.js';
import { sha256 } from './policy.js';
import { elanousStateRoot } from '../../autopilot/state-paths.js';

class Refused extends Error {}

const NOTICE_LOOK_MS = 1000; // not-policy: the watch on this machine asks its cloud once a second too
const readNotice = () => { try { return JSON.parse(readFileSync(join(elanousStateRoot(), 'spot', 'notice.json'), 'utf8')); } catch { return undefined; } };
/** The time until the next beat, cut short by a notice: with 30 s between two beats HQ heard of a reclaim up to 30 s late. */
export async function untilNotice(ms: number, read: () => unknown = readNotice): Promise<void> {
  for (const due = Date.now() + ms; Date.now() < due && !read();) await Bun.sleep(Math.min(NOTICE_LOOK_MS, due - Date.now()));  // wait-reason: a notice is looked for once a second
}
/** A beat that did not arrive is sent again soon. Waiting a whole beat (30 s) let a line cut of 60 s use up the 90 s in which a job stays this machine's. */
const BEAT_AGAIN_MS = 5000;  // not-policy: the retry step inside one policy beat
export async function runSpotHeartbeat(base: string, nonceUrl: string,
  send: (url: string, init: RequestInit) => Promise<Response> = fetch,
  local: { heal?: ReturnType<typeof createSpotHeal>; sleep?: (ms: number) => Promise<unknown>;
    now?: () => number; notice?: () => unknown; subagent?: SpotSubagentPort; subagentRuntime?: SpotSubagentRuntime;
    subagents?: RemoteSubagentPlacement; deviceHost?: string; turnkey?: boolean; runtime?: { activate: typeof activateSpotLeases; ready: typeof spotRuntimeReady }; readyDeadline?: number } = {}) {
  const turnkey = local.turnkey ?? false;
  const runtime = local.runtime ?? { activate: activateSpotLeases, ready: spotRuntimeReady };
  let readyDeadline = local.readyDeadline;
  if (!/^https:\/\/[a-z0-9.-]+(?::\d{1,5})?$/.test(base) || nonceUrl !== base + '/v1/spot/nonce') throw Error('Invalid relay URL');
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
  const device = local.deviceHost ? deviceIdentity() : undefined;
  const { document, pkcs7 } = device ? { document: '', pkcs7: '' } : process.env.SPOT_ID_STDIN === '1'
    ? JSON.parse(readFileSync(0, 'utf8')) : await fromMetadata();
  const post = async (url: string, body: object, token?: string) => {
    // W77 supplies the capability vector on device heartbeats. Re-probe on every beat.
    if (process.platform === 'win32' && 'capabilities' in body && Array.isArray(body.capabilities)) {
      body.capabilities = await browserCapabilities(process.platform, body.capabilities);
    }
    const r = await send(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
      body: JSON.stringify(body) });
    if (r.status === 401 || r.status === 403) throw new Refused('Spot authorization refused');
    if (!r.ok) throw Error('Relay refused spot request (' + r.status + ')');
    return await r.json() as { nonce: string; token: string; heartbeatMs: number; expires: number; documentHash?: string };
  };
  const { nonce } = await post(nonceUrl, {});
  const seat = await post(base + '/v1/spot/hello', device ? device.hello(local.deviceHost!, nonce) : { document, pkcs7, nonce });
  let release = () => {}, credentialExpiry = Infinity;
  if (turnkey) {
    const p = bootstrapPolicy();
    readyDeadline ??= Date.now() + p.readyMs;
    let step = 'leases';
    try {
      const response = await post(base + '/v1/spot/credentials', {}, seat.token) as unknown as RuntimeLease[];
      const until = Math.min(seat.expires, Date.now() + p.leaseMs);
      const leases = validateLeases(response, Date.now(), until);
      credentialExpiry = Math.min(...leases.map(l => l.expires));
      release = runtime.activate(leases, until);
      step = 'readiness';
      runtime.ready();
      if (!Number.isFinite(readyDeadline) || Date.now() >= Math.min(readyDeadline, credentialExpiry)) { step = 'deadline'; throw Error('Bootstrap deadline'); }
    } catch {
      release();
      await post(base + '/v1/spot/notice', { step }, seat.token).catch(() => {});
      throw Error('Spot bootstrap refused: ' + step);
    }
  }
  const beat = { instanceId: local.deviceHost ?? JSON.parse(document).instanceId, documentHash: seat.documentHash ?? sha256(document) };
  const heal = local.heal ?? createSpotHeal();
  const now = local.now ?? Date.now;
  let leaseRed = false;
  const subagent = local.subagent ?? createSpotSubagentPort(local.subagentRuntime);
  const jobs = local.subagents ? remoteSubagentHost(base, seat.token, send, { ...local.subagents, subagent: local.subagents.subagent ?? subagent }) : pullLoop(base, seat.token, send, undefined, subagent);
  try { while (!jobs.retired() && now() < Math.min(seat.expires, credentialExpiry)) {
    let notice, wait = seat.heartbeatMs;
    if (local.notice) notice = local.notice();
    else notice = readNotice();
    try {
      const health = notice ? 'GREEN' : heal.probe(!!jobs.ticket());
      // A going-away notice drains before the heartbeat (preemption fast path); otherwise the pull follows it.
      if (notice) await jobs.tick(notice, true);
      const count = heal.rows.length;
      const result = await post(base + '/v1/spot/heartbeat', { ...beat, capabilities: workerCapabilities(), ...jobs.ticket(), subagent: subagentCapacity(health === 'GREEN' ? subagent : undefined, local.subagents ? false : !!jobs.ticket(), !!notice), notice: notice ?? (health === 'retire' ? { reason: 'local-heal-exhausted' } : undefined), heal: heal.rows, load: loadavg()[0] / availableParallelism() }, seat.token);
      heal.ack(count);
      if (leaseRed) { heal.lease('GREEN'); leaseRed = false; }
      seat.expires = result.expires;
      if (health === 'retire') return;
      if (!notice) await jobs.tick(notice, health === 'GREEN');
    } catch (error) {
      if (error instanceof Refused) { heal.lease('retire'); throw error; }
      if (!leaseRed) { heal.lease('RED'); leaseRed = true; }
      wait = Math.min(wait, BEAT_AGAIN_MS);
      process.stderr.write('Heartbeat unavailable, retrying within the seat lease.\n');
    }
    await (local.sleep ?? (notice ? Bun.sleep : untilNotice))(Math.max(0, Math.min(wait, credentialExpiry - now())));  // wait-reason: the next beat is due then
  }
    heal.lease('retire');
  } finally { jobs.close(); release();
    if (turnkey) await post(base + '/v1/spot/notice', { step: 'deadline' }, seat.token).catch(() => {});
  }
}
