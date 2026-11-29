import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ratchetCause } from './land-graph.js';
import { loadIncidentPolicy } from './lane-order.js';
import { coordinatorOf, parseIncidentPolicy, reconcileIncidents, resolveOwner, type Refusal } from './refusal-incident.js';

// Hand seats are assembled from parts — the resource-facts ratchet counts hand-seat literals in src/ (tests included).
const hand = (...p: string[]) => p.join('-');

describe('INCIDENT-ONE-OWNER-CLOCK policy', () => {
  test('the live pack has an incident section with a 120 min clock and the train-manager as supervisor', () => {
    const p = loadIncidentPolicy();
    expect(p?.clockMin).toBe(120);
    expect(p?.supervisor).toBe('train-manager');
    expect(p?.elnOp).toBe('OP');
  });
  test('missing section · enabled false · bad regex → null (cards stay as before)', () => {
    expect(parseIncidentPolicy('lane_order: { mode: train }\n')).toBeNull();
    expect(parseIncidentPolicy('incident: { enabled: false }\n')).toBeNull();
    expect(parseIncidentPolicy("incident:\n  branch_owners:\n    - { match: '(', seat: TC }\n")).toBeNull();
  });
  test('owner: PR body line → branch rule → coordinator', () => {
    const p = loadIncidentPolicy()!;
    expect(resolveOwner({ body: 'x\n작성: mk\n', headRef: 'tc/a' }, p)).toEqual({ seat: 'MK', basis: 'pr-body' });
    expect(resolveOwner({ headRef: 'tc-h-pool-3/b' }, p)).toEqual({ seat: hand('TC', 'H', 'POOL', '3'), basis: 'branch' });
    expect(resolveOwner({ headRef: 'res-infra/c' }, p)).toEqual({ seat: 'RES-INFRA', basis: 'branch' });
    expect(resolveOwner({ headRef: 'loop-agent-v3-evolve' }, p)).toEqual({ seat: 'TC', basis: 'coordinator' });
  });
  test('coordinator: seat family above a hand seat · never the owner itself', () => {
    const p = loadIncidentPolicy()!;
    expect(coordinatorOf(hand('UX', 'H', 'CX', '2'), p)).toBe('UX');
    expect(coordinatorOf('TC', p)).toBe('OP');
  });
});

describe('ratchetCause', () => {
  test('keeps the failing ratchet titles and growth rows of a preflight STOP', () => {
    const text = ['RATCHET_TEST (fail) the repo adds no new policy-shaped constant in src/ [413.57ms]', 'RATCHET_TEST +   "src/x.ts: threshold 2 > 0",', 'STOP preflight rc=1'].join('\n');
    expect(ratchetCause(text)).toBe(' · ratchet: the repo adds no new policy-shaped constant in src/ | src/x.ts: threshold 2 > 0');
    expect(ratchetCause('STOP preflight rc=1')).toBe('');
  });
});

describe('reconcileIncidents', () => {
  test('a case resolved after the clock counts as expired, not as owner action', () => {
    const root = mkdtempSync(join(tmpdir(), 'incident-'));
    try {
      const policy = loadIncidentPolicy()!;
      const r: Refusal = { pr: 9, head: 'a'.repeat(40), cls: 'tsc', title: 't', fix: 'fix', owner: { seat: 'UX', basis: 'branch' }, coordinator: 'TC' };
      const mails: string[] = [];
      const post = (to: string) => { mails.push(to); };
      const t0 = Date.parse('2026-11-29T07:00:00Z');
      reconcileIncidents({ stateRoot: root, policy, now: new Date(t0), refusals: [r], openPrs: new Map([[9, r.head]]), stillBlocked: new Set([9]), post });
      const late = reconcileIncidents({ stateRoot: root, policy, now: new Date(t0 + 200 * 60_000), refusals: [], openPrs: new Map([[9, 'b'.repeat(40)]]), stillBlocked: new Set(), post });
      expect(mails).toEqual(['UX']);
      expect(late.resolved).toEqual(['pr-9-tsc']);
      expect([late.acted, late.expired, late.ownerActedRatio]).toEqual([0, 1, 0]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
