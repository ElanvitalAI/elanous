// kit/homeostasis/probe-live — the live doors of the off-HQ probe (probe.ts decides). HQ pushes through kit/host-exec; the remote
// judges with its own state root and its own notify door. E5: a failed push while the watched agents are stale → this node cards.
import { hostname } from 'node:os';
import { join } from 'node:path';
import { buildPulse, judgePulse, pickProbeHost, probeCard, type HqPulse } from './probe.js';
import { heartbeatPath, homeoRoot, readJson, writeJsonAtomic, type Heartbeat } from './ledger.js';
import { readKitPolicyRaw, type KitPolicy } from './spec.js';
import { sendCard } from './live.js';

const innerStaleSec = (): number => { try { const v = (readKitPolicyRaw().inner as { stale_after_sec?: unknown } | undefined)?.stale_after_sec; return typeof v === 'number' ? v : 120; } catch { return 120; } };

export interface PushPorts {
  hosts(): import('./probe.js').ProbeHost[];
  heartbeat(id: string): Heartbeat | null;
  push(host: string, dir: string, json: string): { ok: boolean; line: string };
  ensureScheduled(host: string): { ok: boolean; line: string };
  card(key: string, line: string): boolean;
  now(): Date; hq: string;
}

/** Pure-ish push step over ports (scenes inject them). */
export function probePushWith(p: PushPorts, policy: KitPolicy): { ok: boolean; host: string | null; line: string; carded: boolean } {
  const now = p.now();
  const hbs = Object.fromEntries(policy.probe.watch.map(id => [id, p.heartbeat(id)]));
  const pulse = buildPulse(p.hq, now.toISOString(), hbs);
  const host = pickProbeHost(p.hosts(), policy.probe.preferRoles);
  const r = host ? p.push(host, policy.probe.dir, JSON.stringify(pulse)) : { ok: false, line: 'no eligible probe host in world facts' };
  if (r.ok && host) { const s = p.ensureScheduled(host); return { ok: true, host, line: `pushed to ${host} · schedule ${s.ok ? 'ok' : `fail ${s.line}`}`, carded: false }; }
  // E5: the probe is unreachable too — if every watched agent is also down, the node still alive (this one) speaks once
  const v = judgePulse(pulse, now.getTime(), policy.probe.staleAfterMin, innerStaleSec());
  const carded = v.verdict === 'agents-down' ? p.card(`probe-unreachable-and-down:${p.hq}`, probeCard(p.hq, `off-HQ probe ${host ?? '없음'} 도달 불가(${r.line.slice(0, 80)}) · ${v.line}`, 'push-failed')) : false;
  return { ok: false, host, line: `push ${host ?? '-'} failed: ${r.line}${carded ? ' · carded (this node)' : ''}`, carded };
}

export function probePush(stateRoot: string, policy: KitPolicy): { ok: boolean; host: string | null; line: string; carded: boolean } {
  const { resourceFacts } = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
  const { execOnHost } = require('../host-exec/index.js') as typeof import('../host-exec/index.js');
  const marker = (h: string) => join(homeoRoot(stateRoot), 'probe', `scheduled-${h}.json`);
  return probePushWith({
    now: () => new Date(), hq: hostname().split('.')[0]!,
    hosts: () => resourceFacts().hosts.map(h => ({ host: h.host, hq: h.hq, health: h.health, paid: h.paid, paidApproved: h.paidApproved, preemptible: h.preemptible, roles: h.roles, priority: h.priority })),
    heartbeat: id => readJson<Heartbeat>(heartbeatPath(stateRoot, id)),
    push(host, dir, json) {
      const b64 = Buffer.from(json).toString('base64');
      const r = execOnHost({ host, kind: 'exec', allowUnroutedHost: true, command: `d="\${ELANOUS_STATE_DIR:-$HOME/.elanous}/${dir}"; mkdir -p "$d" && printf %s '${b64}' | base64 -d > "$d/hq-pulse.json.tmp" && mv "$d/hq-pulse.json.tmp" "$d/hq-pulse.json" && echo pushed` });
      return { ok: r.status === 'ok' && r.stdout.includes('pushed'), line: r.status === 'ok' ? 'ok' : `${r.status} ${r.stderr.slice(0, 120)}` };
    },
    ensureScheduled(host) {
      if (readJson(marker(host))) return { ok: true, line: 'already' };
      const r = execOnHost({ host, kind: 'exec', allowUnroutedHost: true, command: `elanous schedule list --json 2>/dev/null | grep -q 'homeostasis probe' || elanous schedule create --cron '*/5 * * * *' --command 'elanous loop homeostasis probe'` });
      if (r.status === 'ok') writeJsonAtomic(marker(host), { at: new Date().toISOString() });
      return { ok: r.status === 'ok', line: `${r.status} ${r.stderr.slice(0, 120)}` };
    },
    card: (key, line) => sendCard(stateRoot, key, line, policy.probe.cardRepeatMin, new Date(), 'COS'),
  }, policy);
}

/** Remote side: judge the pushed pulse with this host's own clock and notify door. */
export function probeJudgeLocal(stateRoot: string): { verdict: string; line: string; carded: boolean } {
  const { parseKitPolicy } = require('./spec.js') as typeof import('./spec.js');
  const { policy } = parseKitPolicy(readKitPolicyRaw());
  if (!policy) return { verdict: 'none', line: 'policy unreadable', carded: false };
  const pulse = readJson<HqPulse>(join(stateRoot, policy.probe.dir, 'hq-pulse.json'));
  const v = judgePulse(pulse, Date.now(), policy.probe.staleAfterMin, innerStaleSec());
  const carded = (v.verdict === 'hq-stalled' || v.verdict === 'agents-down') && !!pulse
    ? sendCard(stateRoot, `probe:${v.verdict}:${pulse.hq}`, probeCard(pulse.hq, v.line, v.verdict), policy.probe.cardRepeatMin, new Date(), 'COS') : false;
  return { ...v, carded };
}
