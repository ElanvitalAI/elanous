import type { AgentCard } from '../../loop-agent/card.js';
import { liveStageTargets as liveTargets } from '../../kit/elan-organ/stage-jam-live.js';
import type { Binder, ElanSimEvent, Recorder, World } from './binder.js';

/** TC-ELAN-ACTS-ON-MAIL: the coordinator super Elans (TC · UX · MK) — the shared elan-organ.observe body on the shipped organ
 *  declarations, its mail port on the scene inbox. Events: receipt = mail →sender · ack = acted seen →sender · cell door = acted
 *  fleet-goal →DSP · COS card = card →COS · an intake Rx row = acted prescribe →the mail's sender. */
export function bindOrganObserve(card: AgentCard, address: string, stateRoot: string, _cardsRoot: string, _repoRoot: string, world: World, rec: Recorder): Binder {
  const ev = (e: Omit<ElanSimEvent, 'tick'>) => rec.events.push({ tick: rec.tick, ...e });
  let posted = 1_000_000; // not-policy: sim mail ids for the Elan's own posts (above any scene id)
  const port = {
    unread: (to: string, max: number) => (to === address ? world.inbox.slice(0, max).map(m => ({ ...m })) : []),
    reply: (to: string, from: string, body: string) => {
      posted += 1;
      ev({ kind: 'mail', to, detail: body.slice(0, 300) });
      rec.trace.push({ t: rec.tick, from, to, verb: 'mail', subject: body.slice(0, 80) });
    },
    ack: (_to: string, id: number) => {
      const m = world.inbox.find(x => x.id === id);
      world.inbox = world.inbox.filter(x => x.id !== id);
      if (m) ev({ kind: 'acted', row: 'seen', to: m.from, detail: `ack ⊕ seen #${id} (${m.kind ?? 'request'} from ${m.from})` });
    },
    fileGoal: (cell: string, title: string) => { ev({ kind: 'acted', row: 'fleet-goal', to: 'DSP', detail: `cell door → ${cell} ${title}`.slice(0, 300) }); return cell; },
    cosCard: (_from: string, body: string) => { ev({ kind: 'card', to: 'COS', detail: body.slice(0, 300) }); return true; },
    // TC-STAGE-JAM-PRESCRIBE: a wake line to a prescription owner / the runaway line to OP (once per key, like the live appendOnce)
    notify: (to: string, from: string, body: string, key: string) => {
      if (notified.has(key)) return false;
      notified.add(key); ev({ kind: 'mail', to, detail: body.slice(0, 300) }); rec.trace.push({ t: rec.tick, from, to, verb: 'mail', subject: body.slice(0, 80) });
      return true;
    },
  };
  const notified = new Set<string>();
  // the stage facts are the scene's measures (a `phase:<name>` key is the phase target in force — the world's ledger, not a hint)
  // `facts_age_min` = the age of the doctor observation the facts come from (absent = fresh) — a stale world is unmeasured to TC
  const stageFacts = () => ({ facts: Object.fromEntries(Object.entries(world.measures).filter(([k]) => !k.startsWith('phase:') && k !== 'facts_age_min')),
    ageMin: typeof world.measures.facts_age_min === 'number' ? world.measures.facts_age_min : null });
  // TC-SUBCOORD-WATCH: a sub-coordinator's own last tick is world context `subtick:<ADDRESS>` (JSON: ageMin · kpiOk · kpiLine · acted)
  const subTicks = () => Object.fromEntries(Object.entries(world.context).filter(([k]) => k.startsWith('subtick:')).map(([k, v]) => [k.slice('subtick:'.length), JSON.parse(v) as import('../../kit/elan-organ/subcoord-watch.js').SubTick]));
  const stageTargets = (now: Date) => {
    const phase = Object.entries(world.measures).filter(([k, v]) => k.startsWith('phase:') && typeof v === 'number').map(([k, v]) => [k.slice('phase:'.length), v] as const);
    return phase.length ? Object.fromEntries(phase) : liveTargets(stateRoot, now);
  };
  let kpi: number | null = null;
  return {
    body: {
      async observe(ctx) {
        const { observeCoordinatorOrgan, prescriptionsPath } = await import('../../kit/elan-organ/coordinator-observe.js');
        const { readRx } = await import('../../kit/elan-ledger/index.js');
        const before = new Map(readRx(prescriptionsPath(stateRoot, address.toLowerCase())).map(r => [r.id, r] as const));
        const o = await observeCoordinatorOrgan({ stateRoot, agentId: card.id, now: ctx.now, mail: port, stageFacts, stageTargets, subTicks });
        for (const r of readRx(prescriptionsPath(stateRoot, address.toLowerCase()))) {
          // TC-STAGE-JAM-PRESCRIBE rows: written = acted prescribe →owner · verified / handoff / escalated = the sweep moved it
          if (r.id.includes(':stage-jam:') || r.id.includes(':subcoord:')) {
            const was = before.get(r.id);
            if (!was) ev({ kind: 'acted', row: 'prescribe', to: r.actor, detail: `${r.id} → ${r.actor} via ${r.door} · verify ${r.verify}` });
            else if (was.status !== r.status || was.actor !== r.actor) ev({ kind: 'acted', row: `rx-${r.status}`, to: r.actor, detail: `${r.id}: ${was.actor}/${was.status} → ${r.actor}/${r.status} · ${r.why ?? ''}`.slice(0, 300) });
            continue;
          }
          if (before.has(r.id) || !r.id.includes(':mail#')) continue;
          const from = /^mail #\d+ from ([^:]+):/u.exec(r.symptom)?.[1] ?? '?';
          ev({ kind: 'acted', row: 'prescribe', to: from, detail: `${r.id} → ${r.actor} via ${r.door} (${r.status})` });
        }
        kpi = o.kpi.breaches;
        return { kpi, subjects: [], facts: [o.why], summary: o.why };
      },
      plan: () => [],
      actions: {},
    },
    worldKpi: () => kpi,
  };
}
