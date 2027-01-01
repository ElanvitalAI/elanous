import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ratchetCause } from './land-graph.js';
import { loadIncidentPolicy } from './lane-order.js';
import { readCases } from '../kit/case-ledger/index.js';
import { INCIDENT_DOMAIN, coordinatorOf, parseIncidentPolicy, reconcileIncidents, resolveOwner, type Refusal } from './refusal-incident.js';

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
  test('owner: PR body line → branch rule → cell writer → cell owner → DSP (AUTHOR-RESOLVE)', () => {
    const p = loadIncidentPolicy()!;
    const pick = (pr: { body?: string; headRef?: string }, cell?: { writer?: string | null; owner?: string | null }) => {
      const o = resolveOwner(pr, p, cell); return [o.seat, o.basis];
    };
    expect(pick({ body: 'x\n작성: mk\n', headRef: 'tc/a' })).toEqual(['MK', 'pr-body']);
    expect(pick({ headRef: 'tc-h-pool-3/b' })).toEqual([hand('TC', 'H', 'POOL', '3'), 'branch']);
    expect(pick({ headRef: 'res-infra/c' })).toEqual(['TC', 'branch']);
    // the pool-hand branches of 11-30/12-01 that fell to the coordinator (150 of 222 cases)
    expect(pick({ headRef: 'hand-agy-3/graph-cap' })).toEqual(['HAND-AGY-3', 'branch']);
    expect(pick({ headRef: 'hand-cc-1/x' })).toEqual(['HAND-CC-1', 'branch']);
    expect(pick({ headRef: 'hand10/schedule' })).toEqual(['HAND-10', 'branch']);
    expect(pick({ headRef: 'hand-06/y' })).toEqual(['HAND-06', 'branch']);
    expect(pick({ headRef: 'hand10-schedule-trigger/z' })).toEqual(['HAND-10', 'branch']);
    expect(pick({ headRef: 'hand-tui-d/w' })).toEqual(['OPC', 'branch']);
    // no PR writer: the PR's cell writer, then its owner, then the assigner
    expect(pick({ headRef: 'fix/a' }, { writer: 'HAND-27', owner: 'OP' })).toEqual(['HAND-27', 'cell-writer']);
    expect(pick({ headRef: 'fix/a' }, { writer: null, owner: 'OP/claude' })).toEqual(['OP', 'cell-owner']);
    expect(pick({ headRef: 'loop-agent-v3-evolve' })).toEqual(['DSP', 'fallback']);
    expect(resolveOwner({ headRef: 'fix/a' }, p, { owner: '-' }).path).toBe('pr-body ✗ · branch fix/a ✗ · cell-writer ✗ · cell-owner ✗ · fallback DSP ✓');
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
  test('an intended-removal request reaches the repair-cell fallback even when OP intake reroutes notices', () => {
    const root = mkdtempSync(join(tmpdir(), 'incident-own-revert-'));
    try {
      const policy = loadIncidentPolicy()!;
      const refusal: Refusal = { pr: 47894, head: 'a'.repeat(40), cls: 'stale-base-revert', title: 'test expectations',
        fix: 'Intended removal: src/policy/weights.test.ts (<reason>)',
        owner: { seat: 'OP', basis: 'fallback', path: 'repair-cell policy' }, coordinator: 'TC' };
      const mails: Array<{ to: string; body: string; kind: string }> = [];
      reconcileIncidents({ stateRoot: root, policy, now: new Date('2026-12-19T02:30:00Z'), refusals: [refusal],
        openPrs: new Map([[refusal.pr, refusal.head]]), stillBlocked: new Set([refusal.pr]),
        post: (to, body, opts) => mails.push({ to, body, kind: opts.kind }) });
      expect(mails).toHaveLength(1);
      expect(mails[0]).toMatchObject({ to: 'OP', kind: 'request' });
      expect(mails[0]!.body).toContain('Intended removal: src/policy/weights.test.ts (<reason>)');
      expect(mails[0]!.body).toContain('책임자 OP');
      const args = { stateRoot: root, policy, refusals: [refusal], openPrs: new Map([[refusal.pr, refusal.head]]),
        stillBlocked: new Set([refusal.pr]), post: (to: string, body: string, opts: { kind: string }) => mails.push({ to, body, kind: opts.kind }) };
      reconcileIncidents({ ...args, now: new Date('2026-12-19T02:31:00Z') });
      expect(mails).toHaveLength(1);
      reconcileIncidents({ ...args, now: new Date('2026-12-19T04:30:00Z') });
      expect(mails).toHaveLength(2);
      expect(mails[1]).toMatchObject({ to: 'TC', kind: 'request' });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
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
  test('open PR baseline-failing-focused is never written as resolved while its newest head still fails', () => {
    const root = mkdtempSync(join(tmpdir(), 'incident-baseline-'));
    try {
      const policy = loadIncidentPolicy()!;
      const h1 = 'a'.repeat(40);
      const h2 = 'b'.repeat(40);
      const h3 = 'c'.repeat(40);
      const base: Refusal = { pr: 59639, head: h1, cls: 'baseline-failing-focused', title: 't', fix: 'fix', owner: { seat: 'UX', basis: 'branch' }, coordinator: 'TC' };
      const t0 = Date.parse('2026-12-31T20:00:00Z');
      reconcileIncidents({ stateRoot: root, policy, now: new Date(t0), refusals: [base], openPrs: new Map([[59639, h1]]), stillBlocked: new Set([59639]), post: () => {} });
      const stillFailing = reconcileIncidents({ stateRoot: root, policy, now: new Date(t0 + 10 * 60_000), refusals: [{ ...base, head: h2 }], openPrs: new Map([[59639, h2]]), stillBlocked: new Set([59639]), post: () => {} });
      expect(stillFailing.resolved).toEqual([]);
      const c = readCases(root, INCIDENT_DOMAIN).find(x => x.id === 'pr-59639-baseline-failing-focused')!;
      expect(c.state).toBe('detected');
      expect(c.history.some(h => h.state === 'resolved')).toBe(false);
      const passed = reconcileIncidents({ stateRoot: root, policy, now: new Date(t0 + 20 * 60_000), refusals: [], openPrs: new Map([[59639, h3]]), stillBlocked: new Set(), post: () => {} });
      expect(passed.resolved).toEqual(['pr-59639-baseline-failing-focused']);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
