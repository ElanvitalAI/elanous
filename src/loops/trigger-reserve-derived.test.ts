// SUPERVISOR-RESERVE-DERIVED — reserve membership follows agent.yaml `authority:` (not a hand list).
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { admitLaunch, loadRunTimeoutPolicy, loopAgentReserveGraphs, type SlotHolder } from './trigger-launch.js';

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
    expect(g.has('brd-agent')).toBe(false);
    expect(readFileSync(resolve(import.meta.dir, '../..', 'graphs/policies/trigger-registry.yaml'), 'utf8')).toContain('derive_authority: [super, supervisor]');
  });
});

test('RESERVE-SLOTS-10 (SUPERVISOR-RESERVE-RESHAPE · partition) · 10 supervisors ⊕ 8 ordinary = hq_max 18 · the 11th supervisor and 9th ordinary wait · neither borrows', () => {
  const p = loadRunTimeoutPolicy();
  expect(p.hqMax).toBe(18); expect(p.reserve!.slots).toBe(10); expect(p.reserve!.mode).toBe('partition');
  expect(p.reserve!.graphs).toContain('homeostasis-outer-op');
  // SPOT-ACTUATORS-RESERVE (12-10) → reshape: the spot window and the lease starter feed guardian's host_load_per_cpu (info) — inputs,
  // first in line in the ordinary share; res-burst-lease's 120-min run cap would be a batch anyway
  expect(p.reserve!.inputs).toEqual(expect.arrayContaining(['guardian-spot-workers', 'res-burst-lease']));
  const sups = p.reserve!.graphs.slice(0, 11); expect(sups.length).toBe(11);
  const holders: SlotHolder[] = []; const deferred: string[] = [];
  const offer = (g: string) => { if (admitLaunch(p, g, holders).ok) holders.push({ graphId: g, live: true }); else deferred.push(g); };
  for (let i = 0; i < 9; i++) offer(`cron-short-${i}`);
  for (const g of sups) offer(g);
  expect(holders.filter(h => h.graphId.startsWith('cron-short-')).length).toBe(8);
  expect(holders.filter(h => sups.includes(h.graphId)).length).toBe(10);
  expect(deferred).toEqual(['cron-short-8', sups[10]]);
});
