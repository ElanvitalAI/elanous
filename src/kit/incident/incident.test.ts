// kit/incident — policy parse (fail-closed) · raise / merge / ladder / resolve / readback, literal expectations (rule 11).
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkReadbacks, coordinatorOf, incidentStats, loadIncidentPolicy, parseIncidentPolicy, POLICY_PATH, raise, readback, readIncidents, readReadbacks, resolve, tick, type IncidentIo, type IncidentNotice } from './index.js';

const T0 = Date.parse('2026-11-29T07:00:00Z');
const at = (m: number) => new Date(T0 + m * 60_000);
function io(): IncidentIo & { sent: IncidentNotice[] } {
  const { policy } = loadIncidentPolicy();
  const sent: IncidentNotice[] = [];
  return { stateRoot: mkdtempSync(join(tmpdir(), 'incident-')), policy: policy!, notify: n => { sent.push(n); }, sent };
}

describe('kit/incident policy', () => {
  test('the shipped policy parses · the numbers are the literal ones', () => {
    const { policy, error } = loadIncidentPolicy();
    expect(error).toBeNull();
    expect([policy!.ladder, policy!.clockMin, policy!.readback.deadlineMin.assign, policy!.flood.openPerDetectorMax]).toEqual([['owner', 'coordinator', 'eln_op', 'crown'], { P0: 15, P1: 60, P2: 240 }, 15, 12]);
  });
  test('a missing field is an error, never a silent default', () => {
    const text = readFileSync(POLICY_PATH, 'utf8');
    expect(parseIncidentPolicy(text.replace(/^ {2}P0: 15$/mu, '  P0: 0')).error).toContain('clock_min');
    expect(parseIncidentPolicy(text.replace('ladder: [owner, coordinator, eln_op, crown]', 'ladder: [coordinator, owner]')).error).toContain('ladder');
    expect(parseIncidentPolicy(text.replace(/crown_per_detector_h: 1/u, '')).error).toContain('crown_per_detector_h');
  });
  test('RUN-DOCTOR incidents climb through TC before OP', () => {
    const w = io();
    raise(w, { key: 'mass', owner: 'RUN-DOCTOR', severity: 'P0', detail: 'mass incident', by: 'WATCH' }, at(0));
    tick(w, at(15));
    tick(w, at(30));
    expect(w.sent.map(n => n.to)).toEqual(['RUN-DOCTOR', 'TC', 'OP']);
  });
  test('coordinator: named · family · default · never the owner itself', () => {
    const { policy } = loadIncidentPolicy();
    expect([coordinatorOf(policy!, 'TC-H-AX-3'), coordinatorOf(policy!, 'HAND-07'), coordinatorOf(policy!, 'HAND-07', 'UX'), coordinatorOf(policy!, 'OP')]).toEqual(['TC', 'OP', 'UX', 'OP']);
  });
});

describe('kit/incident raise · merge · ladder', () => {
  test('two detectors → one incident · one mail · ladder at the clock minutes · resolve stops it', () => {
    const w = io();
    expect(raise(w, { key: 'k1', owner: 'TC-H-AX-3', severity: 'P0', detail: 'd', by: 'WATCHERS-CHECK' }, at(0)).outcome).toBe('opened');
    expect(raise(w, { key: 'k1', owner: 'TC-H-AX-3', severity: 'P0', detail: 'd', by: 'SILENCE-WATCH' }, at(2)).outcome).toBe('merged');
    for (let m = 1; m <= 50; m++) tick(w, at(m));
    expect(w.sent.map(n => `${n.kind}:${n.to}:${n.deadlineAt ?? '-'}`)).toEqual([
      `mail:TC-H-AX-3:${at(15).toISOString()}`, `mail:TC:${at(30).toISOString()}`, `mail:OP:${at(45).toISOString()}`, 'card:CROWN:-']);
    const [i] = readIncidents(w);
    expect([i!.state, i!.meta.detectors, i!.meta.count]).toEqual(['escalated', ['WATCHERS-CHECK', 'SILENCE-WATCH'], 2]);
    expect(resolve(w, 'k1', { by: 'TC', why: 'fixed' }, at(51))!.state).toBe('resolved');
    expect(raise(w, { key: 'k1', owner: 'TC-H-AX-3', severity: 'P0', detail: 'again', by: 'WATCHERS-CHECK' }, at(52)).outcome).toBe('opened'); // a new episode
  });
  test('no-action closure requires a separate nonempty reason', () => {
    const w = io();
    raise(w, { key: 'no-action', owner: 'TC', severity: 'P1', detail: 'd', by: 'WATCH' }, at(0));
    for (const why of ['', '행동 없음', 'no action', '행동 없음 · 근거 = ledger:1', '행동 = 행동 없음 · 사유 = ', 'no action; reason: ']) {
      expect(resolve(w, 'no-action', { by: 'TC', why }, at(1))).toBeNull();
      expect(readIncidents(w)[0]!.state).not.toBe('resolved');
    }
    expect(resolve(w, 'no-action', { by: 'TC', why: '행동 없음 — 사유: transient flake' }, at(2))?.state).toBe('resolved');
  });
  test('expiry names CROWN only when the incident needs a CEO decision', () => {
    const w = io();
    w.crownDecides = i => i.key === 'decision';
    raise(w, { key: 'ordinary', owner: 'TC-H-AX-3', severity: 'P0', detail: 'ordinary issue', by: 'WATCHERS-CHECK' }, at(0));
    raise(w, { key: 'decision', owner: 'TC-H-AX-3', severity: 'P0', detail: 'decision issue', by: 'WATCHERS-CHECK' }, at(0));
    tick(w, at(15));
    tick(w, at(30));
    expect(w.sent.find(n => n.key === 'ordinary' && n.to === 'OP')!.body).not.toContain('CROWN');
    expect(w.sent.find(n => n.key === 'decision' && n.to === 'OP')!.body).toContain('만료 → CROWN');
  });
  test('no owner → the coordinator owns it · the detector is a demotion candidate at 3', () => {
    const w = io();
    for (const k of ['a', 'b', 'c']) raise(w, { key: k, detail: 'x', by: 'GHOST-WATCH' }, at(0));
    expect(w.sent.map(n => n.to)).toEqual(['OP', 'OP', 'OP']);
    expect(incidentStats(w, at(1)).ownerlessDetectors).toEqual([{ detector: 'GHOST-WATCH', n: 3 }]);
    expect(raise(w, { key: 'z', detail: 'x', by: 'GHOST-WATCH', severity: 'P9' }, at(0)).outcome).toBe('refused');
  });
});

describe('kit/incident readback', () => {
  test('met → closed · not met → one retry → failed + incident owned by the issuer', () => {
    const w = io();
    readback(w, { action: 'wake', target: 'HAND-01', by: 'DSP', ref: 'msg:1' }, at(0));
    readback(w, { action: 'request', target: 'HAND-02', by: 'DSP', ref: 'msg:2' }, at(0));
    const met = new Set<string>(['msg:1']);
    const probe = (rb: { ref?: string }) => met.has(rb.ref ?? '');
    expect(checkReadbacks(w, at(1), probe).met.map(r => r.ref)).toEqual(['msg:1']);
    expect(checkReadbacks(w, at(29), probe).waiting).toBe(1);                 // request deadline 30
    expect(checkReadbacks(w, at(30), probe).retry.map(r => `${r.ref}:${r.attempt}:${r.deadlineAt}`)).toEqual([`msg:2:1:${at(60).toISOString()}`]);
    const f = checkReadbacks(w, at(60), probe);
    expect([f.failed.map(r => r.ref), f.incidents.map(i => `${i.outcome}:${i.incident?.key}:${i.incident?.owner}`)]).toEqual([['msg:2'], ['opened:readback:request:HAND-02:msg:2:DSP']]);
    expect(checkReadbacks(w, at(61), probe)).toMatchObject({ met: [], retry: [], failed: [], waiting: 0 }); // closed rows are not walked again
  });

  test('OUTCOME-CHECK-ONE: unknown at the last deadline = unmeasured:<id> · the 2nd failure of one action·target → coordinator · where filters', () => {
    const w = io();
    // an unreadable confirmation (probe null) is its own incident — never folded into «not met»
    readback(w, { action: 'wake', target: 'TC-H-AX-1', by: 'SILENCE-WATCH', ref: 'msg:7', checker: 'auditor', expect: { receipt: { mail: 'msg:7', state: 'seen' } } }, at(0));
    expect(readReadbacks(w.stateRoot)[0]).toMatchObject({ checker: 'auditor', expect: { receipt: { mail: 'msg:7', state: 'seen' } } });
    expect(checkReadbacks(w, at(1), () => null, { where: rb => rb.checker === 'nobody' }).waiting).toBe(0);  // filtered out
    checkReadbacks(w, at(5), () => null);                                                                   // wake deadline 5 → retry
    const u = checkReadbacks(w, at(10), () => null);
    expect(u.failed.map(r => `${r.id}:${r.unmeasured}`)).toEqual(['wake:TC-H-AX-1:msg:7:true']);
    expect(u.incidents.map(i => `${i.incident?.key}:${i.incident?.owner}`)).toEqual(['unmeasured:wake:TC-H-AX-1:msg:7:SILENCE-WATCH']);
    // the same wake on the same seat fails again (not met) → the second one goes to SILENCE-WATCH's coordinator (OP)
    readback(w, { action: 'wake', target: 'TC-H-AX-1', by: 'SILENCE-WATCH', ref: 'msg:8' }, at(10));
    checkReadbacks(w, at(15), () => false);
    const r = checkReadbacks(w, at(20), () => false);
    expect(r.incidents.map(i => `${i.incident?.key}:${i.incident?.owner}`)).toEqual(['readback:wake:TC-H-AX-1:msg:8:OP']);
    // another seat's first failure stays with the issuer
    readback(w, { action: 'wake', target: 'UX-H-BX-1', by: 'SILENCE-WATCH', ref: 'msg:9' }, at(20));
    checkReadbacks(w, at(25), () => false);
    expect(checkReadbacks(w, at(30), () => false).incidents.map(i => i.incident?.owner)).toEqual(['SILENCE-WATCH']);
  });
});

describe('kit/incident one writer (Terra #40850 r1)', () => {
  test('a dead holder\'s lock is taken over · a live holder\'s never · bad readback input is refused', () => {
    const w = io();
    mkdirSync(join(w.stateRoot, 'incidents'), { recursive: true });
    const lock = join(w.stateRoot, 'incidents', 'incident.lock');
    writeFileSync(lock, '2147483646'); // a pid that is not running → taken over at once
    expect(raise(w, { key: 'k', owner: 'UX', detail: 'd', by: 'SILENCE-WATCH' }, at(0)).outcome).toBe('opened');
    writeFileSync(lock, String(process.pid)); // a live holder (this process, another «thread» of work) → busy after the wait, never stolen
    expect(raise(w, { key: 'k2', owner: 'UX', detail: 'd', by: 'SILENCE-WATCH' }, at(0)).error).toBe('ledger busy');
    expect(readback(w, { action: 'wake', target: 'HAND-01', by: 'X', deadlineMin: 0 }, at(0))).toBeNull();
    expect(readback(w, { action: 'wake', target: 'HAND-01', by: 'X', severity: 'P9' }, at(0))).toBeNull();
  });
});
