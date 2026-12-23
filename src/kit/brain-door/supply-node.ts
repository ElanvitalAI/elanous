// kit/brain-door/supply-node — the guardian's brain-supply graph node (`kit:brain-supply` · graphs/ops/brain-supply.yaml).
// In-process (no shell step): the graph runner calls it with an action —
//   probe-local  = sign-in of every brain on the guardian's own host ⊕ one tiny turn for a signed-in ACP brain with no fresh fact
//   probe-hosts  = the same on every world host the guardian probes (resource facts · pulseProbeHosts), over the host-exec kit
//                  (`eln brain probe --json` there — that host's own detection), each row recorded here with that host's name
//   survey       = ask the door for every role of brain-door.yaml on every probed host → which (host, role) has no brain now
// The result feeds the graph's decision (all good → done · some role out → the all-out card / human).
import type { BrainDoor } from './live.js';

export interface SupplyNodeResult { readonly ok: boolean; readonly outcome: 'ok' | 'fail' | 'partial'; readonly result: unknown; readonly error?: string }

export interface SupplyPorts {
  readonly door: BrainDoor;
  readonly host: string;
  /** World hosts the guardian probes (HQ excluded). */
  hosts(): string[];
  probeLocal(ping: boolean): Promise<readonly { provider: string; signedIn: boolean | null; ping: string; detail: string | null; login?: string | null }[]>;
  /** `eln brain probe --json` on a host → its rows, or the transport's reason. */
  probeRemote(host: string, ping: boolean): { rows: readonly { provider: string; signedIn: boolean | null; ping: string; detail: string | null; login?: string | null }[] } | { error: string };
  /** BODY-SIGNIN-PROBE: the survey's result file (the graph's done-when · `{stateRoot}/loop-agents/guardian/brain-supply.json`) · absent = not written */
  writeSurvey?(result: unknown): void;
}

/** Invalid or missing remote output is not an empty successful measurement. */
export function parseRemoteProbe(line: string | undefined): ReturnType<SupplyPorts['probeRemote']> {
  try {
    const j = JSON.parse(line ?? '') as { rows?: unknown } | null;
    if (!j || !Array.isArray(j.rows) || !j.rows.every((row: unknown) => {
      if (!row || typeof row !== 'object') return false;
      const r = row as Record<string, unknown>;
      return typeof r.provider === 'string' && r.provider.length > 0
        && (typeof r.signedIn === 'boolean' || r.signedIn === null)
        && (r.ping === 'ok' || r.ping === 'fail' || r.ping === 'skipped')
        && (typeof r.detail === 'string' || r.detail === null)
        && (r.login === undefined || r.login === null || typeof r.login === 'string');
    })) return { error: 'invalid rows in eln brain probe response' };
    return { rows: j.rows as never };
  } catch { return { error: 'no JSON from eln brain probe' }; }
}

/** BODY-SIGNIN-PROBE (pure): the probe hosts minus the ones the tailnet reports offline (unknown presence keeps its turn). */
export function reachableProbeHosts(hosts: readonly string[], presence: (host: string) => 'online' | 'offline' | 'unknown'): string[] {
  return hosts.filter(h => { try { return presence(h) !== 'offline'; } catch { return true; } });
}

export async function runBrainSupplyNode(action: string, inputs: Readonly<Record<string, unknown>>, ports: SupplyPorts): Promise<SupplyNodeResult> {
  const ping = inputs.ping !== false;
  if (action === 'probe-local') {
    const rows = await ports.probeLocal(ping);
    return { ok: true, outcome: 'ok', result: { host: ports.host, rows } };
  }
  if (action === 'probe-hosts') {
    const out: Record<string, unknown> = {};
    let failed = 0;
    let writeFailed = 0;
    for (const h of ports.hosts().filter(x => x !== ports.host)) {
      let r: ReturnType<SupplyPorts['probeRemote']>;
      try { r = ports.probeRemote(h, ping); }
      catch (error) { r = { error: error instanceof Error ? error.message : String(error) }; }
      if ('error' in r) { out[h] = { error: r.error }; failed += 1; continue; }
      const errors: string[] = [];
      for (const row of r.rows) {
        if (row.signedIn !== null) {
          const error = ports.door.signin(h, row.provider, row.signedIn, 'brain-door.probe-hosts', undefined, row.login);
          if (error) errors.push(error);
        }
        if (row.ping === 'ok') ports.door.report({ host: h, candidate: { id: `probe:${row.provider}`, provider: row.provider }, result: { ok: true }, consumer: 'brain-door.probe-hosts' });
        if (row.ping === 'fail') ports.door.report({ host: h, candidate: { id: `probe:${row.provider}`, provider: row.provider }, result: { ok: false, error: row.detail ?? 'probe failed' }, consumer: 'brain-door.probe-hosts' });
      }
      if (errors.length) { writeFailed += 1; out[h] = { rows: r.rows, error: errors.join('; ') }; }
      else out[h] = { rows: r.rows };
    }
    // An unreachable host is the pulse's to judge; a ledger write failure is distinct from host reachability.
    return { ok: true, outcome: failed || writeFailed ? 'partial' : 'ok', result: { hosts: out, unreachable: failed, ...(writeFailed ? { writeFailed } : {}) } };
  }
  if (action === 'survey') {
    const { policy, errors } = ports.door.policy();
    if (!policy) return { ok: false, outcome: 'fail', result: null, error: `brain-door.yaml: ${errors.join(' · ')}` };
    const hosts = [ports.host, ...ports.hosts().filter(x => x !== ports.host)];
    const out: { host: string; role: string; brain: string | null; why: string }[] = [];
    for (const host of hosts) for (const role of Object.keys(policy.roles)) {
      const c = ports.door.ask({ role, host });
      out.push({ host, role, brain: c.ok ? c.id : null, why: c.ok ? c.why : c.refused.slice(0, 300) });
    }
    const out_ = out.filter(r => !r.brain);
    const suspects = ports.door.alarmPaidSuspects();
    try { ports.writeSurvey?.({ at: new Date().toISOString(), served: out.length - out_.length, unserved: out_.length, out: out_, paidSuspects: suspects }); } catch { /* observation never fails the survey */ }
    // the scalars are what the graph's rule decision reads (`unserved >= 1` → the all-out card)
    return { ok: true, outcome: 'ok', result: { served: out.length - out_.length, unserved: out_.length, rows: out, out: out_ } };
  }
  return { ok: false, outcome: 'fail', result: null, error: `kit:brain-supply unknown action '${action}' (probe-local · probe-hosts · survey)` };
}

/** Live ports: this host's door ⊕ resource facts' probe hosts ⊕ host-exec for the remote probe. */
export function liveSupplyPorts(): SupplyPorts {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const live = require('./live.js') as typeof import('./live.js');
  const door = live.liveBrainDoor();
  return {
    door, host: live.thisHost(),
    hosts() {
      try {
        const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
        const route = require('../resource-facts/route.js') as typeof import('../resource-facts/route.js');
        // BODY-SIGNIN-PROBE: a host the tailnet says is offline is not asked (each would wait remote_timeout_sec · 12-06: 13 retired
        // spot rows) — the next run asks again; the pulse judges availability
        const { liveTailnetPresence } = require('../resource-facts/availability.js') as typeof import('../resource-facts/availability.js');
        return reachableProbeHosts(route.pulseProbeHosts(rf.resourceFacts().hosts), liveTailnetPresence);
      } catch { return []; }
    },
    async probeLocal(ping) {
      const { liveProbePorts, probeHere } = await import('./probe.js');
      const { policy } = door.policy();
      if (!policy) return [];
      return probeHere(door, policy, live.thisHost(), liveProbePorts(), { ping, nowMs: Date.now() });
    },
    writeSurvey(result) {
      const { mkdirSync, writeFileSync, renameSync } = require('node:fs') as typeof import('node:fs');
      const { join } = require('node:path') as typeof import('node:path');
      const dir = join((require('../../instance/resolve.js') as typeof import('../../instance/resolve.js')).effectiveInstanceRoot(), 'loop-agents', 'guardian');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'brain-supply.json.tmp'), JSON.stringify(result)); renameSync(join(dir, 'brain-supply.json.tmp'), join(dir, 'brain-supply.json'));
    },
    probeRemote(host, ping) {
      const { execOnHost } = require('../host-exec/index.js') as typeof import('../host-exec/index.js');
      const sec = door.policy().policy?.remoteProbeTimeoutSec;
      if (!sec) return { error: 'brain-door.yaml probe.remote_timeout_sec missing' };
      const r = execOnHost({ host, command: `eln brain probe --json${ping ? '' : ' --no-ping'}`, kind: 'probe', allowUnroutedHost: true, timeoutMs: sec * 1000 });
      if (r.status !== 'ok') return { error: `${r.status}${r.reason ? `: ${r.reason}` : ''}` };
      const line = r.stdout.trim().split('\n').reverse().find(l => l.startsWith('{'));
      return parseRemoteProbe(line);

    },
  };
  /* eslint-enable @typescript-eslint/no-require-imports */
}
