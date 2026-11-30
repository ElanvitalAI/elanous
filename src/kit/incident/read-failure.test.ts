// LOOP-READ-INCIDENT — read-failure policy · exception line · cause signature · the shell raising one incident (owner GUARDIAN ·
// one bus line · 0 mail to the L0) that folds the same cause and closes on recovery. Literal expectations (rule 11).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCard } from '../../loop-agent/card.js';
import { fileAgentMemory } from '../../loop-agent/memory.js';
import { tickAgent, type AgentBody, type AgentPorts } from '../../loop-agent/runtime.js';
import { loadIncidentPolicy, readIncidents, type IncidentIo, type IncidentNotice } from './index.js';
import { causeSignature, errorLine, loadReadIncidentPolicy, readFailureKey, readFailureOwner, readIncidentPolicyFrom } from './read-failure.js';

describe('read-failure policy', () => {
  test('the shipped file: owner GUARDIAN · self → TC · relates TC, AUD · P1 · bus OP', () => {
    const p = loadReadIncidentPolicy();
    expect([p.owner, p.ownerWhenSelf, p.relates, p.severity, p.busSpace]).toEqual(['GUARDIAN', 'TC', ['TC', 'AUD'], 'P1', 'OP']);
    expect([readFailureOwner(p, 'COS'), readFailureOwner(p, 'guardian')]).toEqual(['GUARDIAN', 'TC']);
  });
  test('a malformed file falls back field by field — never OP', () => {
    expect(readIncidentPolicyFrom({ owner: 'not a seat!', relates: 'x', severity: 'high' })).toEqual({ owner: 'GUARDIAN', ownerWhenSelf: 'TC', relates: ['TC', 'AUD'], severity: 'P1', busSpace: 'OP' });
    expect(readIncidentPolicyFrom(null).owner).toBe('GUARDIAN');
  });
});

describe('errorLine · causeSignature', () => {
  test('message first line ⊕ the first repo frame', () => {
    const e = new Error('SQLITE_BUSY: database is locked\nsecond line');
    e.stack = 'Error: SQLITE_BUSY: database is locked\n    at open (/x/node_modules/bun-sqlite/a.js:3:1)\n    at withStore (/Users/u/repo/src/loop-agent/v3/mail-queue-kind.ts:705:41)\n    at observe (/Users/u/repo/src/loop-agent/runtime.ts:250:9)';
    expect(errorLine(e)).toBe('SQLITE_BUSY: database is locked @ src/loop-agent/v3/mail-queue-kind.ts:705');
    const t = new TypeError('x is not a function'); t.stack = 'TypeError: x is not a function';
    expect(errorLine(t)).toBe('TypeError: x is not a function');
    expect(errorLine('plain\nmore')).toBe('plain');
  });
  test('the same cause with other ids/times → the same signature · another cause → another', () => {
    expect(causeSignature('OP 대기열 읽기 실패 — locked @ src/a.ts:705 (#232684)')).toBe(causeSignature('OP 대기열 읽기 실패 — locked @ src/a.ts:705 (#232690)'));
    expect(causeSignature('locked')).not.toBe(causeSignature('ENOENT'));
    expect(readFailureKey('steward-mail', 'locked')).toBe(`subject-lost:steward-mail:${causeSignature('locked')}`);
  });
});

// the real COS card (graphs/loop-agents/steward-mail/agent.yaml) — the agent of the 11-30 #232684 case
const CARD = loadCard('steward-mail');

function harness() {
  const root = mkdtempSync(join(tmpdir(), 'read-incident-'));
  const sent: IncidentNotice[] = []; const posts: Array<{ key: string; to: string; kind?: string }> = []; const bus: Array<{ key: string; body: string; refs: readonly string[]; space: string }> = [];
  const incidents: IncidentIo = { stateRoot: root, policy: loadIncidentPolicy().policy!, notify: n => { sent.push(n); } };
  const ports: AgentPorts = {
    memory: fileAgentMemory(root, CARD.id, CARD.supervisor),
    post: (key, to, _b, kind) => { posts.push({ key, to, ...(kind ? { kind } : {}) }); return posts.length; },
    beat: () => undefined, llm: null, incidents,
    busLine: l => { if (!bus.some(b => b.key === l.key)) bus.push({ key: l.key, body: l.body, refs: l.refs, space: l.space }); },
  };
  return { root, sent, posts, bus, incidents, ports };
}
const T0 = Date.parse('2026-11-30T13:00:00Z');
const at = (i: number) => new Date(T0 + i * 5 * 60_000);
const throwing: AgentBody = { observe: () => { const e = new Error('SQLITE_BUSY: database is locked'); e.stack = `Error: SQLITE_BUSY: database is locked\n    at depth (/r/src/loop-agent/v3/mail-queue-kind.ts:705:41)`; throw e; }, plan: () => [], actions: {} };
const unreadable: AgentBody = { observe: () => ({ kpi: null, subjects: [], facts: ['OP 대기열 읽기 실패'], unreadable: 'OP 대기열 읽기 실패 — SQLITE_BUSY: database is locked @ src/loop-agent/v3/mail-queue-kind.ts:705' }), plan: () => [], actions: {} };
const fine: AgentBody = { observe: () => ({ kpi: 0, subjects: [], facts: ['ok'] }), plan: () => [], actions: {} };

describe('the shell: read failure = one incident (not an OP question)', () => {
  for (const [name, body] of [['observe throws', throwing], ['observe names unreadable', unreadable]] as const) {
    test(`${name}: 3 ticks → incident 1 (GUARDIAN · bus 1 · OP mail 0) · same cause again → folded · recovery → closed`, async () => {
      const h = harness();
      const flags: boolean[] = [];
      for (let i = 0; i < 5; i++) flags.push((await tickAgent(CARD, body, h.ports, at(i))).subjectLost === true);
      expect(flags).toEqual([false, false, true, false, false]);
      let incs = readIncidents(h.incidents);
      expect(incs.length).toBe(1);
      expect([incs[0]!.owner, incs[0]!.state, incs[0]!.meta.count, incs[0]!.meta.severity]).toEqual(['GUARDIAN', 'detected', 3, 'P1']);
      expect(incs[0]!.meta.detail).toContain('SQLITE_BUSY: database is locked @ src/loop-agent/v3/mail-queue-kind.ts:705');
      expect(incs[0]!.meta.detail).not.toContain('?');
      expect(h.sent.map(n => `${n.kind}:${n.to}`)).toEqual(['mail:GUARDIAN']);
      expect(h.posts.filter(p => p.to === 'OP').length).toBe(0);
      expect(h.bus.length).toBe(1);
      expect(h.bus[0]!.space).toBe('OP');
      expect(h.bus[0]!.refs).toEqual([`incident:${incs[0]!.key}`, 'seat:GUARDIAN', 'seat:TC', 'seat:AUD', 'loop:COS']);
      await tickAgent(CARD, fine, h.ports, at(5));
      incs = readIncidents(h.incidents);
      expect(incs.map(i => i.state)).toEqual(['resolved']);
      expect(h.bus.length).toBe(2);
      expect(h.bus[1]!.body).toContain('닫힘');
      expect(h.bus[1]!.refs[0]).toBe(`incident:${incs[0]!.key}`);
      expect(h.sent.length).toBe(1);
    });
  }
});
