import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { landingFacts, approvedRunStarted, askedNow, type Landing } from './rail-landing.js';
import { appendTriggerEvent, triggerEventLedgerPath } from './trigger-events.js';
import { closeRequest, loadRailPolicy, openRequest } from '../kit/stage-ledger/rail.js';
import { simWorldScenarios } from '../ux-sim/sim-world/supervisors/rail-retry-while-it-installs.js';
import type { SimWorldScenarioContext } from '../ux-sim/sim-world/types.js';

test('real landing and trigger paths suppress active and installed retries but retry failed installs once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rail-real-path-'));
  try {
    const ctx = { universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test.each([
  // source: src/kit/stage-ledger/rail.ts#RAIL_PARTIAL_RC
  { rc: 5, namedHosts: false, target: 'a', expected: 'DIRECTOR' },
  { rc: 1, namedHosts: false, target: 'a', expected: 'OP' },
  { rc: null, namedHosts: false, target: 'a', expected: 'OP' },
  { rc: 5, namedHosts: true, target: 'a', expected: 'OP' },
  { rc: 5, namedHosts: false, target: 'b', expected: 'OP' },
])('only an HQ installation of the asked build releases a later ask: $rc $namedHosts $target', ({ rc, namedHosts, target, expected }) => {
  const root = mkdtempSync(join(tmpdir(), 'rail-partial-ask-'));
  try {
    const sha = 'a'.repeat(40), other = 'b'.repeat(40);
    const start = new Date('2026-12-24T00:00:00Z');
    const later = new Date('2026-12-24T00:01:00Z');
    const end = new Date('2026-12-24T00:02:00Z');
    const path = triggerEventLedgerPath(root);
    appendTriggerEvent(path, 'rail.now', { actor: 'OP', why: 'named ask', expected_sha: sha }, start);
    appendTriggerEvent(path, 'rail.now', { actor: 'graph:rail-on-landing/GUARDIAN', why: 'approved', approved_sha: sha }, start);
    const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'controller' };
    const req = openRequest(io, { kind: 'rail', door: 'rail run', actor: { actor: 'graph:rail', basis: 'test' }, target: target === 'a' ? sha : other }, later);
    expect(req.ok).toBe(true);
    if (!req.ok) return;
    expect(closeRequest(io, { id: req.id, kind: 'rail', door: 'rail run', actor: 'graph:rail' },
      { rc, target: target === 'a' ? sha : other, namedHosts }, later)).toBe(true);
    appendTriggerEvent(path, 'rail.now', { actor: 'DIRECTOR', why: 'new ask' }, end);
    expect(askedNow(root, target === 'a' ? sha : other, +end)?.actor).toBe(expected);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('recovery timeout starts when the urgent authorization is delivered', () => {
  const root = mkdtempSync(join(tmpdir(), 'rail-authorization-'));
  try {
    const base = 'a'.repeat(40), urgent = 'b'.repeat(40);
    const start = Date.parse('2026-12-24T00:00:00Z');
    const at = (minutes: number) => new Date(start + minutes * 60_000).toISOString();
    const pair = `${base}..${urgent}`;
    const landing: Landing = { pair, batch: pair, shas: [urgent], oldest: start, due: start, risks: [], docs: false,
      candidates: [{ sha: urgent, at: start, stages: ['rail'] }], twice: [], securityChanges: [] };
    mkdirSync(join(root, 'loops'), { recursive: true });
    writeFileSync(join(root, 'loops/rail-on-condition.jsonl'), [
      { at: at(0), pair, batch: pair, urgent },
      { at: at(40), pair, batch: pair, urgent, delivered: true, authorized: true },
    ].map(row => JSON.stringify(row)).join('\n') + '\n');
    expect(landingFacts(landing, new Date(at(41)), root)['rail.recoveryDue']).toBeUndefined();
    expect(landingFacts(landing, new Date(at(59)), root)['rail.recoveryDue']).toBeUndefined();
    expect(landingFacts(landing, new Date(at(60)), root)['rail.recovery']).toBe('retry');
    expect(landingFacts(landing, new Date(at(60)), root)['rail.recovery']).toBe('retry');
    writeFileSync(join(root, 'loops/rail-on-condition.jsonl'), JSON.stringify({ at: 'unknown', pair, batch: pair, urgent, delivered: true, authorized: true }) + '\n');
    expect(landingFacts(landing, new Date(at(120)), root)['rail.recoveryDue']).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('active and successful rails suppress retries but failed rails remain retryable', () => {
  const roots: string[] = [];
  const sha = 'c'.repeat(40);
  const started = Date.parse('2026-12-24T00:00:00Z');
  const run = (outcome: 'active' | 'success' | 'failed') => {
    const root = mkdtempSync(join(tmpdir(), `rail-retry-${outcome}-`));
    roots.push(root);
    const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'controller' };
    const request = openRequest(io, { kind: 'rail', door: 'rail run', actor: { actor: 'graph:rail', basis: 'test' }, target: sha }, new Date(started));
    expect(request.ok).toBe(true);
    if (!request.ok) return;
    if (outcome !== 'active') expect(closeRequest(io, { id: request.id, kind: 'rail', door: 'rail run', actor: 'graph:rail' },
      { rc: outcome === 'success' ? 0 : 1, target: sha }, new Date(started))).toBe(true);
    return approvedRunStarted(root, sha, started);
  };
  try {
    expect(run('active')).toBe(true);
    expect(run('success')).toBe(true);
    expect(run('failed')).toBe(false);
  } finally { for (const root of roots) rmSync(root, { recursive: true, force: true }); }
});
