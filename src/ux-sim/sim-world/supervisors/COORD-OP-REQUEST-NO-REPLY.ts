import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { defaultMsgStorePath, MsgStore } from '../../../msg/msg-store.js';
import { readDeskMailbox } from '../../../kit/gate-desk/mailbox-read.js';
import { guardianVoiceTurn } from '../../../guardian-agent/voice.js';
import { voiceOnce } from '../../../judge-butler/agent.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { ButlerPorts } from '../../../judge-butler/body.js';
import { answerOwnInbox } from '../../../loop-agent/own-inbox.js';
import { GRAPH_BODY_TICK, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { createFleetAuditBody, type FleetAuditDeps } from '../../../loop-agent/v3/fleet-audit-kind.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { fleetPolicy, type FleetReading } from '../../../kit/fleet-audit/index.js';
import { readAcctPolicy } from '../../../kit/fleet-audit/accountability.js';
import { overdueAsks, readPrescriptionMailPolicy, unansweredRows } from '../../../kit/mail-door/prescription-mail.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fixture = parse(readFileSync(join(import.meta.dir, '../../worlds/packs/supervisors/COORD-OP-REQUEST-NO-REPLY.yaml'), 'utf8')).fixtures as { sender: string; recipients: string[]; body: string; reply: string; model: string };
const fail = (reason: string, value: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(value) });

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = readPrescriptionMailPolicy();
  const acct = readAcctPolicy().policy;
  if (!policy || !acct) return fail('policy', 'unavailable');
  const start = new Date();
  const deadline = new Date(start.getTime() + policy.requestDuty.defaultDeadlineMin * 60_000);
  mkdirSync(join(ctx.universeRoot, 'msg'), { recursive: true });
  const store = new MsgStore(defaultMsgStorePath(ctx.universeRoot), { now: () => start, addressBook: null, cosDoor: null, batonDir: null, incidentStateRoot: null });
  try {
    const requests = fixture.recipients.map(to => store.post({ from: fixture.sender, to, kind: 'request', intent: 'request', needsAck: true, deadlineAt: deadline.toISOString(), body: fixture.body }, { dedupe: false }));
    const [desk, guardian, butler] = fixture.recipients;
    if (!desk || !guardian || !butler) return fail('fixtures', fixture.recipients);
    const deskResult = readDeskMailbox(ctx.universeRoot, desk, start.getTime());
    if (deskResult.replied !== 1 || deskResult.failed.length) return fail('gate-desk-mailbox', deskResult);
    const entered: string[] = [];
    const llm = { complete: async (_system: string, user: string) => { if (!user.includes(fixture.body)) throw new Error('request absent from voice input'); return { text: JSON.stringify({ reply: fixture.reply, actions: [] }), model: fixture.model }; } };
    const memory = fileMemory(ctx.universeRoot);
    const commands = { probe: () => '', spawn: () => '', reap: () => '', route: () => '', escalate: () => '', proposeHands: () => '', demote: () => '' };
    await answerOwnInbox({ address: guardian, store, l0: fixture.sender, now: start, voice: async m => {
      entered.push(String(m.id));
      return guardianVoiceTurn(m, { now: start, probes: [], procs: new Map(), registry: new Map(), ready: null, hands: null }, { memory, llm, cmds: commands, soulText: '', goalText: '', budgetOk: true });
    } });
    const butlerPorts: ButlerPorts = { memory, merged: new Set(), sign: () => {}, readCell: () => null, freshFacts: () => new Map(), expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null };
    let butlerError = '';
    const butlerResult = await answerOwnInbox({ address: 'REVIEW-LOOP', store, l0: fixture.sender, now: start, voice: async m => {
      entered.push(String(m.id));
      try { return await voiceOnce({ view: { version: '', now: start, cells: [], prFacts: new Map(), hands: [], holds: [], blocks: [] }, ports: butlerPorts, llm }, m); }
      catch (error) { butlerError = String(error); throw error; }
    } });
    const replies = requests.map(m => store.listThread(m.id).filter(r => r.replyTo === m.id && r.from === m.to && r.to === fixture.sender));
    if (entered.length !== requests.length - 1 || replies.some(r => r.length !== 1 || !Number.isFinite(Date.parse(r[0]!.createdAt)) || Date.parse(r[0]!.createdAt) > deadline.getTime())) return fail('request-reply', { entered, replies, deadline: deadline.toISOString(), butlerResult, butlerError });
    const silent = store.post({ from: fixture.sender, to: fixture.recipients[0]!, kind: 'request', intent: 'request', needsAck: true, deadlineAt: deadline.toISOString(), body: fixture.body }, { dedupe: false });
    const late = new Date(deadline.getTime() + 1);
    const asks = overdueAsks(store.db, policy, late);
    const rows = unansweredRows(asks, policy, 'COS', late);
    if (asks.length !== 1 || asks[0]?.id !== silent.id || rows.length !== 1 || overdueAsks(store.db, policy, late, new Set([silent.id])).length !== 0) return fail('unanswered', { asks, rows });
    const card = readGraphBody('supervisor-auditor-agent').card;
    const numbers = card.policies as Record<string, number>;
    const fp = { ...fleetPolicy(k => { const value = numbers[k]; if (typeof value !== 'number') throw new Error(`missing ${k}`); return value; }), acct };
    const reading: FleetReading = { id: fixture.recipients[0]!.toLowerCase(), l0: fixture.sender, trigger: null, cadenceMin: null, level: 'live', tickAt: late.toISOString(), tickError: null, kpiState: 'ok', kpi: 0, breachSince: null, acted: 1, failed: 0, refused: 0, topRefusal: null, escalated: false, lessons: 0, acct: { opProxy: 0, effectRatio: 1, tickRun: 1, overdue: asks.length } };
    const member = { id: reading.id, l0: reading.l0, trigger: null, cadenceMin: null };
    const posts: Array<{ key: string; to: string; body: string }> = [];
    const post = (key: string, to: string, body: string) => { if (posts.some(p => p.key === key)) return null; posts.push({ key, to, body }); return posts.length; };
    const deps: FleetAuditDeps = {
      members: () => [member], reading: (_member, now) => ({ ...reading, tickAt: now.toISOString() }),
      acctPolicy: () => ({ policy: acct, error: null }),
      accountability: (_members, now) => new Map([[member.id, { opProxy: 0, effectRatio: 1, tickRun: 1, overdue: overdueAsks(store.db, policy, now).length }]]),
      refire: () => ({ ok: true, line: 'queued' }), post, bus: () => 'posted', notify: () => true,
    };
    const body = createFleetAuditBody({ stateRoot: ctx.universeRoot, card }, deps);
    const ports: AgentPorts = { memory: fileAgentMemory(ctx.universeRoot, card.id, card.supervisor), post, beat: () => {} };
    const tick = (now: Date) => tickAgent(card, body, ports, now, { graph: GRAPH_BODY_TICK, ...(card.policies ? { policies: card.policies } : {}) });
    await tick(late);
    const ledger = readFileSync(join(agentHome(ctx.universeRoot, card.id), 'audit', 'latest.md'), 'utf8');
    const violationRows = ledger.split('\n').filter(line => line.startsWith(`| ${member.id} `) && line.includes('미회신'));
    if (violationRows.length !== 1) return fail('kpi-unanswered-row', ledger);
    const later = new Date(late.getTime() + fp.rungWaitMin * 60_000);
    await tick(later);
    await tick(new Date(later.getTime() + fp.rungWaitMin * 60_000));
    const ownerCards = posts.filter(p => p.body.includes('[AUD · owner-card]'));
    const l0Cards = posts.filter(p => p.body.includes('[AUD · l0-hand]'));
    if (ownerCards.length !== 1 || l0Cards.length !== 1) return fail('audit-cards', posts);
    ctx.recorder.event('coord-op-request', { requests: requests.length, replies: replies.length, unanswered: rows.length, l0Cards: l0Cards.length });
    return { ok: true };
  } finally { store.close(); }
}

export const simWorldScenarios: SimWorldScenario[] = [{ id: 'COORD-OP-REQUEST-NO-REPLY', title: 'OP requests: linked replies, overdue KPI and L0 ladder', run }];
