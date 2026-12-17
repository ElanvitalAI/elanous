import { join } from 'node:path';
import { writeGraphOrganFile, type GraphOrganFile } from '../../kit/elan-resident/contract.js';
import { openTriggerRegistry, requestFire } from '../../loops/trigger-registry.js';
import { cardsRoot } from '../card.js';
import { agentHome } from '../memory.js';
import { lintAgentDir } from './agent-yaml.js';
import { listedRow } from './listed.js';

/** Observe a delegate's declared KPI, then refire its existing trigger only for a matching brain pick. */
export function observeDelegateRecovery(o: {
  stateRoot: string; agentId: string; now: Date; action: string; selection: unknown;
  picks: readonly { action: string; target: string }[];
}) {
  const selection = o.selection as { agent?: unknown; kpi?: unknown; stale_policy?: unknown } | null;
  if (!selection || typeof selection.agent !== 'string' || !/^[a-z0-9-]+$/u.test(selection.agent)
    || selection.agent === o.agentId || typeof selection.kpi !== 'string' || typeof selection.stale_policy !== 'string') {
    throw new Error(`${o.action}: invalid delegate recovery selection`);
  }
  const agents = cardsRoot();
  const triggersDir = join(agents, '..', 'triggers');
  const source = lintAgentDir(join(agents, o.agentId), { triggersDir }).compiled;
  const target = lintAgentDir(join(agents, selection.agent), { triggersDir }).compiled;
  const staleMin = source?.policies[selection.stale_policy];
  const organ = source?.elan?.contract?.graphOrgans?.[o.action];
  const trigger = target?.wake?.registeredAs;
  if (!organ || !target || !trigger || !(staleMin && staleMin > 0)) {
    throw new Error(`${o.action}: missing graph organ, delegate trigger or staleness policy`);
  }

  const row = listedRow(target, o.stateRoot);
  const kpi = row.kpis.find(k => k.name === selection.kpi);
  const lastTick = Date.parse(row.lastTickAt ?? '');
  const stale = !Number.isFinite(lastTick) || o.now.getTime() - lastTick >= staleMin * 60_000;
  const fact = `${row.address} ${stale ? 'dead (heartbeat stale)' : 'ticking'} · ${selection.kpi}=${kpi?.value ?? '?'}`;
  const selected = o.picks.some(pick => pick.action === o.action && pick.target === row.address);
  const eligible = stale && kpi?.ok === false && row.level === 'live';
  const choices = eligible ? [{ action: o.action, target: row.address, why: `${fact} · refire the registered tick to process waiting work` }] : [];
  let line = fact;
  let queued = false;
  if (eligible && selected) {
    try {
      const db = openTriggerRegistry(o.stateRoot);
      try {
        const receipt = requestFire(db, trigger, o.now, `${o.agentId} ${o.action}: ${fact}`);
        queued = receipt !== null;
        line = receipt ? `${trigger}: tick queued for ${receipt.window}` : `${trigger}: registry declined or already queued`;
      } finally { db.close(); }
    } catch (error) {
      line = `${trigger}: ${error instanceof Error ? error.message : String(error)}`;
    }
  } else if (selected) {
    line = `Refire no longer eligible · ${fact} · level=${row.level}`;
  }

  const receipt: GraphOrganFile = {
    at: o.now.toISOString(), graph: organ.graph, facts: [fact], choices,
    acted: queued ? [{ target: row.address, ok: true, line }] : [],
    declined: queued ? null : line,
    ...(selected ? { pickResults: { [`${o.action}:${row.address}`]: { ok: queued, line } } } : {}),
  };
  writeGraphOrganFile(agentHome(o.stateRoot, o.agentId), organ.file, receipt);
  // ELAN-BRAIN-RESULT-WIRING: `picked` is the only source of the brain pick's outcome · `acted` = the refire was queued this run
  return { summary: receipt, text: line, acted: queued,
    ...(selected ? { picked: { [`${o.action}:${row.address}`]: { ok: queued, line } } } : {}) };
}
