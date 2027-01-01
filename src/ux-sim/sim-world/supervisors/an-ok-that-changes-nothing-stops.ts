import { join } from 'node:path';
import { parseCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { PARK_RETRY_H, tickAgent, type AgentBody, type AgentPorts } from '../../../loop-agent/runtime.js';
import { loadIncidentPolicy, readReadbacks } from '../../../kit/incident/index.js';
import type { SimWorldScenario } from '../types.js';

const yaml = `runtime: v2
id: sim-unchecked
address: SIM-UNCHECKED
supervisor: OP
soul: { name: Sim, role: fix, temperament: short, values: [evidence] }
subject: items
goal: fix items
kpi: { name: items, at_most: 0 }
done_when: [items == 0]
rights: { actions: [simrepair], never_auto: [], max_per_tick: 10, cooldown_min: 0 }
wake: { events: [item], max_wait_min: 1 }
escalate_after_min: 600
`;
const start = Date.parse('2026-12-31T00:00:00Z');
const iso = (minute: number) => new Date(start + minute * 60_000).toISOString();

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'AN-OK-THAT-CHANGES-NOTHING-STOPS',
  title: 'Unchecked ok actions stop when their subjects do not change',
  async run({ universeRoot, recorder }) {
    const failures: string[] = [];
    const check = (condition: boolean, message: string) => { if (!condition) failures.push(message); };
    const make = (name: string, ids: string[], checked = false) => {
      const root = join(universeRoot, name);
      const card = parseCard(yaml, 'test agent');
      const memory = fileAgentMemory(root, card.id, card.supervisor);
      const policy = loadIncidentPolicy().policy;
      if (!policy) throw new Error('incident policy unavailable');
      const posts: Array<{ to: string; body: string }> = [];
      const calls: Array<{ target: string; at: string }> = [];
      const states = new Map(ids.map(id => [id, 0]));
      const helpful = new Set<string>();
      let unreadable = false; let readbackCalls = 0;
      const ports: AgentPorts = { memory, beat: () => {}, ...(checked ? { incidents: { stateRoot: root, policy } } : {}),
        post: (_key, to, body) => { posts.push({ to, body }); return posts.length; } };
      const body: AgentBody = {
        observe: () => ({ kpi: ids.length, subjects: ids.map(id => ({ id, kind: 'item', summary: `remaining ${states.get(id)}` })), facts: [], ...(unreadable ? { unreadable: 'source offline' } : {}) }),
        plan: obs => obs.subjects.map(s => ({ action: 'simrepair', target: s.id, why: 'repair' })),
        actions: { simrepair: { describe: 'repair', run: (target, ctx) => {
          calls.push({ target, at: ctx.now.toISOString() });
          if (helpful.has(target)) states.set(target, states.get(target)! + 1);
          return { ok: true, line: 'ok', ...(checked ? { readback: { action: 'receipt', target, deadlineMin: 60 } } : {}) };
        } } },
        readback: () => { readbackCalls++; return true; },
      };
      return { memory, posts, calls, helpful, setUnreadable: (v: boolean) => { unreadable = v; },
        readbackCalls: () => readbackCalls, root,
        tick: (minute: number) => tickAgent(card, body, ports, new Date(start + minute * 60_000)) };
    };
    // Five ticks unchanged, then a separate improving subject alongside the parked one.
    const main = make('main', ['stuck', 'helped']);
    main.helpful.add('helped');
    for (let i = 0; i < 5; i++) await main.tick(i);
    const stuck = main.calls.filter(c => c.target === 'stuck');
    const helped = main.calls.filter(c => c.target === 'helped');
    const reports = main.posts.filter(p => p.body.includes('ok but unchanged'));
    check(stuck.length === 3 && stuck.every((c, i) => c.at === iso(i)), 'C1: three attempts and no fourth');
    check(reports.length === 1 && reports[0]!.to === 'OP' && reports[0]!.body.includes('simrepair') && reports[0]!.body.includes('stuck') && [0, 1, 2].every(i => reports[0]!.body.includes(iso(i))), 'C1: supervisor report');
    check(helped.length === 5, 'C2/E4/U1: improving subject remains free while other subject parks');
    await main.tick(3 + PARK_RETRY_H * 60);
    check(main.calls.filter(c => c.target === 'stuck').length === 4 && main.posts.filter(p => p.body.includes('ok but unchanged')).length === 1, 'E3: one retry after pause');
    // After the five-tick no-op phase, run an improving action on a fresh subject.
    const after = make('after-noop', ['new']);
    after.helpful.add('new');
    for (let i = 5; i < 10; i++) await after.tick(i);
    check(after.calls.length === 5 && after.posts.every(p => !p.body.includes('ok but unchanged')), 'U1: improving action after no-op phase');
    // An improvement following two unchanged outcomes must reset the existing streak.
    const reset = make('reset', ['x']);
    await reset.tick(0); await reset.tick(1);
    reset.helpful.add('x'); await reset.tick(2); reset.helpful.delete('x');
    await reset.tick(3); await reset.tick(4); await reset.tick(5);
    check(reset.calls.length === 6 && reset.posts.every(p => !p.body.includes('ok but unchanged')), 'C2: improvement resets earlier unchanged count');
    // An unreadable observation cannot consume a pending success or permit a new attempt.
    const unknown = make('unknown', ['x']);
    await unknown.tick(0); unknown.setUnreadable(true); await unknown.tick(1); await unknown.tick(2);
    check(unknown.calls.length === 1 && unknown.memory.readState().uncheckedActions?.['simrepair:x']?.times.length === 0, 'E2: unreadable is neither unchanged nor improvement');
    unknown.setUnreadable(false); await unknown.tick(3); await unknown.tick(4); await unknown.tick(5);
    check(unknown.calls.length === 3 && unknown.posts.filter(p => p.body.includes('ok but unchanged')).length === 1, 'E2: readable observation resumes count');
    const checked = make('checked', ['x'], true);
    for (let i = 0; i < 5; i++) await checked.tick(i);
    const rows = readReadbacks(checked.root);
    check(checked.calls.length === 5 && checked.readbackCalls() > 0 && rows.some(r => r.state === 'met') && checked.posts.every(p => !p.body.includes('ok but unchanged')), 'E1: existing readback path');
    recorder.event('unchecked-action.observed', { stuck, helped, reports, resetCalls: reset.calls, unreadableCalls: unknown.calls, checkedCalls: checked.calls, readbackStates: rows.map(r => r.state), failures });
    return failures.length ? { ok: false, reason: 'scene assertions failed', diff: failures.join('; ') } : { ok: true };
  },
}];
