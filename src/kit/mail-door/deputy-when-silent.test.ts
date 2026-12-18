// TC-ORG-REPARENT · deputy proof (대표 12-17 «TC 몸 무응답이면 COS 로 상향 흘림» · 내부 문서 `TC-SUPER-ELAN` §4.9 R1 · S11 deputy 부분).
// The technical-pipeline organs now climb to TC (liaison-map up). When the TC loop body is silent, their escalations must reach COS —
// never sit in a box nobody reads (12-16 «--to OP 오더 증발» shape). Expected values are independent literals.
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { escalationTo } from '../../loop-agent/live.js';
import { MsgStore } from '../../msg/msg-store.js';
import { loadLiaisonMap } from '../liaison/index.js';
import { loopBodyLive, readerLiveProbe, readLivenessPolicy } from './loop-liveness.js';
import { MAIL_READERS_FILE, readerRegistryFrom, readerVerdict, readsMail, type ReaderRegistry } from './readers.js';

const NOW = new Date('2026-12-17T03:00:00Z');
const realMap = loadLiaisonMap()!;
const realRegistry = (): ReaderRegistry => {
  const actors = new Map([...realMap.actors].map(([k, a]) => [k, { answerable: a.answerable, up: a.up, kind: a.kind, deputy: a.deputy ?? null }]));
  return readerRegistryFrom({ policy: parse(readFileSync(MAIL_READERS_FILE, 'utf8')), actors, dormantRoutes: {} });
};

/** A state root whose tc-super-agent last ticked `agoMin` minutes before NOW (null = never ticked). */
function tcHome(agoMin: number | null): string {
  const root = mkdtempSync(join(tmpdir(), 'tc-deputy-'));
  if (agoMin !== null) {
    const home = join(root, 'loop-agents', 'tc-super-agent');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ at: new Date(NOW.getTime() - agoMin * 60_000).toISOString() }));
  }
  return root;
}
const probeFor = (root: string) => loopBodyLive({ stateRoot: root, now: () => NOW, loopAgentOf: a => (a === 'TC' ? 'tc-super-agent' : null), slaMinOf: a => (a === 'TC' ? 30 : null) });

describe('TC-ORG-REPARENT — the real map', () => {
  test('the pipeline organs climb to TC · TC deputy = COS', () => {
    for (const organ of ['TRAIN-MANAGER', 'REVIEW-LOOP', 'JUDGE-BUTLER', 'GATE-DESK']) expect(realMap.actors.get(organ)?.up).toBe('TC');
    // ORG-SUPPLY-UNDER-TC (지시 12-18 13:2x · 13:3x): the supply organs ⊕ the doctor (TC's eyes) climb to TC too — one flow owner
    for (const organ of ['BRD', 'DSP', 'RUN-DOCTOR', 'BOTTLENECK-DOCTOR']) expect(realMap.actors.get(organ)?.up).toBe('TC');
    expect(realMap.actors.get('RUN-DOCTOR')?.side).toContain('GUARDIAN');
    expect(realMap.actors.get('TC')?.deputy).toBe('COS');
    expect(realMap.actors.get('TC')?.down).toEqual(['BRD', 'DSP', 'RUN-DOCTOR', 'BOTTLENECK-DOCTOR', 'UX', 'TRAIN-MANAGER', 'REVIEW-LOOP', 'JUDGE-BUTLER', 'GATE-DESK']);
    for (const organ of ['BRD', 'DSP', 'RUN-DOCTOR']) expect(realMap.actors.get('OP')?.down).not.toContain(organ);
    expect(escalationTo('TRAIN-MANAGER', 'TRAIN-MANAGER', 'alert')).toBe('TC');   // a self-escalation climbs one step = TC
  });

  test('mail-readers.yaml deputy_when_silent [TC] → a probe row TC → COS (source deputy)', () => {
    const reg = realRegistry();
    expect(reg.problems).toEqual([]);
    expect(reg.rows.get('TC')).toMatchObject({ address: 'TC', owner: 'COS', source: 'deputy', probe: true });
  });
});

describe('TC-ORG-REPARENT — deputy flow (S11 deputy part)', () => {
  const reg = realRegistry();

  test('liveness: a tick within 2 × sla_min (60 min) = live · older or never = silent', () => {
    expect(probeFor(tcHome(5))('TC')).toBe(true);
    expect(probeFor(tcHome(59))('TC')).toBe(true);
    expect(probeFor(tcHome(61))('TC')).toBe(false);
    expect(probeFor(tcHome(null))('TC')).toBe(false);
    expect(probeFor(tcHome(5))('COS')).toBe(false);   // not a loop body this probe knows
  });

  test('TC body live → the organ\'s escalation lands at TC', () => {
    const s = new MsgStore(':memory:', { now: () => NOW, readers: reg, readerProbe: probeFor(tcHome(5)) });
    s.post({ from: 'TRAIN-MANAGER', to: 'TC', body: '[착지 정체] 거절 서명 5 — 수리 처방 필요', kind: 'request', door: 'graph:train-manager' });
    expect(s.list('TC', 0, 10, { includeAcked: true })).toHaveLength(1);
    expect(s.list('COS', 0, 10, { includeAcked: true })).toHaveLength(0);
    expect(readsMail(reg, 'TC', probeFor(tcHome(5)))).toBe(true);
  });

  test('TC body silent → machine escalation = COS held row ⊕ COS digest line (nothing at TC, nothing lost)', () => {
    const s = new MsgStore(':memory:', { now: () => NOW, readers: reg, readerProbe: probeFor(tcHome(180)) });
    s.post({ from: 'TRAIN-MANAGER', to: 'TC', body: '[착지 정체] 거절 서명 5 — 수리 처방 필요', kind: 'request', door: 'graph:train-manager' });
    s.post({ from: 'JUDGE-BUTLER', to: 'TC', body: '[판정 정체] greens 0/h', kind: 'request', door: 'graph:judge-butler' });
    expect(s.list('TC', 0, 10, { includeAcked: true })).toHaveLength(0);
    const held = s.listReaderHeld({ owner: 'COS' });
    expect(held.map(h => `${h.from}→${h.to}`).sort()).toEqual(["JUDGE-BUTLER→TC", "TRAIN-MANAGER→TC"]);
    const cos = s.list('COS', 0, 10, { includeAcked: true });
    expect(cos).toHaveLength(1);
    expect(cos[0]!.body).toContain('TC → 주인 COS');
  });

  test('TC body silent → a turn / urgent escalation is a real COS mail (forwarded-from:TC)', () => {
    expect(readerVerdict(reg, { from: 'RUN-DOCTOR', to: 'TC', door: 'graph:run-doctor', priority: 1 }, probeFor(tcHome(null)))).toMatchObject({ action: 'forward', to: 'COS', why: 'signal' });
    const s = new MsgStore(':memory:', { now: () => NOW, readers: reg, readerProbe: probeFor(tcHome(null)) });
    s.post({ from: 'HAND-04', to: 'TC', body: '기술 막힘 — 같은 실패 서명 2회', kind: 'request' });
    const cos = s.list('COS', 0, 10, { includeAcked: true });
    expect(cos).toHaveLength(1);
    expect(cos[0]!.refs).toContain('forwarded-from:TC');
    expect(s.list('TC', 0, 10, { includeAcked: true })).toHaveLength(0);
  });

  test('r1 must: a tick from the future (beyond 2 min) = unmeasurable = silent → COS, even beside an older real tick; 1 min ahead still counts', () => {
    expect(probeFor(tcHome(-1))('TC')).toBe(true);
    expect(probeFor(tcHome(-30))('TC')).toBe(false);
    const mixed = tcHome(5);   // a fresh last-tick.json beside a state.json stamped 30 min ahead → unmeasurable
    writeFileSync(join(mixed, 'loop-agents', 'tc-super-agent', 'state.json'), JSON.stringify({ lastTickAt: new Date(NOW.getTime() + 30 * 60_000).toISOString() }));
    expect(probeFor(mixed)('TC')).toBe(false);
    const s = new MsgStore(':memory:', { now: () => NOW, readers: reg, readerProbe: probeFor(tcHome(-600)) });
    s.post({ from: 'TRAIN-MANAGER', to: 'TC', body: '[착지 정체] 미래 틱', kind: 'request', door: 'graph:train-manager' });
    expect(s.list('TC', 0, 10, { includeAcked: true })).toHaveLength(0);
    expect(s.listReaderHeld({ owner: 'COS' })).toHaveLength(1);
  });

  test('r1 should ①: the store\'s own probe (readerLiveProbe · real loop-agent facts · real sla_min) — only time and files differ', () => {
    const root = tcHome(180);
    const probe = readerLiveProbe(root, { pane: () => false, now: () => NOW });
    const s = new MsgStore(':memory:', { now: () => NOW, readers: reg, readerProbe: probe });
    s.post({ from: 'REVIEW-LOOP', to: 'TC', body: '리뷰 수렴 실패 3', kind: 'request', door: 'graph:review-loop' });
    expect(s.list('TC', 0, 10, { includeAcked: true })).toHaveLength(0);
    expect(s.listReaderHeld({ owner: 'COS' }).map(h => h.from)).toEqual(['REVIEW-LOOP']);
    writeFileSync(join(root, 'loop-agents', 'tc-super-agent', 'last-tick.json'), JSON.stringify({ at: new Date(NOW.getTime() - 5 * 60_000).toISOString() }));
    const fresh = new MsgStore(':memory:', { now: () => NOW, readers: reg, readerProbe: readerLiveProbe(root, { pane: () => false, now: () => NOW }) });
    fresh.post({ from: 'REVIEW-LOOP', to: 'TC', body: '리뷰 수렴 실패 4', kind: 'request', door: 'graph:review-loop' });
    expect(fresh.list('TC', 0, 10, { includeAcked: true }).map(m => m.body)).toEqual(['리뷰 수렴 실패 4']);
  });

  test('a TC that ticks again gets its mail directly at the next post', () => {
    const root = tcHome(180);
    const s = new MsgStore(':memory:', { now: () => NOW, readers: reg, readerProbe: probeFor(root) });
    s.post({ from: 'GATE-DESK', to: 'TC', body: 'pregate 적체', kind: 'request', door: 'graph:gate-desk' });
    writeFileSync(join(root, 'loop-agents', 'tc-super-agent', 'last-tick.json'), JSON.stringify({ at: NOW.toISOString() }));
    s.post({ from: 'GATE-DESK', to: 'TC', body: 'pregate 적체 2', kind: 'request', door: 'graph:gate-desk' });
    expect(s.list('TC', 0, 10, { includeAcked: true }).map(m => m.body)).toEqual(['pregate 적체 2']);
    expect(s.listReaderHeld({ owner: 'COS' })).toHaveLength(1);
  });

  test('the liveness values come from mail-readers.yaml deputy_liveness · an unreadable / missing row = silent → COS', () => {
    expect(readLivenessPolicy()).toEqual({ silentAfterSla: 2, futureTickToleranceMin: 2, defaultSlaMin: 30 });
    const dir = mkdtempSync(join(tmpdir(), 'tc-liveness-policy-'));
    writeFileSync(join(dir, 'broken.yaml'), 'schema: mail-readers/1\ndeputy_liveness: { silent_after_sla: 2 }\n');
    expect(readLivenessPolicy(join(dir, 'broken.yaml'))).toBeNull();
    const live = loopBodyLive({ stateRoot: tcHome(5), now: () => NOW, loopAgentOf: () => 'tc-super-agent', slaMinOf: () => 30, policy: null });
    expect(live('TC')).toBe(false);
    // read failure → recovery: a broken file reads null, the repaired file reads the values again (nothing is cached between reads)
    writeFileSync(join(dir, 'broken.yaml'), 'schema: mail-readers/1\ndeputy_liveness: { silent_after_sla: 2, future_tick_tolerance_min: 2, default_sla_min: 30 }\n');
    expect(readLivenessPolicy(join(dir, 'broken.yaml'))).toEqual({ silentAfterSla: 2, futureTickToleranceMin: 2, defaultSlaMin: 30 });
    expect(loopBodyLive({ stateRoot: tcHome(5), now: () => NOW, loopAgentOf: () => 'tc-super-agent', slaMinOf: () => 30 })('TC')).toBe(true);   // the live read
  });

  test('registry lint: an opted-in address without a liaison deputy is a problem, not a silent drop', () => {
    const actors = new Map([['TC', { answerable: 'budget' as const, up: 'OP', kind: 'loop', deputy: null }], ['OP', { answerable: true as const, up: 'CROWN', kind: 'seat', deputy: null }]]);
    const r = readerRegistryFrom({ policy: { schema: 'mail-readers/1', deputy_when_silent: ['TC'] }, actors, dormantRoutes: {} });
    expect(r.problems).toEqual(['deputy_when_silent.TC: liaison-map declares no deputy (another address)']);
    expect(r.rows.has('TC')).toBe(false);
  });
});
