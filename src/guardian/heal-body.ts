import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveDeskStore } from '../kit/gate-desk/live.js';
import { liveSsh, type SshPort } from '../kit/host-readiness/live.js';
import { msgStoreMail } from '../kit/incident/live.js';
import { seatStateRoot } from '../loop-agent/bodies/run-lifecycle-shared.js';
import { loadLeasesStrict, resRoot } from '../res-graphs/burst.js';

type Sample = { key: string; cpu: number; sent: boolean; owner?: string };
type Body = { at: number; pins: Record<string, number>; idleCpuShare: number; effectiveFreeCores: number };
export type Bodies = Record<string, Body>;
type Policy = { pinned_hours: number; pinned_cpu: number; interval_min: number; pane_timeout_ms: number };

export function busyHosts(root: string) {
  const leases = loadLeasesStrict(resRoot(seatStateRoot()));
  return new Set([...leases.filter(l => !['failed', 'stopped'].includes(l.state)).map(l => l.host),
    ...liveDeskStore(root).open().filter(j => j.status === 'running').map(j => j.host)]);
}

export async function hygiene(host: string, root: string, now: number, policy: Policy, last: Body | undefined,
  busy: () => boolean, ssh: SshPort = liveSsh, notify = msgStoreMail('HEAL').accept, idlePids: number[] = []): Promise<Body> {
  const previous = last && now >= last.at && now - last.at <= 2 * policy.interval_min * 60000 ? last.pins : {};
  const script = readFileSync(join(import.meta.dir, 'heal-body.py'), 'utf8');
  const sample = async (reap: string[]) => {
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(host) || reap.some(k => !/^\d+\/[a-f0-9]{64}$/.test(k))) throw Error('Invalid worker or PID identity');
    const r = await ssh(host, `python3 - '${JSON.stringify({ cpu: policy.pinned_cpu, reap, idlePids: idlePids.filter(Number.isSafeInteger) })}' <<'PY'\n${script}\nPY`, policy.pane_timeout_ms);
    if (r.status !== 0) throw Error('Body probe failed: ' + (r.stderr || 'unknown worker state'));
    return JSON.parse(r.stdout) as { cores: number; idle: number; freeCores: number; samples: Sample[] };
  };
  const { cores, idle, freeCores, samples } = await sample([]);
  if (!(cores > 0 && idle >= 0 && Number.isFinite(freeCores) && freeCores >= 0 && freeCores <= cores)) throw Error('Missing core counters');
  const pins: Record<string, number> = {};
  const log = (action: string, s: Sample) => appendFileSync(join(root, 'host-registry', 'heal.jsonl'),
    JSON.stringify({ at: now, by: 'HEAL', host, action, ...s }) + '\n');
  const reap: string[] = [];
  for (const s of samples) {
    const since = pins[s.key] = previous[s.key] ?? now;
    if (now - since < policy.pinned_hours * 3600000) continue;
    if (s.owner) {
      notify('pinned:' + host + '/' + s.key, s.owner, `Clean up pinned PID ${s.key.split('/')[0]} on ${host} (${s.cpu}% CPU).`);
      log('producer-cleanup', s);
    } else reap.push(s.key);
  }
  if (reap.length && busy()) reap.splice(0);
  if (reap.length) {
    for (const s of samples) if (reap.includes(s.key)) log('reap-request', s);
    const signalled = (await sample(reap)).samples.filter(s => s.sent);
    for (const s of signalled) log('term-sent', s);
    if (signalled.length) {
      const alive = new Set((await sample([])).samples.map(s => s.key));
      for (const s of signalled) log(alive.has(s.key) ? 'still-pinned' : 'no-longer-pinned', s);
    }
  }
  return { at: now, pins, idleCpuShare: idle / (100 * cores), effectiveFreeCores: freeCores };
}
