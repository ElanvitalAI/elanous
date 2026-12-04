// Done-when 1: organ.yaml preserves the design member's need: visual.
// Done-when 2: a visual need produces a Jev-chosen brain.chosen event with candidates, cost and window remaining.
// Done-when 3: a blocked chosen family produces a separate brain.fallback event.
// Done-when 4: one intentional choice and one fallback produce choice/fallback KPI counts of 1/1.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseOrganSpec } from '../../../kit/elan-organ/spec.js';
import { elanBrain, parseBrainFamilies } from '../../../kit/elan-organ/brain.js';
import { driveLiveOrgan, type LiveOrganDeps } from '../../../kit/elan-organ/live.js';
import { emptyBoard, organTick, type OrganState } from '../../../kit/elan-organ/tick.js';
import type { LoopVoicePolicy } from '../../../loop-agent/role-llm.js';
import type { SimWorldScenario } from '../types.js';

const ORGAN = `apiVersion: elanous/elan-organ@1
id: visual-test
title: Visual test
goal: Design an image
level: live
priority: $policies.one
members:
  - { role: convener, kind: resident, agent: dsp, duty: convene }
  - { role: doctor, kind: resident, agent: run-doctor, duty: heal }
  - { role: design, kind: task, template: designer, isolation: none, max: $policies.one, need: visual, brain: brain-high, duty: design }
form: { source: test, units_at_least: $policies.one, window_min: $policies.window }
dissolve: { when_all_done: true, on_budget_exhausted: true, idle_min: $policies.window }
budget: { elan_runs_max: $policies.runs, wall_min: $policies.window }
members_fresh_min: $policies.window
captain: { order: [convener, design, doctor] }
verbs: [{ verb: research }]
supervisor: { ref: captain, arg: { max_edits: $policies.one, allowed_kinds: [agent], authority: [repair] } }
signals: { topics: [organ.formed], subscribers: [convener, design] }
contract:
  kpis: [{ name: organ_backlog, at_most: $policies.zero }]
  organs: { organ_backlog: [split, resplit] }
policies: { one: 1, zero: 0, runs: 4, window: 60 }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-BRAIN-BY-ROLE',
  title: 'Role needs drive an evidence-backed brain choice and separate fallback',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'role-brain');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'organ.yaml'), ORGAN);
    const parsed = parseOrganSpec(readFileSync(join(dir, 'organ.yaml'), 'utf8'));
    if (!parsed.spec) return { ok: false, diff: `fixture refused: ${parsed.errors.join('; ')}`, reason: 'fixture refused' };
    const spec = parsed.spec;
    const family = parseBrainFamilies(`apiVersion: elanous/elan-organ-brains@1\nfamilies:\n  first: { family: first, channel: native, prefix: '' }\n  second: { family: second, channel: native, prefix: '' }\n`).families;
    if (!family) throw new Error('invalid fake family fixture');
    const policy: LoopVoicePolicy = { steps: ['route:first', 'route:second'], grades: { 'brain-high': ['route:first', 'route:second'] }, agents: {}, condition: { fullAt: null, maxAgeMin: null } };
    const routes: Record<string, { provider: string; modelId: string }> = { first: { provider: 'first', modelId: 'vision-a' }, second: { provider: 'second', modelId: 'vision-b' } };
    // Fake supply facts are deliberately distinct: the current selector has no port for these facts.
    writeFileSync(join(dir, 'supply.json'), JSON.stringify([{ route: 'first', cost: 2, windowRemaining: 10 }, { route: 'second', cost: 1, windowRemaining: 30 }]));
    const events: Array<Record<string, unknown>> = [];
    for (const blocked of [new Set<string>(), new Set(['first'])]) {
      let state: OrganState | null = null;
      let board = emptyBoard();
      let clock = 0;
      const deps: LiveOrganDeps = {
        door: { async open(_need, _brain, start) { const h = await start(); return 'refused' in h ? h : { body: `body:${h.elan}`, handle: h }; }, release() {} },
        async start(req) { return { elan: `elan-${req.lease}`, done: Promise.resolve({ verdict: 'done', reason: 'done', artifacts: [] }) }; },
        brainOf: need => elanBrain({ member: need.brain, agent: need.template ?? 'designer' }, policy, id => routes[id] ?? null, family, blocked),
        async tick(facts, now, tickDeps) { const result = await organTick(spec, state, facts, board, now, tickDeps); state = result.state; board = result.board; return result; },
        emit(line) { events.push(line); ctx.recorder.event('organ.event', { ...line }); },
        now: () => new Date(Date.parse('2026-12-04T00:00:00Z') + clock++ * 1000),
        sleep: async () => {},
      };
      ctx.recorder.step(blocked.size ? 'blocked-family' : 'intentional-choice');
      await driveLiveOrgan({ spec, units: [{ id: 'image', role: 'design', goal: 'make an image' }], maxTicks: 20, tickEveryMs: 1 }, deps);
    }
    const member = spec.members.find(m => m.role === 'design') as unknown as Record<string, unknown> | undefined;
    const chosen = events.filter(e => e.type === 'brain.chosen');
    const fallback = events.filter(e => e.type === 'brain.fallback');
    const checks = [
      { reason: 'organ member need is not preserved', ok: member?.need === 'visual' },
      { reason: 'no evidence-backed brain.chosen event', ok: chosen.some(e => e.need === 'visual' && Array.isArray(e.candidates) && e.candidates.length === 2 && e.cost === 2 && e.windowRemaining === 10 && e.by === 'jev') },
      { reason: 'no separate brain.fallback event', ok: fallback.some(e => e.need === 'visual' && e.route === 'second') },
      { reason: 'intentional choice and fallback KPI counts are not 1/1', ok: events.some(e => e.type === 'brain.kpi' && e.chosen === 1 && e.fallback === 1) },
    ];
    for (const check of checks) ctx.recorder.event('role-brain.check', check);
    const first = checks.find(check => !check.ok);
    return first ? { ok: false, diff: first.reason, reason: first.reason } : { ok: true };
  },
}];
