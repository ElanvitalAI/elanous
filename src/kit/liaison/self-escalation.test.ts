// SELF-ESCALATION-GUARD (LANDING-HEAL-LOOP-DEAD-SELF-ESCALATE · 12-04 · mail #292299 TRAIN-MANAGER → TRAIN-MANAGER «KPI 위반 94분»):
// an escalation whose `to` is its `from` goes one step up the liaison map — statically (lint over agent.yaml) and at runtime
// (the shared loop-agent mail port · supervisorSeat). Literal fixture map here; one scan of the repo's agents at the end.
import { describe, expect, test } from 'bun:test';
import { DEFAULT_ORG } from '../../org/org-map.js';
import { escalationTarget, lintLiaisonMap, liveEscalationTarget, parseLiaisonMap, readLoopAgentFacts } from './index.js';

const MAP_TEXT = [
  'schema: liaison-map/1',
  'actors:',
  '  BOSS:  { kind: person, area: top, answerable: true, sla_min: 60, up: null }',
  '  HQ:    { kind: seat, area: hq, answerable: true, sla_min: 15, up: BOSS }',
  '  DESK:  { kind: loop, area: capacity, answerable: budget, sla_min: 10, up: HQ }',
  '  TRAIN: { kind: loop, area: trains, answerable: budget, sla_min: 15, up: DESK }',
  '  LONE:  { kind: loop, area: no parent, answerable: budget, sla_min: 15, up: LONE }',
  '',
].join('\n');
const parsed = parseLiaisonMap(MAP_TEXT);
const map = parsed.map!;

describe('escalationTarget (pure)', () => {
  test('the fixture map parses', () => { expect(parsed.errors).toEqual([]); });
  test('to = from → one step up the map', () => {
    expect(escalationTarget(map, 'TRAIN', 'TRAIN')).toEqual({ to: 'DESK', rerouted: true });
    expect(escalationTarget(map, 'train', 'TRAIN')).toEqual({ to: 'DESK', rerouted: true });
  });
  test('to ≠ from → unchanged', () => {
    expect(escalationTarget(map, 'TRAIN', 'HQ')).toEqual({ to: 'HQ', rerouted: false });
  });
  test('to = from with no other parent (self loop · unknown actor) → null (the caller falls back)', () => {
    expect(escalationTarget(map, 'LONE', 'LONE')).toBeNull();
    expect(escalationTarget(map, 'NOBODY', 'NOBODY')).toBeNull();
  });
  test('live wrapper: the map answer · else unchanged when not self', () => {
    expect(liveEscalationTarget('TRAIN', 'TRAIN', map)).toBe('DESK');
    expect(liveEscalationTarget('TRAIN', 'HQ', map)).toBe('HQ');
  });
});

describe('lint: liaison-self-escalation', () => {
  const base = { map, deadOrForwarded: new Map<string, string>(), orgSeats: [], targetKeys: [] };
  const agent = (address: string, l0: string | null) => ({ id: address.toLowerCase(), address, voices: [], kpis: {}, voicePerHour: 6, l0 });
  test('an agent whose L0 resolves to itself is an error', () => {
    const f = lintLiaisonMap({ ...base, loopAgents: [agent('TRAIN', 'TRAIN'), agent('DESK', 'HQ')] }).filter(x => x.code === 'liaison-self-escalation');
    expect(f.map(x => [x.level, x.message])).toEqual([['error', 'loop agent train (TRAIN): its L0 resolves to itself — an escalation must go one step up (supervisor.liaison: up → DESK)']]);
  });
  test('L0 by the map (supervisor.liaison: up → l0 null) is not a finding', () => {
    expect(lintLiaisonMap({ ...base, loopAgents: [agent('TRAIN', null)] }).filter(x => x.code === 'liaison-self-escalation')).toEqual([]);
  });
  test('the repo: no graphs/loop-agents agent escalates to itself under the default org duties', () => {
    const self = readLoopAgentFacts(undefined, d => DEFAULT_ORG.duties[d] ?? null).filter(l => l.l0 && l.l0.toUpperCase() === l.address.toUpperCase()).map(l => l.id);
    expect(self).toEqual([]);
  });
});
