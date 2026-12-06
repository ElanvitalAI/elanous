// HOST-CHANGE-RECORD — the CLI door of src/resource-ledger/host-change.ts, mounted twice on the same actions (one code path):
//   eln world host record <host> --state <change> --reason r [--source s] [--at iso]   (alias: eln guardian vm record …)
//   eln world host changes [--host h] [--limit n] [--json]                            change rows ⊕ GUARDIAN's cognition of each
//   eln world host react [--json]                                                      GUARDIAN: react to every pending change now
//   eln guardian vm reconcile [--apply] [--json]                                       = eln world host reconcile (registry ⊕ power)
// On the HQ a record goes straight to the ledger and GUARDIAN reacts in the same call (then the `host.changed` trigger event wakes
// any waiting graph). Elsewhere it is POSTed to the HQ nexus with the machine token (ELANOUS_NEXUS_URL · ELANOUS_NEXUS_MACHINE_TOKEN ·
// the heartbeat door's credential) — never written to the local ledger (one source); unreachable / unconfigured → a local queue
// that the next record (or `record --flush`) sends first.
import type { Command } from 'commander';
import type { HostChangeInput, QueuedChange, Reaction } from './host-change.js';

const changeWriter = (o: { by?: string }): string => o.by ?? process.env.ELANOUS_ACTOR ?? process.env.ELANOUS_TRACK ?? 'OP';

function printReactions(rs: readonly Reaction[]): void {
  for (const x of rs) console.log(`  수호자 인지: ${x.cognition} → 행동: ${x.action} [${x.result}]`);
}

/** Live: is this machine the HQ (or is no HQ declared — a single machine is its own HQ)? */
async function onHq(): Promise<{ on: boolean; hq: string | null; me: string }> {
  const { declaredHqHost } = await import('../hq/declaration.js');
  const { thisHost } = await import('../kit/brain-door/live.js');
  const hq = declaredHqHost(); const me = thisHost();
  return { on: !hq || hq.toLowerCase() === me.toLowerCase(), hq, me };
}

export async function runRecord(host: string | undefined, o: { state?: string; reason?: string; source?: string; at?: string; by?: string; url?: string; machineToken?: string; flush?: boolean; json?: boolean }): Promise<void> {
  const hc = await import('./host-change.js');
  const { elanousStateRoot } = await import('../autopilot/state-paths.js');
  const policy = hc.loadChangePolicy();
  const queuePath = hc.changeQueuePath(elanousStateRoot());
  const where = await onHq();
  const url = (o.url ?? process.env.ELANOUS_NEXUS_URL ?? '').trim(); const token = (o.machineToken ?? process.env.ELANOUS_NEXUS_MACHINE_TOKEN ?? '').trim();
  let entry: QueuedChange | null = null;
  if (!o.flush) {
    if (!host) { console.error('world host record: <host> is required (or --flush)'); process.exitCode = 2; return; }
    if (!hc.isHostChange(o.state)) { console.error(`world host record: --state must be one of ${hc.HOST_CHANGES.join(' · ')}`); process.exitCode = 2; return; }
    if (!o.reason?.trim()) { console.error('world host record: --reason is required'); process.exitCode = 2; return; }
    const input: Omit<HostChangeInput, 'by'> = { host, change: o.state, reason: o.reason, ...(o.source ? { source: o.source } : { source: changeWriter(o) }), ...(o.at ? { observedAt: o.at } : {}) };
    entry = hc.portableChange(input, new Date());
  }
  if (!where.on) {
    // Not the HQ: the HQ's ledger is the only one — send there, or queue for the next connection.
    if (!url || !token) {
      if (entry) { const q = hc.readChangeQueue(queuePath); const { writeFileSync, mkdirSync } = await import('node:fs'); const { dirname } = await import('node:path'); mkdirSync(dirname(queuePath), { recursive: true }); writeFileSync(queuePath, [...q, entry].map(x => JSON.stringify(x)).join('\n') + '\n'); }
      console.log(`queued · this machine (${where.me}) is not the HQ (${where.hq}) and ELANOUS_NEXUS_URL / ELANOUS_NEXUS_MACHINE_TOKEN are not set — ${queuePath} (sent by the next record with them set, or \`record --flush\`)`);
      process.exitCode = 2; return;
    }
    const out = await hc.sendHostChangeRemote(entry, { baseUrl: url, token, queuePath });
    if (o.json) { console.log(JSON.stringify(out)); }
    else if (out.outcome === 'sent') console.log(`${out.result} · ${out.why} (HQ ${where.hq} via ${url})${out.drained.sent || out.drained.kept ? ` · queue sent ${out.drained.sent} · kept ${out.drained.kept}` : ''}`);
    else console.log(`queued · HQ nexus unreachable (${out.reason}) — ${out.queued} waiting in ${queuePath}`);
    process.exitCode = out.outcome === 'sent' ? (out.result === 'refused' ? 3 : 0) : 2;
    return;
  }
  // The HQ: send anything queued here first (a record made while this host was not yet the HQ), then write.
  const queued = hc.readChangeQueue(queuePath);
  const by = changeWriter(o);
  const all = [...queued, ...(entry ? [entry] : [])];
  const done = hc.recordAndReact(all.map(e => ({ ...e, by })), { policy });
  const results = all.map((e, i) => ({ e, plan: done.plans[i]! }));
  const reactions = done.reactions;
  if (queued.length) { const { writeFileSync } = await import('node:fs'); writeFileSync(queuePath, ''); }
  const recorded = results.filter(r => r.plan.result === 'recorded');
  if (recorded.length) {
    try {
      const { appendTriggerEvent, triggerEventLedgerPath } = await import('../loops/trigger-events.js');
      const { effectiveInstanceRoot } = await import('../instance/resolve.js');
      for (const r of recorded) appendTriggerEvent(triggerEventLedgerPath(effectiveInstanceRoot()), policy.wakeTopic, { host: r.e.host, change: r.e.change, key: r.e.key });
    } catch { /* the inline reaction already ran — the event only wakes a waiting graph */ }
  }
  if (o.json) { console.log(JSON.stringify({ results: results.map(r => ({ host: r.e.host, change: r.e.change, result: r.plan.result, why: r.plan.why })), reactions })); }
  else {
    for (const r of results) console.log(`${r.plan.result} · ${r.plan.why}`);
    printReactions(reactions);
  }
  process.exitCode = results.some(r => r.plan.result === 'refused') ? 3 : reactions.some(x => x.result === 'failed') ? 1 : 0;
}

export async function runReconcile(o: { apply?: boolean; json?: boolean }): Promise<void> {
  const hr = await import('./host-registry.js');
  const { spawnSync } = await import('node:child_process'); const { elanousCliArgv } = await import('../instance/cli-bin.js');
  // escalate_to = CROWN: the OP door relays a 대표 review card by Telegram (OPS rule «[OP · 대표 검토 요청]»).
  const escalate = (body: string): boolean => { const [cmd, ...pre] = elanousCliArgv(); const r = spawnSync(cmd!, [...pre, 'msg', 'post', '--from', 'GUARDIAN', '--to', 'OP', '--kind', 'coord', '--body', body], { encoding: 'utf8', timeout: 30_000 }); return !r.error && r.status === 0; };
  const rep = await hr.reconcileClouds({ apply: !!o.apply, escalate });
  if (o.json) { console.log(JSON.stringify(rep)); }
  else {
    console.log(`reconcile · measured ${rep.measured.join(',') || '-'} · unavailable ${rep.unavailable.join(',') || '-'} · drift ${rep.drift.length} · applied ${rep.applied.length} · proposed ${rep.proposed.length}`);
    for (const d of rep.drift) console.log(`  ${d.kind} ${d.host} (${d.provider})${d.safe ? ' [safe]' : ''} — ${d.detail}`);
    if (rep.power) {
      console.log(`power · drift ${rep.power.drift.length} · recorded ${rep.power.recorded.filter(x => x.result === 'recorded').length}${o.apply ? '' : ' (dry · --apply records)'}`);
      for (const d of rep.power.drift) console.log(`  ${d.origin} ${d.host} (${d.provider}) ${d.known ?? 'no record'} → ${d.observed}${d.actor ? ` · audit ${d.actor}` : ''}`);
      printReactions(rep.power.reactions);
    }
  }
  // Outcome line for the graph node: fail only when nothing was measured or a self-heal / reaction failed.
  process.exitCode = rep.measured.length === 0 || rep.unavailable.length > 0 || rep.escalations.some(e => e.includes('self-heal failed')) || rep.escalationFailures.length > 0
    || (rep.power?.reactions ?? []).some(x => x.result === 'failed') ? 1 : 0;
}

/** Mount record · changes · react (and reconcile when asked) on a command group. */
export function registerHostChangeCommands(group: Command, opts: { reconcile?: boolean } = {}): void {
  group.command('record [host]').description('Record one machine change (started · stopped · deleted · rebooted · enrolled · retired · updated) — GUARDIAN reacts at once')
    .option('--state <change>', 'started | stopped | deleted | rebooted | enrolled | retired | updated')
    .option('--reason <text>', 'why (audited)').option('--source <who>', 'who made the change (default: the writer)')
    .option('--at <iso>', 'when it happened (default: now)').option('--by <who>', 'writer (default ELANOUS_ACTOR, ELANOUS_TRACK, else OP)')
    .option('--url <url>', 'HQ nexus base URL for a record from another machine (default ELANOUS_NEXUS_URL)')
    .option('--machine-token <t>', 'machine token (default ELANOUS_NEXUS_MACHINE_TOKEN)')
    .option('--flush', 'only send the local queue').option('--json')
    .action(async (host: string | undefined, o: Record<string, unknown>) => runRecord(host, o as Parameters<typeof runRecord>[1]));
  group.command('changes').description('Machine change rows (newest first) with GUARDIAN\'s cognition of each').option('--host <h>').option('--limit <n>', 'rows', '30').option('--json')
    .action(async (o: { host?: string; limit?: string; json?: boolean }) => {
      const r = await import('./resource-ledger.js'); const hc = await import('./host-change.js');
      const rows = hc.changeLog(r.readResourceLedger(), o.host, Math.max(1, Number(o.limit) || 30));
      if (o.json) { console.log(JSON.stringify(rows)); return; }
      if (!rows.length) { console.log('no machine changes recorded'); return; }
      for (const { change: c, cognition } of rows) {
        console.log(`${c.observedAt ?? c.at} ${c.host.padEnd(24)} ${c.change.padEnd(9)} ${c.origin.padEnd(11)} ${c.source}${c.actor ? ` · audit ${c.actor}` : ''} — ${c.reason}`.slice(0, 240));
        for (const g of cognition) console.log(`    수호자 인지: ${g.cognition} → 행동: ${g.action} [${g.result}]`.slice(0, 300));
        if (!cognition.length) console.log('    수호자 인지: (pending — `eln world host react`)');
      }
    });
  group.command('react').description('GUARDIAN: react to every machine change it has not seen (cognition row ⊕ registry write ⊕ meter row)').option('--json')
    .action(async (o: { json?: boolean }) => {
      const hc = await import('./host-change.js');
      const rs = hc.reactToHostChanges();
      if (o.json) console.log(JSON.stringify(rs)); else if (!rs.length) console.log('nothing pending'); else printReactions(rs);
      process.exitCode = rs.some(x => x.result === 'failed') ? 1 : 0;
    });
  if (opts.reconcile) {
    group.command('reconcile').description('GUARDIAN: registry ⊕ power ↔ cloud census (aws · gcp) · --apply records drift and reacts')
      .option('--apply', 'apply safe heals, record power drift and react').option('--json')
      .action(async (o: { apply?: boolean; json?: boolean }) => runReconcile(o));
  }
}
