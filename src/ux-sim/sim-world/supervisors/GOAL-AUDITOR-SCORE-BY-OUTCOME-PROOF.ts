import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { strict as assert } from 'node:assert';
import { createFleetAuditBody, liveFleetAuditDeps, type FleetAuditDeps } from '../../../loop-agent/v3/fleet-audit-kind.js';
import { readGraphBody, GRAPH_BODY_TICK } from '../../../loop-agent/v3/graph-body.js';
import { fileAgentMemory, agentHome } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { selfBreachLogPath } from '../../../kit/elan-organ/lever-pulls.js';
import { outcomePolicy, readOutcomes } from '../../../kit/fleet-audit/outcomes.js';
import { readAuditMemory, readFleetReading, type FleetMember } from '../../../kit/fleet-audit/index.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { seedAgent } from './fleet-audit.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'GOAL-AUDITOR-SCORE-BY-OUTCOME-PROOF';
const T = Date.parse('2026-12-22T00:45:00Z');
const at = (m: number) => new Date(T + m * 60000);
const put = (p: string, data: unknown) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, JSON.stringify(data)); };
export const simWorldScenarios: readonly SimWorldScenario[] = ['core', 'stale-host-loss', 'deadline-retry'].map(mode => ({
  id: mode === 'core' ? ID : `${ID}-${mode}`,
  title: `Auditor outcome enforcement: ${mode}`,
  async run(ctx) {
    const root = join(ctx.universeRoot, mode); const policy = outcomePolicy();
    put(selfBreachLogPath(root, 'guardian'), { at: at(-25 * 60).toISOString(), result: 'held' });
    const card = readGraphBody('supervisor-auditor-agent').card;
    const members: FleetMember[] = ['guardian', 'train-manager', 'review-loop', 'fleet-conductor', 'healthy', 'missing', 'repeat', 'watchers-check'].map(id => ({ id, l0: 'TC', trigger: null, cadenceMin: 15 }));
    let nowMin = 0, stale = false, recovered = false, failPost = mode === 'deadline-retry';
    const mail: Array<{ key: string; to: string; body: string }> = [];
    const post: FleetAuditDeps['post'] = (key, to, body) => {
      if (failPost && key.startsWith('outcome:') && to === 'TC') return false;
      if (mail.some(m => m.key === key)) return null;
      mail.push({ key, to, body }); return mail.length;
    };
    const hosts = (): HostFact[] => [2, 0.2].map((load, i) => ({ host: `sim-worker-${i}`, ncpu: 10, load1: recovered ? 2 : load * 10,
      loadAt: at(stale ? -100 : nowMin).toISOString(), readiness: { verdict: 'ready', at: at(nowMin).toISOString(), failed: [] },
      roles: ['test'], paid: false, paidApproved: false, hq: false, health: 'healthy', registryHealth: i ? 'degraded' : 'ready', priority: 1, source: 'ledger', note: null }));
    const live = liveFleetAuditDeps({ stateRoot: root, card });
    const deps: FleetAuditDeps = { members: () => members, reading: (m, n, w) => readFleetReading(root, m, n, w),
      independent: n => readOutcomes(root, n, policy, hosts), answered: live.answered,
      refire: () => ({ ok: true, line: 'queued' }), bus: () => 'posted', notify: () => true, post };
    const tick = async (min: number) => {
      nowMin = min;
      for (const m of members) seedAgent(root, { id: m.id, l0: m.l0, tickAgoMin: 1, kpiOk: m.id !== 'watchers-check',
        breachAgoMin: 1, lessons: 1, journal: m.id === 'repeat' ? [1, 2, 3].map(agoMin => ({ status: 'refused' as const, what: 'catalog-empty', agoMin })) : [] }, +at(min));
      const missing = fileAgentMemory(root, 'missing', 'TC'); const state = missing.readState();
      missing.writeState({ ...state, lastKpi: null, kpiOk: true, kpiHistory: [] });
      put(join(root, 'gate-desk/last-scale.json'), { at: at(stale ? -100 : min).toISOString(), lanes: [{ queued: recovered ? 0 : 1658, room: 15, oldestAgeMin: 428, targetMin: 10 }] });
      put(join(root, 'stage-capacity/latest.json'), { at: at(min).toISOString(), stages: [{ id: 'land', value: recovered ? 30 : 0, target: 30 }, { id: 'review', value: recovered ? 10 : 0, target: 10 }] });
      mkdirSync(join(root, 'loop-agents/fleet-conductor'), { recursive: true });
      writeFileSync(join(root, 'loop-agents/fleet-conductor/events.jsonl'), JSON.stringify({ ts: at(min).toISOString(), kind: 'place-tick', placed: recovered ? 1 : 0 }) + '\n');
      // Recreate the body each tick: deduplication and deadlines must survive restart.
      const body = createFleetAuditBody({ stateRoot: root, card }, deps);
      await tickAgent(card, body, { memory: fileAgentMemory(root, card.id, card.supervisor), post: (k, to, b, kind) => { const r = post(k, to, b, kind ?? 'info'); if (r === false) throw new Error('delivery failed'); return r; }, beat: () => {} }, at(min), { graph: GRAPH_BODY_TICK, policies: card.policies });
      return readAuditMemory(agentHome(root, card.id));
    };
    try {
      const first = await tick(0);
      const ledger = () => readFileSync(join(agentHome(root, card.id), 'audit/latest.md'), 'utf8');
      assert(first.curScores.guardian! <= policy.cap, 'guardian must fail despite its green claim');
      assert(first.curScores.healthy! > policy.cap, 'healthy organ must retain its score');
      for (const id of ['train-manager', 'review-loop', 'fleet-conductor', 'missing', 'repeat', 'watchers-check']) assert(first.curScores[id]! <= policy.cap, `${id} must fail`);
      assert.match(ledger(), /FALSE-GREEN.*queued_while_room.*load_spread/);
      assert.match(ledger(), /No self-breach rows in 24h/);
      assert.match(ledger(), /actions 0\/0/);
      const cards = () => mail.filter(m => m.key.startsWith('outcome:guardian:'));
      if (mode === 'core') {
        assert.equal(cards().length, 2); assert(cards().every(m => m.body.includes('deadline=') && m.body.includes('owner=TC')));
        await tick(1); assert.equal(cards().length, 2, 'same finding must not be re-sent');
        await tick(policy.deadline + 1); await tick(policy.deadline + 2);
        assert.equal(cards().filter(m => m.key.endsWith(':escalated')).length, 1);
        recovered = true; const healed = await tick(policy.deadline + 3);
        for (const id of Object.keys(policy.areas)) { assert(healed.curScores[id]! > policy.cap, `${id} recovery must restore score`); assert(!healed.findings?.[id]); }
      } else if (mode === 'stale-host-loss') {
        stale = true; const next = await tick(2);
        assert(next.curScores.guardian! <= policy.cap); assert.match(ledger(), /Independent evidence unmeasured/);
        assert.equal(cards().length, 2, 'stale evidence must not clear or recreate a finding');
        assert.equal(next.findings?.guardian?.at, first.findings?.guardian?.at);
      } else {
        assert.equal(cards().length, 1); failPost = false; await tick(2); assert.equal(cards().length, 2);
        // An actual threaded reply in the existing message read door stops deadline escalation.
        const store = new MsgStore(join(root, 'msg/messages.db'), { addressBook: null, cosDoor: null, batonDir: null, incidentStateRoot: null, now: () => at(3) });
        const q = store.post({ from: card.address, to: 'TC', body: cards().find(m => m.to === 'TC')!.body });
        store.post({ from: 'TC', to: card.address, body: 'Repair underway; independent verification pending.', replyTo: q.id }); store.close();
        await tick(policy.deadline + 1); assert.equal(cards().filter(m => m.key.endsWith(':escalated')).length, 0);
        assert(readAuditMemory(agentHome(root, card.id)).findings?.guardian?.answered);
      }
      ctx.recorder.event('auditor.outcome-proof', { mode, scores: first.curScores, findingCards: cards().length });
      return { ok: true };
    } catch (e) { return { ok: false, diff: String(e) }; }
  },
}));
