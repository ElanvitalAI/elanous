import type { AgentCard } from './card.js';
import type { AgentState } from './memory.js';
import type { AgentPorts } from './runtime-types.js';
import { pv } from './policy-context.js';
import { raise as raiseIncident, resolve as resolveIncident } from '../kit/incident/index.js';
import { loadReadIncidentPolicy, readFailureBusLine, readFailureKey, readFailureOwner } from '../kit/incident/read-failure.js';

/** SUPERVISOR-REVIVE «환자를 잃은 의사»: this many unreadable ticks in a row = the subject is gone → propose a reattach (never idle). */
export const SUBJECT_LOST_TICKS = 3;
/** Count an unreadable tick; from the SUBJECT_LOST_TICKS-th one on, raise ONE incident (LOOP-READ-INCIDENT · 대표 11-30 13:5x):
 *  owner GUARDIAN (graphs/policies/loop-read-incident.yaml) ⊕ one context-bus line naming the related seats — never a question
 *  to the L0. A later unreadable tick with the same cause merges into the same incident (kit/incident key = agent ⊕ cause
 *  signature) · the first readable tick resolves it with the closing bus line. Returns true on the tick the incident opened.
 *  Without the incident ledger (v2 ports · sims) the owner gets one deduped `incident` mail instead. Mutates `state`. */
export function noteSubject(card: AgentCard, ports: AgentPorts, state: AgentState, readable: boolean, at: string, why: string): boolean {
  const rp = loadReadIncidentPolicy();
  const owner = readFailureOwner(rp, card.address);
  if (readable) {
    const key = state.lostIncident;
    if (key) {
      try { if (ports.incidents) resolveIncident(ports.incidents, key, { by: card.address, why: `${card.address} reads «${card.subject || card.id}» again` }, new Date(at)); } catch { /* fail-open: the ledger shows it open */ }
      const line = readFailureBusLine(rp, { agent: card.address, owner, key, since: state.lostSince ?? at, state: 'resolved', why: `«${card.subject || card.id}» 읽기 회복` });
      try { ports.busLine?.({ space: rp.busSpace, ...line }); } catch { /* fail-open */ }
      ports.memory.appendCase({ at, kind: 'subject-found', subject: card.subject || card.id, why: `incident ${key} resolved — the subject reads again`, refs: [`incident:${key}`], decidedBy: card.address, supervisedBy: card.supervisor });
    }
    state.unknownTicks = 0; state.lostSince = null; state.lostAlerted = false; state.lostIncident = null; return false;
  }
  state.unknownTicks = (state.unknownTicks ?? 0) + 1;
  if (state.unknownTicks === 1) { state.lostSince = at; state.lostAlerted = false; state.lostIncident = null; }
  const lostTicks = pv('subject_lost_ticks', SUBJECT_LOST_TICKS);
  // ≥ (not ===): a threshold lowered below the running count mid-outage still raises (Terra #40447 r3)
  if (state.unknownTicks < lostTicks) return false;
  const since = state.lostSince ?? at;
  const key = readFailureKey(card.id, why);
  const detail = `${card.name} 대상 잃음 — «${card.subject || card.id}» 를 ${state.unknownTicks}틱 연속 못 읽었다: ${why.slice(0, 300)} · 그동안 KPI 는 «모름»(0 아님)`;
  // the cause changed mid-outage: the old cause's incident is closed by its detector (the new one names the current cause)
  if (state.lostIncident && state.lostIncident !== key && ports.incidents) {
    try { resolveIncident(ports.incidents, state.lostIncident, { by: card.address, why: `cause changed → ${key}` }, new Date(at)); } catch { /* fail-open */ }
  }
  let opened: boolean;
  if (ports.incidents) {
    let outcome: string;
    try { outcome = raiseIncident(ports.incidents, { key, owner, severity: rp.severity, by: card.address, detail, refs: [`loop:${card.id}`] }, new Date(at)).outcome; } catch { outcome = 'refused'; }
    if (outcome === 'refused') return false; // ledger busy / broken — the next unreadable tick raises it again
    opened = outcome === 'opened' || (outcome === 'flooded' && state.lostIncident !== key);
  } else {
    // no ledger: one deduped mail per outage ⊕ cause to the owner (kind incident · never a request to the L0)
    opened = ports.post(`${key}:${since}`, owner, `[사건 ${key} · ${rp.severity}] ${detail}`, 'incident') !== null;
  }
  const first = state.lostIncident !== key && opened;
  state.lostIncident = key; state.lostAlerted = true;
  if (!first) return false; // the same cause again: folded into the open incident (merge count · no new mail · no new line)
  const line = readFailureBusLine(rp, { agent: card.address, owner, key, since, state: 'opened', why, ticks: state.unknownTicks });
  try { ports.busLine?.({ space: rp.busSpace, ...line }); } catch { /* fail-open: the incident mail is the fact */ }
  ports.memory.appendCase({ at, kind: 'subject-lost', subject: card.subject || card.id, why: `${state.unknownTicks} ticks unreadable since ${since} · incident ${key} → owner ${owner} · ${why.slice(0, 200)}`,
    refs: [`incident:${key}`], decidedBy: card.address, supervisedBy: card.supervisor });
  ports.speak?.(`🚨 [${card.name}] 대상 잃음 — «${card.subject || card.id}» 를 못 읽는다 · 사건 ${key} → ${owner}(관계 ${rp.relates.join('·')})`);
  return true;
}
