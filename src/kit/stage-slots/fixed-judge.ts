// GUARDIAN borrows registered pads only. No launch, budget change or signing port.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { writeHost } from '../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../resource-ledger/resource-ledger.js';
import { resourceFacts } from '../resource-facts/facts.js';
import { workerMarket } from '../resource-facts/spot-fact.js';
import { capabilityView } from '../host-readiness/capability.js';
import { opsNumber } from '../ops-values/reader.js';
import { MINUTE_MS as minute } from '../kpi/index.js';
import { loadPipelineCheckPolicy } from '../pipeline-check/index.js';
import { fileDeskStore } from '../gate-desk/index.js';
import { deskRoot } from '../gate-desk/paths.js';
import type { Ledger } from '../fleet-conductor/graph-nodes.js';

const pad = 'role:mission-pad', body = 'role:judge-body', park = 'role:judge-park';
type Idle = { at: number; since: Record<string, number> };

function wave(dir: string) {
  try {
    const { goals, batches }: Ledger = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'));
    if (!goals || typeof goals !== 'object' || !batches || typeof batches !== 'object' || Array.isArray(goals) || Array.isArray(batches)) return;
    const recent = new Map<string, number>();
    for (const b of Object.values(batches)) {
      const at = Date.parse(b.at);
      if (Number.isFinite(at)) recent.set(b.host, Math.max(recent.get(b.host) ?? 0, at));
    }
    return {
      recent,
      queued: Object.values(goals).some(g => g.route !== 'human' && g.status === 'verified' && !g.askRunId),
      active: new Set(Object.values(batches).filter(b => b.state === 'placed').map(b => b.host)),
    };
  } catch { return; } // Missing evidence is never idle time.
}

export function reconcileFixedJudges(root: string, now: number, judge: { signalAgeMin?: number; requestedCap?: number; localRoom?: number } | undefined, maxAgeMin: number) {
  const desk = fileDeskStore(deskRoot(root));
  return desk.withLock('dispatch-pass', () => {
    const ledgerPath = resourceLedgerPath(root);
    const hosts = resourceFacts({ fresh: true, ledgerPath, now: new Date(now) }).hosts
      .filter(f => !f.hq && workerMarket(f) === 'fixed' && f.tags?.some(t => t === pad || t === body))
      .sort((a, b) => Number(b.tags!.includes(body)) - Number(a.tags!.includes(body)) || a.priority - b.priority);
    const dir = join(root, 'loop-agents', 'guardian');
    const path = join(dir, 'fixed-judge.json');
    if (!hosts.length && !existsSync(path)) return [];
    const conductor = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    const missions = wave(conductor);
    const busy = new Set(desk.open().filter(j => j.status === 'running').map(j => j.host));
    const window = opsNumber('fixed-judge.yaml#idle_min', root) * minute;
    let previous: Idle | undefined;
    try { previous = JSON.parse(readFileSync(path, 'utf8')); } catch { /* start a new observation */ }
    const next: Idle = { at: now, since: Object.create(null) };
    const actions: string[] = [];
    let want = judge && 'signalAgeMin' in judge && typeof judge.signalAgeMin === 'number'
      && judge.signalAgeMin >= 0 && judge.signalAgeMin <= maxAgeMin
      && 'requestedCap' in judge && typeof judge.requestedCap === 'number' && typeof judge.localRoom === 'number'
      ? Math.max(0, judge.requestedCap - judge.localRoom) : 0;
    for (const f of hosts) {
      const host = f.host, tags = f.tags!, borrowed = tags.includes(body);
      const idle = missions && !missions.queued && !missions.active.has(host);
      const since = previous?.since?.[host];
      if (idle) next.since[host] = previous && previous.at <= now && now - previous.at <= maxAgeMin * minute
        && typeof since === 'number' && since <= previous.at
        && (missions.recent.get(host) ?? 0) <= since ? since : now;
      const change = (addTags: string[], removeTags: string[], reason: string) => {
        const result = writeHost({ op: 'tag', host, by: 'GUARDIAN', reason, addTags, removeTags },
          { ledgerPath, now: new Date(now), guard: row => !!row?.registered && row.state === 'active'
            && row.tags.includes(borrowed ? body : pad) && row.tags.includes(park) === tags.includes(park)
            && row.registryHealthRevision === f.registryHealthRevision });
        actions.push(host + ' ' + reason + ' ' + result.result + ' ' + result.why);
        return result.result === 'applied';
      };
      const needed = idle && want > 0 && f.paidApproved && !tags.includes(park);
      if (!borrowed && (!needed || now - next.since[host]! < window || busy.has(host))) continue;
      const green = capabilityView(f, now).bundles.includes('B-REVIEW');
      if (needed && !green) {
        const { requestFleetHeal } = require('../failure-inbox/index.js') as typeof import('../failure-inbox/index.js');
        const id = requestFleetHeal(root, now, host + ' B-REVIEW probes unavailable', JSON.stringify(f.readiness ?? null));
        actions.push(host + ' HEAL ' + id);
      }
      if (needed && green) {
        if (borrowed) { want--; continue; }
        const { withIdleConductor } = require('../fleet-conductor/graph-nodes.js') as typeof import('../fleet-conductor/graph-nodes.js');
        if (withIdleConductor(conductor, randomUUID(), new Date(now), () => {
          const current = wave(conductor);
          if (!current || current.queued || current.active.has(host) || (current.recent.get(host) ?? 0) > next.since[host]!) {
            delete next.since[host];
            return false;
          }
          return change([body], [pad], 'REVIEW demand ' + want + ', B-REVIEW passed, idle since ' + next.since[host]);
        })) want--;
      } else if (borrowed) {
        if (busy.has(host)) {
          if (!tags.includes(park)) change([park], [], 'Park judge body until receipt');
        } else change([pad], [park, body], 'Judge body drained, restore mission pad');
      }
    }
    mkdirSync(dir, { recursive: true });
    writeFileSync(path + '.tmp', JSON.stringify(next));
    renameSync(path + '.tmp', path);
    return actions;
  });
}
