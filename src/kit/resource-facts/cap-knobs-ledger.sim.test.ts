// GUARDIAN-CAPACITY-KNOBS-IN-LEDGER (0.4.14 P0 · 대표 12-13 16:4x «로컬 msb1 을 검사 후보로 — 리터럴 구조가 문제 · DB 로 컨트롤 · PR 이
// 나가는 게 문제») — today's facts replayed through the real write door and the real readers, on a temp world ledger.
// Before: moving msb1 back into the land tsc pool / desk lanes took a PR (#46002). After: GUARDIAN writes knobs on msb1's registry
// row (`eln world host set msb1 --cap load_line=1 --cap min_free_cores=1 --by GUARDIAN --reason …`) and the next pick reads them.
// Facts = the 12-13 07:16Z guardian pulse (msb1 32c load1 29.17 · 322 GB free · minim5 18c 16.19 · 17 GB · m7g spot 24.5 GB).
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadHostTagSchema } from './host-tags.js';
import { resetResourceFactsCache, resourceFacts } from './facts.js';
import { eligibility, hostsFor } from './route.js';
import { loadCapacityPolicy } from './capacity.js';
import { KNOB, resolveKnob } from './cap-knobs.js';
import type { HostFact, ResourceFacts } from './types.js';
import { writeHost, type HostWrite } from '../../resource-ledger/host-registry.js';
import { readResourceLedger } from '../../resource-ledger/resource-ledger.js';
import { liveCapacityRanking, type CapacitySource } from '../../land-graph/land-check-hosts.js';
import { hostSlots, loadLandChecksPolicy, memFloorGb, orderByTscMemory } from '../../land-graph/land-checks-remote.js';
import { capacityRubric, loadCapacityRubricPolicy, runCapacityRubric, type RubricInput } from '../../res-graphs/capacity-rubric.js';
import { laneRoomByHost } from '../gate-desk/live.js';
import { ledgerRulesOutIn } from '../../land-graph/train/live.js';
import type { LaneHost } from '../stage-slots/index.js';
import { resRoot } from '../../res-graphs/burst.js';
import { liveWriteRows } from '../host-readiness/live.js';

const schema = loadHostTagSchema();
const NOW = new Date('2026-12-13T07:25:00Z');
const AT = '2026-12-13T07:16:40Z';
const SPOT_15G = 'spot-aws-12131519-f21bcbbd';
const SPOT_30G = 'spot-aws-12131203-29be6971';
// The guardian pulse of 12-13 07:16Z (load · cores · free RAM) — overlaid on the registry rows the ledger folds.
const PULSE: Record<string, { ncpu: number; load1: number; memAvailGb: number }> = {
  'msb1': { ncpu: 32, load1: 29.17, memAvailGb: 322 },
  'minim5': { ncpu: 18, load1: 16.19, memAvailGb: 17 },
  [SPOT_30G]: { ncpu: 8, load1: 1.7, memAvailGb: 24.5 },
  [SPOT_15G]: { ncpu: 8, load1: 0.4, memAvailGb: 2.6 },
};
let dir: string; let ledger: string; let policy: string;
const door = (x: Partial<HostWrite> & Pick<HostWrite, 'op' | 'host'>) => writeHost({ by: 'GUARDIAN', reason: '12-13 replay', ...x }, { ledgerPath: ledger, now: NOW, schema });
const facts = (): ResourceFacts => {
  resetResourceFactsCache();
  const f = resourceFacts({ ledgerPath: ledger, policyFile: policy, now: NOW });
  return { ...f, hosts: f.hosts.map(h => (PULSE[h.host] ? { ...h, ...PULSE[h.host], loadAt: AT, health: 'healthy' as const } : h)) };
};
const tscSource = (): CapacitySource => {
  const f = facts();
  return { resourceFacts: () => f, hostsFor: () => hostsFor('tsc', { facts: f, capacity: null, probe: host => ({ host, reachable: true, load1: 1, ncpu: 4, diskFreeMb: 50_000 }) }) };
};
const fact = (host: string): HostFact => facts().hosts.find(h => h.host === host)!;
const kb = (gb: number): number => Math.round(gb * 1048576);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cap-knobs-'));
  ledger = join(dir, 'events.jsonl'); policy = join(dir, 'policy.json');
  writeFileSync(ledger, ''); writeFileSync(policy, JSON.stringify({ hosts: {} }));
  for (const [host, tags] of [['msb1', ['role:gate', 'role:test', 'role:hand', 'os:macos']], ['minim5', ['role:gate', 'role:test', 'os:macos']],
    [SPOT_30G, ['role:gate', 'role:test', 'role:hand', 'os:linux']], [SPOT_15G, ['role:gate', 'role:test', 'role:hand', 'os:linux']]] as const) {
    expect(door({ op: 'add', host, kind: 'host', addTags: [...tags] }).result).toBe('applied');
    expect(door({ op: 'set', host, health: 'ready' }).result).toBe('applied');
  }
  // HOST-READINESS-GATE: the two spots passed GUARDIAN's readiness probe (a new relay host is placed only after it)
  liveWriteRows([SPOT_30G, SPOT_15G].map(host => ({ host, row: { verdict: 'ready' as const, at: new Date(NOW.getTime() + 1000).toISOString(), failed: [] } })), ledger, NOW); // measured after the health write
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); resetResourceFactsCache(); });

describe('GUARDIAN-CAPACITY-KNOBS-IN-LEDGER · 12-13 replay', () => {
  test('GUARDIAN writes msb1 load_line ⊕ min_free_cores on its row → the next land tsc pick ranks msb1 by room, not busy (no PR · one audited row)', () => {
    const pol = loadCapacityPolicy();
    const before = liveCapacityRanking(NOW.getTime(), tscSource(), pol);
    // before: msb1 busy on the YAML lines (free cores 2.8 < 4 · load/cpu 0.91 > 0.85) — 512 GB routed away
    expect(before.skipped.find(s => s.host === 'msb1')?.why).toMatch(/^free cores 2\.8 < 4/);
    expect(before.ordered.indexOf('msb1')).toBeGreaterThan(before.ordered.indexOf('minim5'));   // busy-last, behind minim5 (#46002)

    const w = door({ op: 'set', host: 'msb1', capacity: { [KNOB.loadLine]: 1.0, [KNOB.minFreeCores]: 1 }, reason: 'stranded: 322 GB free · macOS load counts disk-bound chmod' });
    expect(w.result).toBe('applied');
    const after = liveCapacityRanking(NOW.getTime(), tscSource(), pol);
    // msb1 now ranks by room (2.8 free cores) right after the idle 30 GB spot, ahead of the still-busy minim5
    expect(after.ordered.slice(0, 2)).toEqual([SPOT_30G, 'msb1']);
    expect(after.skipped.some(s => s.host === 'msb1' || s.host.includes('msb1'))).toBe(false);
    // minim5 (no knob) still judged by the YAML lines
    expect(after.skipped.find(s => s.host === 'minim5')?.why).toMatch(/^free cores/);

    // audit: one world-actor row by GUARDIAN with the reason and the knob values
    const rows = readResourceLedger(ledger).filter(e => e.event === 'world-actor' && e.actor.host === 'msb1');
    const last = rows[rows.length - 1]!;
    expect(last.event === 'world-actor' && last.by).toBe('GUARDIAN');
    expect(last.event === 'world-actor' && last.actor.meta).toMatchObject({ registryOp: 'set', registryReason: expect.stringContaining('stranded'), capacity: { load_line: 1, min_free_cores: 1 } }); // 출처: 내부 문서 `CONDUCTOR` (synthetic stranded-capacity fixture)
    // the same write again = noop (nothing appended)
    expect(door({ op: 'set', host: 'msb1', capacity: { [KNOB.loadLine]: 1.0, [KNOB.minFreeCores]: 1 }, reason: 'again' }).result).toBe('noop');
  });

  test('the same knob opens msb1 in the desk lanes — the real laneRoomByHost liveRoom runs', () => {
    const headroom = 0.6;   // the guardian's scale_headroom (agent.yaml) — the YAML default the knob replaces per host
    const lane = (): LaneHost[] => ['msb1', 'minim5'].map(h => { const f = fact(h); return { host: h, ok: true, why: '', capacity: null, active: 0, load1: f.load1 ?? null, ncpu: f.ncpu }; });
    const knobs = (host: string) => fact(host);
    const room = () => laneRoomByHost(lane(), headroom, 0.8, () => 8, knobs);
    expect(room()).toEqual([]);   // before: no desk room on either host
    door({ op: 'set', host: 'msb1', capacity: { [KNOB.loadLine]: 1.0 }, reason: 'desk room' });
    expect(room()).toEqual([{ host: 'msb1', free: 8, slotCap: 8 }]);
    expect(resolveKnob(fact('msb1'), KNOB.loadLine, headroom)).toEqual({ value: 1, source: 'ledger' });
    expect(resolveKnob(fact('minim5'), KNOB.loadLine, 0.8)).toEqual({ value: 0.8, source: 'yaml' });
  });

  test('mem_reserve_gb per host: a 32 GB free spot clears the tsc floor with its own reserve (37 GB YAML floor → 21 ⊕ 6)', async () => {
    const slots = loadLandChecksPolicy().slots!;
    const probe = async (_host: string) => ({ status: 0, stdout: `${kb(40)} ${kb(32)} 0 0` });
    const knobs = (host: string) => fact(host);
    expect((await orderByTscMemory([SPOT_30G], probe, slots, () => 'hand-spot', knobs)).short.map(s => s.host)).toEqual([SPOT_30G]);
    expect((await orderByTscMemory([SPOT_30G], probe, slots, () => 'gate-spot', knobs)).ordered).toEqual([SPOT_30G]);
    expect(door({ op: 'set', host: SPOT_30G, capacity: { [KNOB.memReserveGb]: 6 }, reason: 'gate-only spot · no seats' }).result).toBe('applied');
    expect(memFloorGb('tsc', hostSlots(slots, fact(SPOT_30G)))).toBe(27);
    expect((await orderByTscMemory([SPOT_30G], probe, slots, () => 'hand-spot', knobs)).ordered).toEqual([SPOT_30G]);
    expect(door({ op: 'set', host: SPOT_30G, capacity: { [KNOB.memReserveGb]: 16 }, reason: 'raise the reserve' }).result).toBe('applied');
    expect((await orderByTscMemory([SPOT_30G], probe, slots, () => 'gate-spot', knobs)).short.map(s => s.host)).toEqual([SPOT_30G]);
    expect(memFloorGb('tsc', hostSlots(slots, fact('msb1')))).toBe(37);   // no knob → the YAML floor
  });

  test('eligible.<purpose>: 0 takes the 15 GB spot out of the tsc pool (other purposes untouched) · 1 admits a host without the role · =- back to the tag', () => {
    expect(eligibility(fact(SPOT_15G), 'tsc').ok).toBe(true);
    expect(ledgerRulesOutIn(SPOT_15G, facts().hosts)).toBe(false);
    door({ op: 'set', host: SPOT_15G, capacity: { 'eligible.tsc': 0 }, reason: 'RAM 15 GB < tsc floor' });
    expect(eligibility(fact(SPOT_15G), 'tsc')).toMatchObject({ ok: false, why: 'ledger eligible.tsc=0' });
    // the land train's pinned policy pool and its shard re-pick read the same knob (terra #46009 r1)
    expect(ledgerRulesOutIn(SPOT_15G, facts().hosts)).toBe(true);
    expect(ledgerRulesOutIn(SPOT_30G, facts().hosts)).toBe(false);
    expect(eligibility(fact(SPOT_15G), 'test-run').why).not.toContain('eligible.tsc');   // other purposes untouched
    // the 30 GB spot has no review role — the knob admits it, the role rule stays for everyone else · `=-` (null) unsets it
    expect(eligibility(fact(SPOT_30G), 'review')).toMatchObject({ ok: false, why: 'no role review' });
    door({ op: 'set', host: SPOT_30G, capacity: { 'eligible.review': 1 }, reason: 'review overflow' });
    expect(eligibility(fact(SPOT_30G), 'review')).toMatchObject({ ok: true, why: expect.stringContaining('ledger eligible.review=1') });
    door({ op: 'set', host: SPOT_30G, capacity: { 'eligible.review': null }, reason: 'back to the role' });
    expect(eligibility(fact(SPOT_30G), 'review').ok).toBe(false);
  });

  test('range from YAML: out of range / unknown knob / unknown purpose refused whole (audited refusal row) · CROWN refused · OP only proposes', () => {
    const r = door({ op: 'set', host: 'msb1', capacity: { [KNOB.loadLine]: 5 }, reason: 'too high' });
    expect(r).toMatchObject({ result: 'refused', why: expect.stringContaining('load_line=5 outside [0.3, 1.5]') });
    expect(door({ op: 'set', host: 'msb1', capacity: { [KNOB.memReserveGb]: 1 }, reason: 'too low' }).result).toBe('refused');
    expect(door({ op: 'set', host: 'msb1', capacity: { 'eligible.nope': 1 }, reason: 'bad purpose' }).why).toContain('unknown capacity field «eligible.nope»');
    expect(door({ op: 'set', host: 'msb1', capacity: { 'eligible.tsc': 2 }, reason: 'not 0|1' }).result).toBe('refused');
    expect(door({ op: 'set', host: 'msb1', capacity: { 'eligible.tsc': 0.5 }, reason: 'a fraction' }).why).toContain('must be a whole number');
    expect(door({ op: 'set', host: 'msb1', capacity: { [KNOB.loadLine]: 1 }, by: 'CROWN', reason: 'hand' }).why).toContain('GUARDIAN only');
    expect(door({ op: 'set', host: 'msb1', capacity: { [KNOB.loadLine]: 1 }, by: 'OP', reason: 'hand' }).result).toBe('proposed');
    // a refused write leaves an existing value as it was
    door({ op: 'set', host: SPOT_30G, capacity: { 'eligible.tsc': 1 }, reason: 'pin' });
    expect(door({ op: 'set', host: SPOT_30G, capacity: { 'eligible.tsc': 0.5 }, reason: 'a fraction' }).result).toBe('refused');
    expect(fact(SPOT_30G).guardian?.capacity).toMatchObject({ 'eligible.tsc': 1 });
    // nothing applied: the row has no knob · every non-applied write is one proposal / refusal row
    expect(resolveKnob(fact('msb1'), KNOB.loadLine, 0.85).source).toBe('yaml');
    const props = readResourceLedger(ledger).filter(e => e.event === 'world-host-proposal' && e.host === 'msb1');
    expect(props.map(p => p.event === 'world-host-proposal' && p.result)).toEqual(['refused', 'refused', 'refused', 'refused', 'refused', 'refused', 'proposed']);
  });

  test('the capacity rubric (#46008) pulls the lever itself: stranded msb1 → knobs on its row · 15 GB gate spot → eligible.tsc=0 · next hour stranded ok', () => {
    const root = mkdtempSync(join(tmpdir(), 'cap-knobs-rubric-'));
    try {
      const pol = loadCapacityRubricPolicy();
      const input = (): RubricInput => ({
        trainLines: '', landLines: '', capacity: loadCapacityPolicy(), tscFloorGb: memFloorGb('tsc', loadLandChecksPolicy().slots!),
        facts: facts().hosts.map(h => ({ host: h.host, ncpu: h.ncpu, load1: h.load1 ?? null, loadAt: h.loadAt ?? null, memAvailGb: h.memAvailGb ?? null, health: h.health, hq: h.hq, guardian: h.guardian })),
        spots: [{ host: SPOT_15G, state: 'ready', roles: ['gate', 'test', 'hand'], why: 'onboarded linux-ubuntu/8c/15G' }],
      });
      const writeKnobs = (host: string, knobs: Readonly<Record<string, number>>, reason: string) => {
        const p = writeHost({ op: 'set', host, by: 'loop:guardian', reason, capacity: knobs }, { ledgerPath: ledger, now: NOW, schema });
        return { result: p.result, why: p.why };
      };
      const deps = { stateRoot: join(root, 'state'), root: resRoot(join(root, 'seat')), now: NOW, policy: pol, input, writeKnobs };
      const out = runCapacityRubric(deps) as { knobWrites: { host: string; result: string }[]; readings: { rule: string; state: string }[] };
      expect(out.knobWrites.map(k => `${k.host}:${k.result}`).sort()).toEqual(['msb1:applied', `${SPOT_15G}:applied`]);
      expect(fact('msb1').guardian?.capacity).toMatchObject({ load_line: 1, min_free_cores: 1 });
      expect(eligibility(fact(SPOT_15G), 'tsc').why).toBe('ledger eligible.tsc=0');
      // the writer of record is loop:guardian with the finding as the reason
      const rows = readResourceLedger(ledger).filter(e => e.event === 'world-actor' && e.actor.host === 'msb1');
      const last = rows[rows.length - 1]!;
      expect(last.event === 'world-actor' && [last.by, String(last.actor.meta?.registryReason)]).toEqual(['loop:guardian', expect.stringContaining('capacity-rubric:stranded_capacity')]);
      // next run reads the row: msb1 is no longer stranded · the spot write is a noop (no new row)
      const again = runCapacityRubric({ ...deps, now: new Date(NOW.getTime() + 3_600_000) }) as typeof out;
      expect(again.readings.find(r => r.rule === 'stranded_capacity')?.state).toBe('ok');
      expect(again.knobWrites.map(k => `${k.host}:${k.result}`)).toEqual([`${SPOT_15G}:noop`]);
      expect((again as unknown as { outcome: string }).outcome).toBe('ok');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('KNOB-KEPT-UNTIL: a line asked for until 17:00 is left alone until then, and judged again after it', () => {
    const root = mkdtempSync(join(tmpdir(), 'cap-knobs-kept-'));
    try {
      const until = new Date(NOW.getTime() + 4 * 3_600_000), writes: string[] = [];
      expect(door({ op: 'set', host: 'msb1', capacity: { load_line: 0.6, keep_until: until.getTime() / 1000 } }).result).toBe('applied');
      const input = (): RubricInput => ({
        trainLines: '', landLines: '', capacity: loadCapacityPolicy(), tscFloorGb: memFloorGb('tsc', loadLandChecksPolicy().slots!), spots: [],
        facts: facts().hosts.map(h => ({ host: h.host, ncpu: h.ncpu, load1: h.load1 ?? null, loadAt: h.loadAt ?? null, memAvailGb: h.memAvailGb ?? null, health: h.health, hq: h.hq, guardian: h.guardian })),
      });
      const run = (at: Date) => runCapacityRubric({ stateRoot: join(root, 'state'), root: resRoot(join(root, 'seat')), now: at, policy: loadCapacityRubricPolicy(), input,
        writeKnobs: (host, knobs) => { writes.push(`${host}:${JSON.stringify(knobs)}`); return { result: 'applied', why: 'sim' }; } }) as { readings: { rule: string; state: string; why: string }[] };
      // 17 minutes later, the run that put the line back on 12-23
      const early = run(new Date(NOW.getTime() + 17 * 60_000)).readings.find(r => r.rule === 'stranded_capacity')!;
      expect([early.state, early.why, writes]).toEqual(['ok', `stranded 0 · msb1 kept until ${until.toISOString()}`, []]);
      expect(fact('msb1').guardian?.capacity).toMatchObject({ load_line: 0.6 });
      // at the moment itself the rule holds again
      expect(run(until).readings.find(r => r.rule === 'stranded_capacity')?.state).toBe('warn');
      expect(writes).toEqual(['msb1:{"load_line":1,"min_free_cores":1}']);
      // a moment that is no whole number is refused whole, and the line with it
      expect(door({ op: 'set', host: 'minim5', capacity: { load_line: 0.6, keep_until: 1.5 } }).result).toBe('refused');
      expect(fact('minim5').guardian?.capacity ?? {}).not.toHaveProperty('load_line');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('a knob write the door refuses is not «ok»: outcome knob-refused · the prescription card names the refusal (terra #46009 r1)', () => {
    const root = mkdtempSync(join(tmpdir(), 'cap-knobs-refused-'));
    try {
      const input = (): RubricInput => ({
        trainLines: '', landLines: '', capacity: loadCapacityPolicy(), tscFloorGb: memFloorGb('tsc', loadLandChecksPolicy().slots!), spots: [],
        facts: facts().hosts.map(h => ({ host: h.host, ncpu: h.ncpu, load1: h.load1 ?? null, loadAt: h.loadAt ?? null, memAvailGb: h.memAvailGb ?? null, health: h.health, hq: h.hq, guardian: h.guardian })),
      });
      const stateRoot = join(root, 'state');
      const out = runCapacityRubric({ stateRoot, root: resRoot(join(root, 'seat')), now: NOW, policy: loadCapacityRubricPolicy(), input,
        writeKnobs: () => ({ result: 'refused', why: 'capacity knob load_line=9 outside [0.3, 1.5]' }) }) as { outcome: string };
      expect(out.outcome).toBe('knob-refused');
      const rows = readFileSync(join(stateRoot, loadCapacityRubricPolicy().prescribe.ledger), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { host: string; why: string; knobWrite?: { result: string } });
      expect(rows.find(r => r.host === 'msb1')).toMatchObject({ knobWrite: { result: 'refused' }, why: expect.stringContaining('knob write refused') });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('the spot floor row reads the host\'s own floor: reserve 4 gives floor 25, admitting 27 GB but not 15 GB', () => {
    const slots = loadLandChecksPolicy().slots!;
    expect(door({ op: 'set', host: SPOT_15G, capacity: { [KNOB.memReserveGb]: 4 }, reason: 'gate-only spot' }).result).toBe('applied');
    expect(memFloorGb('tsc', hostSlots(slots, fact(SPOT_15G)))).toBe(25);
    const base: RubricInput = { trainLines: '', landLines: '', capacity: loadCapacityPolicy(), tscFloorGb: memFloorGb('tsc', slots), facts: [],
      spots: [{ host: SPOT_15G, state: 'ready', roles: ['gate', 'test'], why: 'onboarded linux-ubuntu/8c/15G' }] };
    const pol = loadCapacityRubricPolicy();
    expect(capacityRubric(base, pol, NOW).findings.map(f => f.subject)).toEqual([SPOT_15G]);
    const tscFloorFor = (host: string) => memFloorGb('tsc', hostSlots(slots, fact(host)));
    expect(capacityRubric({ ...base, tscFloorFor }, pol, NOW).findings.map(f => f.subject)).toEqual([SPOT_15G]);
    const bigger = { ...base, spots: [{ host: SPOT_15G, state: 'ready', roles: ['gate', 'test'], why: 'onboarded linux-ubuntu/8c/27G' }] };
    expect(capacityRubric(bigger, pol, NOW).findings.map(f => f.subject)).toEqual([SPOT_15G]);
    const own = capacityRubric({ ...bigger, tscFloorFor }, pol, NOW);
    expect(own.findings).toEqual([]);
    expect(own.readings.find(r => r.rule === 'spot_tsc_floor')?.state).toBe('ok');
  });
});
