// `eln world host …` — HOSTS-FROM-REGISTRY-TAGS: the host / cloud VM registry's one CLI door (src/resource-ledger/host-registry.ts).
//   ls [--tag <selector>] [--all] [--json]          read: active hosts (or every row) with effective tags · state · health
//   ls --bodies                                     how many of each body every host can still start, and what stops the rest
//   show <host> [--json]                            read: one row ⊕ its world-actor audit lines
//   add <host> --tag t… --reason r [--kind vm|host] create (idempotent upsert · writers only)
//   tag <host> [--add t…] [--remove t…] --reason r  update tags
//   set <host> [--health h] [--heartbeat-at …] …    update GUARDIAN-only fields (GUARDIAN / loop:guardian only)
//   set <host> --cap <knob>=<v> --reason r          capacity knob (load_line · min_free_cores · mem_reserve_gb · eligible.<purpose>) —
//                                                   range from host-registry.yaml capacity_knobs · out of range refused · `=-` unsets
//   retire <host> --reason r                        retire (leaves every consumer · row kept)
//   rm <host> --reason r                            remove (state removed · row kept · retire=never)
//   restore <host> --reason r                       back to active
//   proposals [--host h] [--json]                   proposal / refusal rows (what GUARDIAN reviews)
//   reconcile [--apply] [--json]                    GUARDIAN: registry ⊕ power ↔ cloud census drift (safe heals · power rows with --apply)
//   record <host> --state <change> --reason r       HOST-CHANGE-RECORD: one machine change (host-change-cli.ts) · changes · react
//   topics [--json]                                 the YAML topics with the hosts each selector picks now
//   observe <host> --signal s --ok|--fail [--rc n]  HOST-HEALTH-ONE-WRITER: one observation into the guardian's stream (any observer)
//   health-tick [--json]                            GUARDIAN: one tick of the one writer of registry health
//   experiment <host> --id x --recipe r --reason t  HOST-RECOVERED-TRIGGER: an experiment waits for <host> to come back (writers only ·
//              [--cancel]                           recipe from host-liveness.yaml recovered.recipes) · --cancel withdraws it
//   experiments [--host h] [--json]                 the waiting experiments (per host)
// Writers: host-registry.yaml `writers` (GUARDIAN · CROWN · loop:guardian). Anyone else's write lands as a proposal (exit 4).
import type { Command } from 'commander';
import type { HostOp, HostWrite, HostWritePlan } from './host-registry.js';
import { registerHostChangeCommands } from './host-change-cli.js';

const collect = (v: string, prev: string[] = []): string[] => [...prev, ...v.split(/[\s,]+/u).filter(Boolean)];
// `--capacity k=v` (measured facts) and `--cap k=v` (GUARDIAN-CAPACITY-KNOBS-IN-LEDGER knobs) feed one capacity map ·
// `k=-` or `k=default` unsets a knob (the host goes back to the YAML default) · a non-number stays NaN → refused by the door.
const capPairs = (o: Record<string, unknown>): [string, number | null][] => [...(Array.isArray(o.capacity) ? o.capacity : []), ...(Array.isArray(o.cap) ? o.cap : [])]
  .map(kv => { const i = String(kv).indexOf('='); const k = i < 0 ? String(kv) : String(kv).slice(0, i); const v = i < 0 ? '' : String(kv).slice(i + 1).trim();
    return [k, v === '-' || v === 'default' ? null : v === '' ? Number.NaN : Number(v)] as [string, number | null]; });
const writer = (o: { by?: string }): string => o.by ?? process.env.ELANOUS_ACTOR ?? process.env.ELANOUS_TRACK ?? 'OP';

function report(plan: HostWritePlan, json?: boolean): void {
  if (json) console.log(JSON.stringify(plan));
  else console.log(`${plan.result} · ${plan.why}`);
  process.exitCode = plan.result === 'refused' ? 3 : plan.result === 'proposed' ? 4 : 0;
}

export function registerHostSubcommands(world: Command): void {
  const host = world.command('host').description('Host / cloud VM registry (GUARDIAN-owned · tags from graphs/policies/host-registry.yaml) — add · ls · tag · set · retire · rm · restore · reconcile');

  host.command('parity').description('Compare fresh spot and fixed VM capabilities by placement action')
    .option('--json').action(async (o: { json?: boolean }) => {
      const { resourceFacts } = await import('../kit/resource-facts/facts.js');
      const { capabilityView } = await import('../kit/host-readiness/capability.js');
      const now = Date.now();
      const rows = resourceFacts({ fresh: true }).hosts.flatMap(f => {
        const { tier, parity } = capabilityView(f, now);
        return tier === 'local' || f.hq ? [] : parity.map(row => ({ host: f.host, tier, ...row }));
      }).sort((a, b) => a.action.localeCompare(b.action) || a.tier.localeCompare(b.tier));
      if (o.json) console.log(JSON.stringify(rows));
      else for (const r of rows) console.log([r.action, r.bundle, r.tier, r.host,
        r.ready ? 'ready' : 'missing ' + r.missing.map(ids => ids.join('+')).join(' or ') + ' · ' + r.ownerCell].join(' '));
    });

  host.command('sanity').description('Compare host ledgers and guardian observations')
    .option('--json').option('--apply', 'Apply safe repairs and record incidents and prescriptions')
    .action(async o => {
      const { sanityTick } = await import('../guardian/host-sanity.js');
      const report = await sanityTick({ apply: !!o.apply });
      if (o.json) console.log(JSON.stringify(report));
      else { console.table(report.findings); for (const line of [...report.unknown, ...report.errors]) console.error(line); }
      if (report.errors.length) process.exitCode = 1;
    });

  host.command('ls').description('Hosts with effective tags · state · health (default: active · ready hosts the selector picks)')
    .option('--tag <selector>', 'tag selector: space = AND · | = OR · state:/health: terms override the active·ready default')
    .option('--all', 'every row (active ⊕ retired ⊕ removed), no selector default').option('--json')
    .option('--capability <id>', 'Require a fresh passing capability').option('--bundle <id>', 'Require a complete capability bundle')
    .option('--bodies', 'How many of each body every host can still start, and why not')
    .action(async (o: { tag?: string; all?: boolean; json?: boolean; capability?: string; bundle?: string; bodies?: boolean }) => {
      const { capabilityView, describeCapabilities } = await import('../kit/host-readiness/capability.js');
      const rf = await import('../kit/resource-facts/index.js');
      const f = rf.resourceFacts({ fresh: true });
      const rows = [...f.hosts, ...(f.retiredHosts ?? [])];
      const selected = o.all ? rows : rf.selectFrom(rows.map(h => ({ ...h, tags: h.tags ?? [], state: h.state ?? 'active', registryHealth: h.registryHealth ?? 'ready' })), o.tag ?? '', rf.tryHostTagSchema());
      const now = Date.now();
      const picked = selected.map(h => ({ ...h, ...capabilityView(h, now) }))
        .filter(h => (!o.capability || h.capabilities.includes(o.capability)) && (!o.bundle || h.bundles.includes(o.bundle)));
      if (o.json) { console.log(JSON.stringify(picked)); return; }
      if (o.bodies) { const b = await import('../kit/fleet-conductor/body-room.js'); console.log(b.bodyRoomTable(o.tag || o.capability || o.bundle ? f.hosts.filter(x => picked.some(p => p.host === x.host)) : f.hosts, now, b.bodyRoomMaxAgeMin())); return; }
      if (!picked.length) { console.log(`no host matches ${o.tag ?? '(active · ready)'}`); return; }
      for (const h of picked) console.log(`${h.host.padEnd(26)} ${(h.state ?? 'active').padEnd(8)} ${(h.registryHealth ?? '-').padEnd(11)} ${(h.tags ?? []).join(' ')} · ${describeCapabilities(h)}`);
    });

  host.command('show <host>').description('One registry row ⊕ its audit lines').option('--json')
    .action(async (name: string, o: { json?: boolean }) => {
      const r = await import('./resource-ledger.js'); const w = await import('./world-registry.js'); const hr = await import('./host-registry.js');
      const events = r.readResourceLedger(process.env.RESOURCE_FACTS_LEDGER?.trim() || r.resourceLedgerPath()); const v = w.foldWorld(events, new Date());
      const row = hr.hostRowOf(v.actors, name);
      if (!row) { console.error(`world host show: ${name} is not in the registry`); process.exitCode = 1; return; }
      const { capabilityView, describeCapabilities } = await import('../kit/host-readiness/capability.js');
      const { resourceFacts } = await import('../kit/resource-facts/index.js');
      const facts = resourceFacts({ fresh: true });
      const fact = [...facts.hosts, ...(facts.retiredHosts ?? [])].find(h => h.host === name);
      const view = capabilityView(fact ?? { roles: [], tags: row.tags, paid: row.kind === 'vm' });
      const audit = [...w.eventsFor(events, `host:${name}`), ...w.eventsFor(events, `vm:${name}`)].filter(e => e.event === 'world-actor').slice(-20);
      const props = hr.hostProposals(events, name).slice(0, 10);
      if (o.json) { console.log(JSON.stringify({ row: { ...row, ...view }, audit, proposals: props })); return; }
      console.log(`${row.host} · ${row.kind} · state ${row.state} · health ${row.health ?? '-'} · tags ${row.tags.join(' ') || '-'}`);
      console.log(describeCapabilities(view));
      for (const [id, b] of Object.entries(view.bundleStatus)) {
        if (b.satisfied) continue;
        const gaps = [b.missing, b.alternativeMissing].filter(a => a.length).map(a => a.join('+')).join(' or ');
        const reason = [b.repoLagExceeded && 'repository lag', gaps && 'missing ' + gaps].filter(Boolean).join(', ');
        console.log(`  ${id} — ${b.enforced ? reason : 'pending enforcement'}`);
      }
      const cap = (row.guardian.capacity ?? {}) as Record<string, unknown>;
      if (Object.keys(cap).length) console.log(`  capacity ${Object.entries(cap).map(([k, v]) => `${k}=${k === 'keep_until' && typeof v === 'number' ? new Date(v * 1000).toISOString() : String(v)}`).join(' ')}`);
      for (const e of audit) if (e.event === 'world-actor') console.log(`  ${e.at} ${e.by} ${String(e.actor.meta?.registryOp ?? '-')} — ${String(e.actor.meta?.registryReason ?? e.actor.purpose ?? '')}`.slice(0, 220));
      for (const p of props) console.log(`  ${p.at} ${p.by} ${p.op} ${p.result} — ${p.why}`.slice(0, 220));
    });

  const write = async (op: HostOp, name: string, o: Record<string, unknown>): Promise<void> => {
    if (typeof o.keepHours === 'string') {
      const hours = Number(o.keepHours);
      if (!Number.isFinite(hours) || hours <= 0 || !capPairs(o).length) { console.error('--keep-hours needs a number above 0 and at least one --cap value to keep'); process.exitCode = 2; return; }
      o.cap = [...(Array.isArray(o.cap) ? o.cap as string[] : []), `keep_until=${Math.round(Date.now() / 1000 + hours * 3600)}`];
    }
    const hr = await import('./host-registry.js');
    const w: HostWrite = {
      op, host: name, by: writer(o as { by?: string }), reason: String(o.reason ?? ''),
      ...(o.kind ? { kind: o.kind as 'host' | 'vm' } : {}),
      ...(Array.isArray(o.tag) && o.tag.length ? { addTags: o.tag as string[] } : {}),
      ...(Array.isArray(o.add) && o.add.length ? { addTags: o.add as string[] } : {}),
      ...(Array.isArray(o.remove) && o.remove.length ? { removeTags: o.remove as string[] } : {}),
      ...(typeof o.health === 'string' ? { health: o.health } : {}),
      ...(typeof o.heartbeatAt === 'string' ? { lastHeartbeatAt: o.heartbeatAt } : {}),
      ...(typeof o.heartbeatSource === 'string' ? { lastHeartbeatSource: o.heartbeatSource } : {}),
      ...(typeof o.restoreEta === 'string' ? { restoreEta: o.restoreEta } : {}),
      ...(typeof o.sanitizeAt === 'string' ? { lastSanitizeAt: o.sanitizeAt } : {}),
      ...(typeof o.sanitizeVerdict === 'string' ? { sanitizeVerdict: o.sanitizeVerdict } : {}),
      ...(typeof o.goldenImage === 'string' ? { goldenImage: o.goldenImage } : {}),
      ...(capPairs(o).length ? { capacity: Object.fromEntries(capPairs(o)) } : {}),
    };
    // GUARDIAN-DIRECTOR-PRIORITY: the confirmed door — a DIRECTOR/OP claim is checked against this pane's els seat
    try { report(await hr.writeHostConfirmed(w), o.json as boolean | undefined); }
    catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      console.log(o.json ? JSON.stringify({ result: 'error', why }) : `error · ${why}`);
      process.exitCode = 1;
    }
  };
  const common = (c: Command) => c.requiredOption('--reason <text>', 'why (audited)').option('--by <who>', 'writer (default ELANOUS_ACTOR, ELANOUS_TRACK, else OP)').option('--json');

  common(host.command('add <host>').description('Create a registry row (idempotent · writers only)').option('--tag <tag>', 'tag (repeatable · axis:value)', collect).option('--kind <k>', 'vm (cloud) · host (owned)'))
    .action(async (name: string, o: Record<string, unknown>) => write('add', name, o));
  common(host.command('tag <host>').description('Add / remove tags').option('--add <tag>', 'tag to add (repeatable)', collect).option('--remove <tag>', 'tag to remove (repeatable)', collect))
    .action(async (name: string, o: Record<string, unknown>) => write('tag', name, o));
  common(host.command('set <host>').description('GUARDIAN-only fields: health · heartbeat · sanitize · golden image · capacity')
    .option('--health <h>', 'ready · degraded · down · sanitizing · onboarding · retired').option('--heartbeat-at <iso>').option('--heartbeat-source <s>')
    .option('--restore-eta <iso>', 'HEAL capability restoration ETA with --health sanitizing')
    .option('--sanitize-at <iso>').option('--sanitize-verdict <v>').option('--golden-image <id>').option('--capacity <k=v>', 'cores= memGb= memAvailGb= diskFreeGb= load1= (repeatable)', collect)
    .option('--cap <knob=v>', 'capacity knob (host-registry.yaml capacity_knobs · range-checked): load_line= min_free_cores= mem_reserve_gb= eligible.<purpose>=0|1 · <knob>=- back to the YAML default (repeatable)', collect)
    .option('--keep-hours <n>', 'the capacity rubric leaves these values alone for this long'))
    .action(async (name: string, o: Record<string, unknown>) => write('set', name, o));
  common(host.command('retire <host>').description('Retire: the host leaves every consumer at once (row kept)')).action(async (name: string, o: Record<string, unknown>) => write('retire', name, o));
  common(host.command('rm <host>').description('Remove: state removed (row kept · retire=never)')).action(async (name: string, o: Record<string, unknown>) => write('rm', name, o));
  common(host.command('restore <host>').description('Back to active')).action(async (name: string, o: Record<string, unknown>) => write('restore', name, o));

  // HOST-HEALTH-ONE-WRITER-GUARDIAN: any observer (shell scripts too — pregate · rail · spot actuator) reports a host observation;
  // only the guardian's tick turns observations into registry health.
  host.command('observe <host>').description('Report one host observation to the guardian\'s stream (never writes health) — ssh · push · tailnet · probe · sweep')
    .requiredOption('--signal <s>', 'ssh · push · tailnet · probe · sweep').option('--ok', 'the host answered').option('--fail', 'the host did not answer')
    .option('--rc <n>', 'the transport exit code (git 128 · ssh 255)').option('--source <s>', 'who observed (script / organ name)').option('--detail <text>').option('--json')
    .action(async (name: string, o: { signal: string; ok?: boolean; fail?: boolean; rc?: string; source?: string; detail?: string; json?: boolean }) => {
      const ob = await import('../kit/host-liveness/observations.js');
      const { HOST_OBSERVATION_SIGNALS } = await import('./world-ledger-events.js');
      if (!(HOST_OBSERVATION_SIGNALS as readonly string[]).includes(o.signal)) { console.error(`unknown signal «${o.signal}» (${HOST_OBSERVATION_SIGNALS.join(' · ')})`); process.exitCode = 2; return; }
      if (!!o.ok === !!o.fail) { console.error('give exactly one of --ok / --fail'); process.exitCode = 2; return; }
      const rc = o.rc !== undefined ? Number(o.rc) : null;
      if (rc !== null && !Number.isSafeInteger(rc)) { console.error('--rc must be an integer'); process.exitCode = 2; return; }
      const row = ob.hostObservation({ host: name, signal: o.signal as never, ok: !!o.ok, rc, source: o.source ?? writer(o as { by?: string }), by: writer(o as { by?: string }), ...(o.detail ? { detail: o.detail } : {}) });
      const done = ob.recordHostObservations([row]);
      if (o.json) console.log(JSON.stringify({ recorded: done, row })); else console.log(`${done ? 'recorded' : 'refused'} · ${name} ${row.signal} ${row.ok ? 'ok' : 'fail'}${row.rc !== undefined ? ` rc ${row.rc}` : ''}`);
      process.exitCode = done ? 0 : 1;
    });
  host.command('health-tick').description('GUARDIAN: one tick of the one writer — self-probe silent ⊕ down hosts · judge observations · write registry health · verify · Rx row').option('--json')
    .action(async (o: { json?: boolean }) => {
      const ob = await import('../kit/host-liveness/observations.js');
      const r = ob.liveHostHealthTick(new Date());
      if (o.json) { console.log(JSON.stringify(r)); return; }
      console.log(`host-health ${r.at} · probed ${r.probed.join(',') || '-'} · applied ${r.applied.map(t => `${t.host}→${t.to}`).join(',') || '-'} · failed ${r.failed.map(t => `${t.host}→${t.to}`).join(',') || '-'}${r.commonFailure ? ' · COMMON FAILURE hold' : ''}`);
      for (const t of [...r.applied, ...r.failed]) console.log(`  ${t.host} ${t.from ?? '-'}→${t.to} · ${t.reason}`);
      for (const h of r.held) console.log(`  held ${h.host} · ${h.why}`);
      // GUARDIAN-HOST-HEAL: no quiet down — every down host with its age · class · repair owner (RED past silent_down_red_min)
      for (const a of r.downAging ?? []) console.log(`  ${a.red ? 'RED ' : ''}down ${a.host} · ${a.downMin === null ? 'since ?' : `${a.downMin}m`} · class ${a.class ?? '-'}${a.alt ? ` · ${a.alt}` : ''} · repair ${a.owner ?? '-'}${a.action ? ` — ${a.action}` : ''}`);
      for (const h of r.recoveredEvents ?? []) console.log(`  host.recovered ${h}`);
      for (const h of r.recoveredSkipped ?? []) console.log(`  host.recovered skipped ${h.host} · ${h.why}`);
      process.exitCode = r.failed.length ? 1 : 0;
    });

  // HOST-RECOVERED-TRIGGER: the waiting-experiment ledger (graphs/triggers/host-liveness-recovered.yaml starts them on host.recovered).
  host.command('experiment <host>').description('An experiment waits for <host> to come back (host.recovered starts it on an experiment:allowed host) · --cancel withdraws it')
    .requiredOption('--id <id>', 'experiment id (unique per host)').option('--recipe <id>', 'recipe id from graphs/policies/host-liveness.yaml recovered.recipes')
    .option('--cancel', 'withdraw the waiting experiment').requiredOption('--reason <text>', 'why (audited)').option('--by <who>', 'writer (default ELANOUS_ACTOR, ELANOUS_TRACK, else OP)').option('--json')
    .action(async (name: string, o: { id: string; recipe?: string; cancel?: boolean; reason: string; by?: string; json?: boolean }) => {
      const rc = await import('../kit/host-liveness/recovered.js'); const tags = await import('../kit/resource-facts/host-tags.js');
      const r = await import('./resource-ledger.js'); const w = await import('./world-registry.js'); const hr = await import('./host-registry.js');
      const by = writer(o);
      const fail = (why: string, code = 3) => { if (o.json) console.log(JSON.stringify({ result: 'refused', why })); else console.error(`refused · ${why}`); process.exitCode = code; };
      if (!tags.loadHostTagSchema().writers.includes(by)) return fail(`${by} is not a registry writer (graphs/policies/host-registry.yaml writers)`);
      const events = r.readResourceLedger();
      if (!hr.hostRowOf(w.foldWorld(events, new Date()).actors, name)?.registered) return fail(`${name} is not in the registry`);
      const waiting = rc.waitingExperiments(events, name).find(x => x.experiment === o.id);
      let row;
      try {
        if (o.cancel) {
          if (!waiting) return fail(`no waiting experiment ${o.id} on ${name}`);
          row = rc.experimentRow({ host: name, experiment: o.id, recipe: waiting.recipe, op: 'cancel', reason: o.reason, by });
        } else {
          if (!o.recipe) return fail('--recipe required (or --cancel)', 2);
          if (!rc.recipeArgs(rc.loadRecoveredPolicy(), o.recipe, name)) return fail(`recipe ${o.recipe} is not in host-liveness.yaml recovered.recipes`);
          if (waiting) { if (o.json) console.log(JSON.stringify({ result: 'already', waiting })); else console.log(`already · ${name} ${o.id} waits since ${waiting.since}`); return; }
          row = rc.experimentRow({ host: name, experiment: o.id, recipe: o.recipe, op: 'wait', reason: o.reason, by });
        }
      } catch (e) { return fail((e as Error).message, 2); }
      r.recordWorldEvents([row as never]);
      if (o.json) console.log(JSON.stringify({ result: 'applied', row })); else console.log(`applied · ${name} ${o.id} ${row.op} (${row.recipe})`);
    });
  host.command('experiments').description('Experiments waiting for a host to come back (host.recovered starts them)').option('--host <h>').option('--json')
    .action(async (o: { host?: string; json?: boolean }) => {
      const rc = await import('../kit/host-liveness/recovered.js'); const r = await import('./resource-ledger.js');
      const events = r.readResourceLedger();
      const hosts = o.host ? [o.host] : [...new Set(events.filter(e => (e as { event: string }).event === 'world-host-experiment').map(e => String((e as unknown as { host: string }).host)))].sort();
      const out = hosts.flatMap(h => rc.waitingExperiments(events, h));
      if (o.json) { console.log(JSON.stringify(out)); return; }
      if (!out.length) { console.log('no waiting experiment'); return; }
      for (const x of out) console.log(`${x.host.padEnd(20)} ${x.experiment.padEnd(28)} ${x.recipe.padEnd(22)} since ${x.since} — ${x.reason}`.slice(0, 220));
    });

  host.command('proposals').description('Proposal / refusal rows (newest first)').option('--host <h>').option('--json')
    .action(async (o: { host?: string; json?: boolean }) => {
      const r = await import('./resource-ledger.js'); const hr = await import('./host-registry.js');
      const rows = hr.hostProposals(r.readResourceLedger(), o.host).slice(0, 50);
      if (o.json) { console.log(JSON.stringify(rows)); return; }
      console.log(rows.length ? rows.map(p => `${p.at} ${p.by} ${p.op} ${p.host} ${p.result} — ${p.why}`).join('\n') : 'no proposals');
    });

  host.command('reconcile').description('GUARDIAN: registry ⊕ power ↔ cloud census (aws · gcp) drift · --apply applies the safe heals, records power drift and reacts as loop:guardian')
    .option('--apply', 'apply safe heals and record proposals / power rows (the reconcile graph passes it)').option('--json')
    .action(async (o: { apply?: boolean; json?: boolean }) => (await import('./host-change-cli.js')).runReconcile(o));

  // HOST-CHANGE-RECORD: record · changes · react (src/resource-ledger/host-change-cli.ts · also `eln guardian vm …`).
  registerHostChangeCommands(host);

  host.command('topics').description('YAML topics (graphs/policies/host-registry.yaml) with the hosts each selector picks now').option('--json')
    .action(async (o: { json?: boolean }) => {
      const rf = await import('../kit/resource-facts/index.js');
      const schema = rf.loadHostTagSchema();
      const rows = Object.entries(schema.topics).map(([k, t]) => ({ topic: k, select: t.select, hosts: rf.hostsByTag(t.select, { schema }), consumer: t.consumer, effect: t.effect }));
      if (o.json) { console.log(JSON.stringify(rows)); return; }
      for (const r of rows) console.log(`${r.topic.padEnd(18)} ${r.select.padEnd(42)} → ${r.hosts.join(' ') || '(none)'}\n${''.padEnd(19)}${r.effect}`);
    });
}
