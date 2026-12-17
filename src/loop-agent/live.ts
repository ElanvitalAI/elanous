import { hqWriteFrozen } from '../hq/write-freeze.js';
// LOOP-AGENT v2 generic shell — live ports: instance-root memory · deduped mail from the agent's own address · watchers beat ·
// the configured role LLM (one non-tool call) · the knowhow seed from the repo. Every reader fails open into «unknown».
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cardsRoot, type AgentCard } from './card.js';
import { fileAgentMemory, type AgentMemory } from './memory.js';
import type { AgentPorts, VoiceLlm } from './runtime.js';
import { agentVoiceLlm, roleLlm } from './role-llm.js';

export const liveStateRoot = (): string => (require('../instance/resolve.js') as typeof import('../instance/resolve.js')).effectiveInstanceRoot();

/** The card as a human-readable card.md in the agent's home (rewritten only when it changes). */
export function renderCardMd(card: AgentCard): string {
  return [`# ${card.name} (${card.id})`, '', `- 주소: ${card.address} · @loop:${card.id}`, `- L0 감독: ${card.supervisor}`, `- 역할: ${card.role || '-'}`, `- 기질: ${card.temperament || '-'}`,
    `- 가치: ${card.values.join(' / ') || '-'}`, `- 대상: ${card.subject || '-'}`, `- 목표: ${card.goal || '-'}`,
    `- KPI: ${card.kpi.name} ${card.kpi.dir === 'at_most' ? '≤' : '≥'} ${card.kpi.target}${card.kpi.unit ? ` ${card.kpi.unit}` : ''}`, `- 완료 조건: ${card.doneWhen.join(' · ') || '-'}`,
    `- 행동권: ${card.rights.actions.join(', ')} (틱당 ≤${card.rights.maxPerTick} · 쿨다운 ${card.rights.cooldownMin}분)`, `- 하지 않는 것: ${card.rights.neverAuto.join(' · ') || '-'}`,
    `- 깨움: ${card.wake.events.join(' · ') || '-'} · 최대 ${card.wake.maxWaitMin}분`, `- heartbeat: loop:${card.id} 매 ${card.heartbeatEveryMin}분`, '', card.soulText, ''].join('\n');
}

/** Seed the agent's knowhow pack from graphs/loop-agents/<id>/knowhow.md (versioned by hash) and refresh card.md. */
export function refreshHome(mem: AgentMemory, id: string, card: AgentCard | null, root = cardsRoot()): { seeded: boolean } {
  const seedPath = join(root, id, 'knowhow.md');
  const seeded = existsSync(seedPath) ? mem.seedKnowhow(readFileSync(seedPath, 'utf8')) : false;
  if (card) mem.writeCardMd(renderCardMd(card));
  return { seeded };
}

/** kit/loop-shell role-llm: the one voice LLM (through streamLLM · usage site loop-agent:<id>). */
export function configuredRoleLlm(role = 'coordinator', maxTokens = 900, site = 'loop-agent'): VoiceLlm | null {
  return roleLlm(role, { maxTokens, site });
}

export interface LivePorts extends AgentPorts { close(): void }

/** SELF-ESCALATION-GUARD (shared by every loop agent's mail port · #292299 TRAIN-MANAGER → TRAIN-MANAGER «KPI 위반»): a request,
 *  alert or escalation addressed to its own sender goes one step up graphs/policies/liaison-map.yaml instead (kit/liaison
 *  liveEscalationTarget). Information (`info` · `status`) to oneself is left alone. Fail-open: the address as given. */
export function escalationTo(from: string, to: string, kind: string): string {
  if (kind === 'info' || kind === 'status' || from.trim().toUpperCase() !== to.trim().toUpperCase()) return to;
  try { return (require('../kit/liaison/index.js') as typeof import('../kit/liaison/index.js')).liveEscalationTarget(from, to); } catch { return to; }
}

export function livePorts(card: AgentCard, opts: { stateRoot?: string; llm?: boolean; speak?: (line: string) => void } = {}): LivePorts {
  const stateRoot = opts.stateRoot ?? liveStateRoot();
  const memory = fileAgentMemory(stateRoot, card.id, card.supervisor);
  refreshHome(memory, card.id, card);
  let store: import('../msg/msg-store.js').MsgStore | null = null;
  const openStore = () => {
    if (!store) { const m = require('../msg/msg-store.js') as typeof import('../msg/msg-store.js'); store = m.openMsgStore(m.defaultMsgStorePath()); }
    return store;
  };
  const mail = (key: string, toRaw: string, body: string, kind = 'request'): number | string | null => {
    try {
      const to = escalationTo(card.address, toRaw, kind);
      const { appendOnce } = require('../msg/hand-raise-ladder.js') as typeof import('../msg/hand-raise-ladder.js');
      // LOOP-TAB-PARITY ⓓ: every loop mail leaves as ONE line with an evidence id (voice-line.ts · the provenance key when none is named)
      const { loopVoiceLine } = require('./voice-line.js') as typeof import('./voice-line.js');
      const w = appendOnce(openStore(), key, () => ({ from: card.address, to, body: loopVoiceLine(body, [key.slice(0, 120)], 8_000), kind, intent: kind === 'info' || kind === 'status' ? 'info' : 'decision', refs: [key.slice(0, 200)] }));
      return w.fresh ? postedRef(w.mail) : null;   // AUD-OWNER-CARD-MSG0: a parked/held card is `digest:<row>`, never «#0 · msg:0»
    } catch { return null; }
  };
  // CONTEXT-BUS-FEDERATION ③ — an agent.yaml with a `bus-post` node sends its notices to the L0's bus space (kit/bus-post);
  // requests, a non-reading L0 and a failed bus write keep this mail port. No node → the mail port itself.
  const { liveBusNoticePort } = require('../kit/bus-post/index.js') as typeof import('../kit/bus-post/index.js');
  const post = liveBusNoticePort(card.id, card.address, mail, { stateRoot, mailHas: (key) => { try { return openStore().findByProvenanceKey(key) !== null; } catch { return false; } } });
  return {
    memory,
    writeFrozen: () => hqWriteFrozen(stateRoot),
    post(key, to, body, kind = 'request') {
      if (hqWriteFrozen(stateRoot)) throw new Error('HQ write freeze is active');
      return post(key, to, body, kind);
    },
    beat(b) { try { (require('../kit/heartbeat/index.js') as typeof import('../kit/heartbeat/index.js')).beatSafe(b); } catch { /* fail-soft */ } },
    ...(opts.speak ? { speak: opts.speak } : {}),
    // LOOP-VOICE-MODEL: agent.yaml voice.model ⊕ uses.yaml loop-voice → the role LLM last (role-llm agentVoiceLlm)
    // VOICE-TURN-BUDGET: agent.yaml voice.timeout_s → the whole voice turn's role-llm total budget — a one-shot tick
    // must finish inside its trigger recipe budget even when every endpoint stalls (MEMORY-STEWARD-NEVER-RAN).
    llm: opts.llm === false ? null : agentVoiceLlm(card, { maxTokens: 900, site: `loop-agent:${card.id}`, ...(card.voice.timeoutS ? { timeoutMs: card.voice.timeoutS * 1000 } : {}) }).llm,
    rollup: liveRollupSink(card.id, openStore),
    // COORDINATOR-RIGHTS-PROFILE: the shared rights profile's live ports (argv exec · federation hosts · backup · ledger)
    profile: (require('../kit/agent-rights/live.js') as typeof import('../kit/agent-rights/live.js')).liveProfilePorts(stateRoot),
    elanOrgans: (existence) => (require('../kit/elan-resident/live.js') as typeof import('../kit/elan-resident/live.js')).liveElanOrganDeps(card.id, stateRoot, existence, card.address || card.id.toUpperCase()),
    // SUPERVISORS-EXECUTE-NOT-PROPOSE: the hold ledger (eln hold) — read errors throw → the runtime holds (fail-closed)
    holdOn(target, now) {
      const hl = require('../hold-ledger/hold-ledger.js') as typeof import('../hold-ledger/hold-ledger.js');
      const h = hl.holdOverTarget(hl.readHolds(stateRoot, now), target, now);
      return h ? `${h.id} (${h.owner} · ${h.cells.join(',')} · ~${h.expiresAt.slice(11, 16)}Z)` : null;
    },
    // INCIDENT-ONE-OWNER-CLOCK ⊕ LOOP-AGENT-V3-CLOSED-LOOP: the shared incident ledger (kit/incident) — ladder mails go out
    // through this agent's deduped mail port, the 대표 rung is one decision card. A broken policy file → no port (v2 tick).
    ...liveIncidentPort(stateRoot, (key, to, body) => {
      const posted = post(key, to, body, 'request');
      return posted ?? (openStore().findByProvenanceKey(key) !== null);
    }),
    // LOOP-READ-INCIDENT: one context-bus line (type status · deduped by key) — the read-failure incident's open / close line
    busLine(line) {
      try {
        const { busPost } = require('../op-context-bus/bus.js') as typeof import('../op-context-bus/bus.js');
        busPost(stateRoot, { type: 'status', from: card.address, body: line.body, refs: line.refs, key: line.key }, { space: line.space });
      } catch { /* fail-open: the incident ledger ⊕ its owner mail are the fact */ }
    },
    close() { try { (store as { close(): void } | null)?.close(); } catch { /* closed */ } },
  };
}

function liveIncidentPort(stateRoot: string, mail: (key: string, to: string, body: string) => unknown): { incidents?: import('../kit/incident/index.js').IncidentIo; outcomes?: import('../kit/outcome-check/index.js').OutcomePorts } {
  try {
    const k = require('../kit/incident/live.js') as typeof import('../kit/incident/live.js');
    const io = k.liveIncidentIo(stateRoot, mail);
    if (!io) return {};
    // OUTCOME-CHECK-ONE: the generic contract probe's sources (files · ledgers · JSON · receipts) — fail-soft to «미측정»
    const o = require('../kit/outcome-check/live.js') as typeof import('../kit/outcome-check/live.js');
    return { incidents: io, outcomes: o.liveOutcomePorts(stateRoot) };
  } catch { return {}; }
}

/** SUPERVISOR-CORRECTION-JOURNAL rollup sink: one deduped mail SUPERVISOR-JOURNAL → OP (the 30-min machine digest folds it ·
 *  ref = the window key) ⊕ one line into ws:supervisors. Fail-soft: the journal keeps every row whatever happens here. */
export function liveRollupSink(id: string, store: () => import('../msg/msg-store.js').MsgStore): import('./journal.js').RollupSink {
  const { JOURNAL_SENDER } = require('./journal.js') as typeof import('./journal.js');
  const { channelSpeaker, SUPERVISORS_CHANNEL } = require('./speak.js') as typeof import('./speak.js');
  const speak = channelSpeaker(id, [SUPERVISORS_CHANNEL]);
  // COS-LOOP-V4 PR-3 (op-inbound-budget.yaml SUPERVISOR-JOURNAL per_day 0): the journal is the record — no OP mail (the ws line stays ·
  // the rollup cursor keeps it once per window). An unreadable budget table mails as before (fail-open).
  const { opMailAllowed } = require('../kit/mail-door/op-inbound-budget.js') as typeof import('../kit/mail-door/op-inbound-budget.js');
  return (key, line) => {
    if (!opMailAllowed(JOURNAL_SENDER, 'OP')) { speak(line); return; }
    try {
      const { appendOnce } = require('../msg/hand-raise-ladder.js') as typeof import('../msg/hand-raise-ladder.js');
      const w = appendOnce(store(), key, () => ({ from: JOURNAL_SENDER, to: 'OP', body: line, kind: 'info', intent: 'info', refs: [key.slice(0, 200)] }));
      if (!w.fresh) return; // this window was already rolled up (another tick) — do not speak it twice
    } catch { /* the ws line still goes out */ }
    speak(line);
  };
}

/** Bespoke agents (judge-butler · guardian · land-steward): roll up their journal windows after their own tick. */
export async function liveJournalRollup(id: string, now = new Date()): Promise<string[]> {
  const { emitWindowRollups } = await import('./journal.js');
  const { agentHome } = await import('./memory.js');
  let store: import('../msg/msg-store.js').MsgStore | null = null;
  try {
    const lines = emitWindowRollups(agentHome(liveStateRoot(), id), id, now, liveRollupSink(id, () => (store ??= openLiveStore())));
    await (await import('./speak.js')).flushSpeakers();
    return lines;
  } catch { return []; } finally { try { (store as { close(): void } | null)?.close(); } catch { /* closed */ } }
}

// The agent's own mail (address · loop:<id>) is answered by the shared door src/loop-agent/own-inbox.ts (LOOP-TAB-PARITY).

/** Open the live msg store once (callers close it). */
export function openLiveStore(): import('../msg/msg-store.js').MsgStore {
  const m = require('../msg/msg-store.js') as typeof import('../msg/msg-store.js');
  return m.openMsgStore(m.defaultMsgStorePath());
}

/** One deduped mail from a body's action (actions do not get the runtime ports): a short-lived livePorts post, closed at once. */
export function livePost(stateRoot: string, card: AgentCard | undefined, id: string): (key: string, to: string, body: string, kind?: string) => number | string | null {
  return (key, to, body, kind) => {
    try {
      const ports = livePorts(card ?? (require('./card.js') as typeof import('./card.js')).loadCard(id), { stateRoot, llm: false });
      try { return ports.post(key, to, body, kind ?? 'info'); } finally { ports.close(); }
    } catch { return null; }
  };
}

/** AUD-OWNER-CARD-MSG0 (TRIGGER-STEWARD-MULTILANE 3차 · AUD 사건 12-17): the store answers id 0 when it did not write a mail row —
 *  the OP machine digest parked it (SIGNAL-DIET-OP-DIGEST) or the reader registry held it for an owner (MAIL-READER-REGISTRY-ONE);
 *  `digested` is that row. A caller that wrote «카드 #0 · msg:0» pointed at nothing — the answer is now `digest:<row>` (a string:
 *  callers that keep `msg:` refs only for numbers drop it, and the line names the row the owner reads). */
export function postedRef(mail: { readonly id: number; readonly digested?: number }): number | string {
  return mail.id === 0 && typeof mail.digested === 'number' ? `digest:${mail.digested}` : mail.id;
}

/** Like livePost, but a send that could not happen (card / store error) is `false`, not «already sent» (null). */
export function livePostResult(stateRoot: string, card: AgentCard | undefined, id: string): (key: string, to: string, body: string, kind?: string) => number | string | null | false {
  void stateRoot;
  return (key, to, body, kind) => {
    try {
      const c = card ?? (require('./card.js') as typeof import('./card.js')).loadCard(id);
      const { appendOnce } = require('../msg/hand-raise-ladder.js') as typeof import('../msg/hand-raise-ladder.js');
      const { openMsgStore, defaultMsgStorePath } = require('../msg/msg-store.js') as typeof import('../msg/msg-store.js');
      const store = openMsgStore(defaultMsgStorePath());
      try {
        const dest = escalationTo(c.address, to, kind ?? 'info');
        const w = appendOnce(store, key, () => ({ from: c.address, to: dest, body, kind: kind ?? 'info', intent: 'info', refs: [key.slice(0, 200)] }));
        return w.fresh ? postedRef(w.mail) : null;
      } finally { store.close(); }
    } catch { return false; }
  };
}
