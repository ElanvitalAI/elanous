// SUPERVISOR-RESERVE-DERIVED — reserve membership follows agent.yaml `authority:` (not a hand list).
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { admitLaunch, loadRunTimeoutPolicy, loopAgentReserveGraphs, parseRunTimeoutPolicy, type SlotHolder } from './trigger-launch.js';

const agent = (root: string, id: string, body: string) => { mkdirSync(join(root, id), { recursive: true }); writeFileSync(join(root, id, 'agent.yaml'), body); };

describe('SUPERVISOR-RESERVE-DERIVED', () => {
  test('authority super|supervisor with a trigger joins · coordinator / no trigger / junk stay out', () => {
    const dir = mkdtempSync(join(tmpdir(), 'reserve-derive-'));
    try {
      agent(dir, 'steward-mail', 'authority: super\nwake:\n  registered_as: steward-mail\n');
      agent(dir, 'dsp', 'authority: supervisor\nwake:\n  registered_as: dsp-agent\n');
      agent(dir, 'brd', 'authority: coordinator\nwake:\n  registered_as: brd-agent\n');
      agent(dir, 'quiet', 'authority: super\n');
      agent(dir, 'junk', ': : :\n');
      expect(loopAgentReserveGraphs(dir, ['super', 'supervisor'])).toEqual(['dsp-agent', 'steward-mail']);
      expect(loopAgentReserveGraphs(join(dir, 'absent'), ['super'])).toEqual([]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('the shipped pack: listed bodies kept ⊕ every L1 loop agent (steward-mail · super Elans · dsp) derived', () => {
    const p = loadRunTimeoutPolicy();
    const g = new Set(p.reserve!.graphs);
    // stage-slots moved to the reflex lane (TWO-TIER-CLOCK-REFLEX-THINK · trigger-two-tier-clock.sim.test.ts)
    for (const id of ['land-graph', 'judge-butler', 'train-manager-agent', 'steward-mail', 'tc-super-agent', 'ux-super-agent', 'mk-super-agent', 'dsp-agent', 'guardian'])
      expect(g.has(id)).toBe(true);
    // TRIGGER-ORDINARY-SHARE-STARVATION (12-12 · C1): a coordinator (brd) is a supervisor of its board — derived too
    expect(g.has('brd-agent')).toBe(true);
    expect(readFileSync(resolve(import.meta.dir, '../..', 'graphs/policies/trigger-registry.yaml'), 'utf8')).toContain('derive_authority: [super, supervisor, coordinator]');
  });
});

test('RESERVE-SLOTS-11 (SUPERVISOR-RESERVE-RESHAPE · partition · LAND-GRAPH-RESERVE-MEMBER 12-15) · 11 supervisors ⊕ 8 ordinary = hq_max 19 · the 12th supervisor and 9th ordinary wait · neither borrows', () => {
  const p = loadRunTimeoutPolicy();
  expect(p.hqMax).toBe(19); expect(p.reserve!.slots).toBe(11); expect(p.reserve!.mode).toBe('partition');
  expect(p.reserve!.graphs).toContain('homeostasis-outer-op');
  // SPOT-ACTUATORS-RESERVE (12-10) → reshape: the lease starter feeds guardian's host_load_per_cpu (info) — an input, first in line in
  // the ordinary share (res-burst-lease's 120-min run cap would be a batch anyway). SPOT-DOOR-HQ-RESERVE (12-17): the spot door left
  // the inputs — as an input it sat 4 windows in «hq_max − reserve reached» while the desk waited on it; at a 1800 s cap it is a member.
  expect(p.reserve!.inputs).toEqual(expect.arrayContaining(['res-burst-lease']));
  expect(p.reserve!.inputs ?? []).not.toContain('guardian-spot-workers');
  expect(p.reserve!.graphs).toContain('guardian-spot-workers');
  const sups = p.reserve!.graphs.slice(0, 12); expect(sups.length).toBe(12);
  // the landing-critical share (GUARDIAN knob · default 1) is carved inside the ordinary 8: plain ordinary runs stop one short of it
  const landing = Math.min(p.reserve!.landingCritical?.slots ?? 0, p.hqMax - p.reserve!.slots - 1);
  const holders: SlotHolder[] = []; const deferred: string[] = [];
  const offer = (g: string) => { if (admitLaunch(p, g, holders).ok) holders.push({ graphId: g, live: true }); else deferred.push(g); };
  for (let i = 0; i < 9; i++) offer(`cron-short-${i}`);
  for (const g of sups) offer(g);
  const ordinary = p.hqMax - p.reserve!.slots - landing;
  expect(holders.filter(h => h.graphId.startsWith('cron-short-')).length).toBe(ordinary);
  expect(holders.filter(h => sups.includes(h.graphId)).length).toBe(11);
  expect(deferred).toEqual([...Array.from({ length: 9 - ordinary }, (_, i) => `cron-short-${ordinary + i}`), sups[11]]);
});

// RESERVE-MEMBER-PRIORITY r1 should②: the yield_last block's parser bounds (graphs non-empty · keep_free 1..slots−1, and < slots_range[0] when bounded — TRIGGER-RESERVE-KNOBS-LEDGER c5106b9e75).
test('RESERVE-MEMBER-PRIORITY: yield_last parser — empty graphs · keep_free 0 · keep_free ≥ slots refused · 1 and slots−1 accepted', () => {
  const text = readFileSync(resolve(import.meta.dir, '../../graphs/policies/trigger-registry.yaml'), 'utf8');
  const parsed = parseRunTimeoutPolicy(text).reserve!;
  const slots = parsed.slots;
  const block = /    yield_last:\n      graphs: \[[^\]]*\]\n      keep_free: \d+\n/u;
  expect(block.test(text)).toBe(true);
  const withBlock = (graphs: string, keepFree: number, base = text) => base.replace(block, `    yield_last:\n      graphs: ${graphs}\n      keep_free: ${keepFree}\n`);
  expect(() => parseRunTimeoutPolicy(withBlock('[]', 1))).toThrow(/yield_last\.graphs/u);
  expect(() => parseRunTimeoutPolicy(withBlock('[guardian-spot-workers]', 0))).toThrow(/yield_last\.keep_free/u);
  expect(() => parseRunTimeoutPolicy(withBlock('[guardian-spot-workers]', slots))).toThrow(/yield_last\.keep_free/u);
  expect(parseRunTimeoutPolicy(withBlock('[guardian-spot-workers]', 1)).reserve!.yieldLast).toEqual({ graphs: ['guardian-spot-workers'], keepFree: 1 });
  if (parsed.slotsRange) expect(() => parseRunTimeoutPolicy(withBlock('[guardian-spot-workers]', parsed.slotsRange![0]))).toThrow(/slots_range/u);
  const withoutSlotsRange = text.replace(/^    slots_range: \[[^\]]*\]\n/mu, '');
  expect(parseRunTimeoutPolicy(withBlock('[guardian-spot-workers]', slots - 1, withoutSlotsRange)).reserve!.yieldLast!.keepFree).toBe(slots - 1);
});
