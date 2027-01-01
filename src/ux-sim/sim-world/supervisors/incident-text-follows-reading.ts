import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { liveAutoResolveFacts } from '../../../kit/incident/live.js';
import { loadIncidentPolicy, raise, readIncidents, tick, type IncidentNotice, type IncidentIo } from '../../../kit/incident/index.js';
import type { SimWorldScenario } from '../types.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentBody } from '../../../loop-agent/runtime.js';
import { withElanOrgans } from '../../../kit/elan-resident/index.js';
import { liveOwnerContract } from '../../../kit/pipeline-check/owner-contract.js';

import { runListedElan } from '../../../kit/elan-resident/declared.js';
import type { ElanResidentSpec } from '../../../kit/elan-resident/index.js';
import type { AgentKpi } from '../../../loop-agent/v3/agent-yaml.js';
import { simWorldFailure } from '../types.js';
const spec: ElanResidentSpec = { selfCheck: { afterMin: 1 }, brain: null, contract: { organs: { capsules: [], branches: [] }, silenceBusEveryMin: 60, activationGraceMin: 30, repairTo: 'RUN-DOCTOR' } };
const kpis: AgentKpi[] = [
  { name: 'capsules', dir: 'at_least', target: 2, unit: '', ref: null, from: 'value', fromFile: 'capsules.json' },
  { name: 'branches', dir: 'at_least', target: 100, unit: '', ref: null, from: 'value', fromFile: 'branches.json' },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'INCIDENT-TEXT-FOLLOWS-READING', title: 'Incident text follows current readings',
  async run(ctx) {
    const loadedPolicy = loadIncidentPolicy().policy;
    assert(loadedPolicy);
    const policy = { ...loadedPolicy, elnOp: 'TEST-OWNER' };
    assert(policy);
    const notices: IncidentNotice[] = [];
    let healthy: boolean | null = false;
    const io = { stateRoot: join(ctx.universeRoot, `incident-reading-${ctx.engine}-${ctx.seed}`), policy,
      crownDecides: () => false, notify: (n: IncidentNotice) => { notices.push(n); },
      facts: { kpiOk: () => healthy, hostGone: () => null, readbackMet: () => null } };
    const key = 'elan-contradiction:sample:acted-0';
    const t0 = new Date('2026-12-20T22:51:00Z');
    const t1 = new Date('2026-12-22T23:22:00Z');
    assert.equal(raise(io, { key, owner: policy.elnOp, by: 'SAMPLE', detail: 'capsules 0; branches 10; measured 2026-12-20T22:51:00.000Z' }, t0).outcome, 'opened');
    assert.equal(notices[0]!.body.includes('CROWN'), false, 'non-decision expiry omits CROWN');
    assert.equal(raise(io, { key, owner: policy.elnOp, by: 'SAMPLE', detail: 'capsules 1; branches 74; measured 2026-12-22T23:22:00.000Z' }, t1).outcome, 'merged');
    const current = readIncidents(io)[0]!;
    assert.equal(current.meta.detail, 'capsules 1; branches 74; measured 2026-12-22T23:22:00.000Z', 'latest reading survives ledger reload');
    healthy = null;
    tick(io, t1);
    assert.equal(notices.at(-1)!.body.includes('capsules 1; branches 74; measured 2026-12-22T23:22:00.000Z'), true, 'reminder contains latest measured values and time');
    assert.notEqual(readIncidents(io)[0]!.state, 'resolved', 'unknown is not healthy');
    healthy = true;
    tick(io, new Date('2026-12-22T23:23:00Z'));
    assert.equal(readIncidents(io)[0]!.state, 'resolved', 'confirmed recovery closes');

    const root = join(ctx.universeRoot, `stage-reading-${ctx.engine}-${ctx.seed}`);
    const dir = join(root, 'pipeline-check'); mkdirSync(dir, { recursive: true });
    let clock = new Date('2026-12-22T23:22:00Z');
    const real = { stateRoot: root, policy, facts: liveAutoResolveFacts(root, { now: () => clock }) };
    const stageKey = 'elan-contradiction:run-doctor:contract-breach+contract-breach';
    assert.equal(raise(real, { key: stageKey, owner: 'OP', by: 'RUN-DOCTOR', detail: 'capsules 0; branches 10' }, clock).outcome, 'opened');
    const measure = (capsules: number | null, op_branches_new: number | null) => {
      clock = new Date(clock.getTime() + 60_000);
      writeFileSync(join(dir, 'last.json'), JSON.stringify({ row: { at: clock.toISOString() }, facts: { measures: { capsules, op_branches_new } } }));
      tick(real, clock);
      return readIncidents(real)[0]!.state;
    };
    const unmeasured = measure(7, null);
    const breached = measure(7, 10);
    const recovered = measure(7, 20);
    assert.notEqual(unmeasured, 'resolved', 'unmeasured stage row keeps incident open');
    assert.notEqual(breached, 'resolved', 'breached stage row keeps incident open');
    assert.equal(recovered, 'resolved', 'all measured stage rows healthy close the incident');
    assert.ok(unmeasured !== 'resolved' && breached !== 'resolved', 'incomplete actual readings must not close the incident');
    assert.ok(notices.at(-1)!.body.includes('capsules 1; branches 74; measured 2026-12-22T23:22:00.000Z') && !notices[0]!.body.includes('CROWN') && recovered === 'resolved', 'current reminder, all-healthy closure, and no CROWN without a decision');
    // Real resident -> loop tick -> incident ledger and notification, with only the measurement and clock faked.
    const liveRoot = join(ctx.universeRoot, `resident-incident-${ctx.engine}-${ctx.seed}`);
    const liveDir = join(liveRoot, 'pipeline-check'); mkdirSync(liveDir, { recursive: true });
    const card = { ...loadCard('run-doctor'), supervisor: 'TEST-OWNER' };
    const memory = fileAgentMemory(liveRoot, card.id, card.supervisor);
    const delivered: IncidentNotice[] = [];
    let now = new Date('2026-12-20T22:51:00.000Z');
    const incidents = { stateRoot: liveRoot, policy, crownDecides: () => false, notify: (n: IncidentNotice) => { delivered.push(n); }, facts: liveAutoResolveFacts(liveRoot, { now: () => now }) };
    const inner: AgentBody = { observe: () => ({ kpi: 1, subjects: [], facts: [], elan: { demand: 0, demandLine: 'none', choices: [] } }) as never, plan: () => [], actions: {} };
    const body = withElanOrgans(inner, { selfCheck: { afterMin: 1000000 }, brain: null }, { agentId: card.id, existence: 'test', brain: () => null, stageContract: time => liveOwnerContract(liveRoot, 'RUN-DOCTOR', time) });
    const ports = { memory, post: () => 1, beat: () => {}, llm: null, incidents };
    const runReading = async (iso: string, capsules: number | null, branches: number | null) => {
      now = new Date(iso);
      writeFileSync(join(liveDir, 'last.json'), JSON.stringify({ row: { at: iso }, facts: { measures: { capsules, op_branches_new: branches } } }));
      return tickAgent(card, body, ports, now);
    };
    const firstTick = await runReading('2026-12-20T22:51:00.000Z', 0, 10);
    assert.equal(readIncidents(incidents).length, 1, 'real loop opens the detected incident');
    assert.ok(delivered[0]!.body.includes('capsules 0') && delivered[0]!.body.includes('op_branches_new 10'), 'first notice contains initial measurements');
    const noticesBeforeRepeat = delivered.length;
    const repeatTick = await runReading('2026-12-22T23:22:00.000Z', 1, 11);
    assert.ok(delivered.length > noticesBeforeRepeat, 'repeat tick emits a fresh reminder');
    assert.equal(readIncidents(incidents).length, 1, 'repeat is the same incident');
    assert.ok(delivered.length >= 2 && delivered.at(-1)!.body.includes('capsules 1') && delivered.at(-1)!.body.includes('op_branches_new 11') && delivered.at(-1)!.body.includes('2026-12-22T23:22:00.000Z') && !delivered.at(-1)!.body.includes('capsules 0') && delivered.every(n => !n.body.includes('CROWN')), 'real repeated tick sends the latest measured rows and time without CROWN');
    const reminder = delivered.at(-1)!.body;
    const partialTick = await runReading('2026-12-22T23:23:00.000Z', 7, null);
    const partialState: string = readIncidents(incidents)[0]!.state;
    {
    assert.ok(!partialTick.error && partialState !== 'resolved', 'real tick reports no error but keeps an unmeasured incident open');
    }
    const breachedTick = await runReading('2026-12-22T23:24:00.000Z', 7, 10);
    const breachedState: string = readIncidents(incidents)[0]!.state;
    {
    assert.ok(!breachedTick.error && breachedState !== 'resolved', 'real tick reports no error but keeps a breached incident open');
    }
    {
    assert.ok(!partialTick.error && !breachedTick.error && partialState !== 'resolved' && breachedState !== 'resolved', 'real ticks keep incomplete and breached readings open without reporting errors');
    }
    const healthyTick = await runReading('2026-12-22T23:25:00.000Z', 7, 20);
    const finalState = readIncidents(incidents)[0]!.state;
    assert.ok(!healthyTick.error && finalState === 'resolved' && reminder.includes('capsules 1') && reminder.includes('op_branches_new 11') && reminder.includes('2026-12-22T23:22:00.000Z') && !reminder.includes('capsules 0') && delivered.every(n => !n.body.includes('CROWN')), 'live loop refreshes the reminder, closes all-healthy rows, and never prints CROWN for non-decisions');
    assert.ok([firstTick, repeatTick, partialTick, breachedTick, healthyTick].every(t => t.level !== 'shadow' && !t.error) && firstTick.at === '2026-12-20T22:51:00.000Z' && repeatTick.at === '2026-12-22T23:22:00.000Z' && delivered.length >= 2 && reminder.includes('capsules 1') && reminder.includes('op_branches_new 11') && reminder.includes('2026-12-22T23:22:00.000Z') && !reminder.includes('capsules 0') && delivered.every(n => !n.body.includes('CROWN')) && partialState !== 'resolved' && breachedState !== 'resolved' && finalState === 'resolved', 'synthetic readings enter real non-shadow ticks and produce the complete incident lifecycle');
    {
    const root = join(ctx.universeRoot, `${ctx.engine}-${ctx.seed}`); const home = join(root, 'loop-agents', 'sample'); mkdirSync(home, { recursive: true });
    const notices: IncidentNotice[] = [];
    const policy = loadIncidentPolicy().policy!;
    let clock = new Date('2026-12-20T22:51:00Z');
    const io: IncidentIo = { stateRoot: root, policy, notify: n => { notices.push(n); }, crownDecides: () => false, facts: liveAutoResolveFacts(root, { now: () => clock }) };
    const sweep = (at: string) => { clock = new Date(at); return tick(io, clock); };
    const key = 'elan-contradiction:sample:acted-0';
    const measure = (file: string, at: string, value: number | null) => writeFileSync(join(home, `${file}.json`), JSON.stringify({ at, value }));
    const pass = async (at: string) => {
      const messages: string[] = [];
      await runListedElan({ agentId: 'sample', address: 'SAMPLE', supervisor: 'TC-H-AX-3', stateRoot: root, home, now: new Date(at), spec, kpis, actions: [], ran: [], maxAgeMin: 1000, deps: { agentId: 'sample', existence: 'sample', brain: () => null }, post: (_k, _to, body) => messages.push(body) });
      return messages;
    };
    measure('capsules', '2026-12-20T22:51:00Z', 0); measure('branches', '2026-12-20T22:51:00Z', 10);
    await pass('2026-12-20T22:51:00Z');
    const first = await pass('2026-12-20T22:53:00Z');
    if (!first.length) return simWorldFailure('resident did not produce initial incident');
    raise(io, { key, owner: 'TC-H-AX-3', by: 'SAMPLE', severity: 'P0', detail: first[0]! }, new Date('2026-12-20T22:53:00Z'));
    measure('capsules', '2026-12-20T22:54:00Z', 1); measure('branches', '2026-12-20T22:55:00Z', 74);
    const second = await pass('2026-12-20T22:56:00Z');
    if (!second.length) return simWorldFailure('resident did not produce repeat incident');
    raise(io, { key, owner: 'TC-H-AX-3', by: 'SAMPLE', severity: 'P0', detail: second[0]! }, new Date('2026-12-20T22:56:00Z'));
    sweep('2026-12-20T23:08:00Z');
    const body = notices.at(-1)?.body ?? '';
    if (!body.includes('capsules 1 (measured 2026-12-20T22:54:00.000Z)') || !body.includes('branches 74 (measured 2026-12-20T22:55:00.000Z)')) return simWorldFailure('re-notification must show both current measurements and source timestamps', body);
    sweep('2026-12-20T23:23:00Z');
    if ((notices.at(-1)?.body ?? '').includes('CROWN')) return simWorldFailure('non-decision expiry must not name CROWN', notices.at(-1)?.body);
    measure('capsules', '2026-12-20T23:24:00Z', 2); measure('branches', '2026-12-20T23:24:00Z', null); await pass('2026-12-20T23:24:00Z');
    sweep('2026-12-20T23:25:00Z');
    if (readIncidents(io)[0]?.state === 'resolved') return simWorldFailure('unknown row must not close incident');
    measure('branches', '2026-12-20T23:26:00Z', 100); await pass('2026-12-20T23:26:00Z'); sweep('2026-12-20T23:27:00Z');
    if (readIncidents(io)[0]?.state !== 'resolved') return simWorldFailure('all monitored rows normal must close incident', JSON.stringify(readIncidents(io)[0]));
    }
    return { ok: true };
  },
}];
