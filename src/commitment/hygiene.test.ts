// COS-LOOP-V4 PR-2 — commitment hygiene: the creation contract · owner alias · nudge at the first due · incident ⊕ close at the
// second · ownerless · legacy backlog · per-sweep mail cap · the pulse digest's OP-owned-and-due rule. Expected = independent literals.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommitmentContractError, CommitmentLedger } from './ledger.js';
import { contractErrors, digestOwnerOf, hygienePlan, loadHygienePolicy, parseHygienePolicy, protectFactsFrom, protectReason, sweepHygiene, type HygienePolicy } from './hygiene.js';
import { classifyDigest, formatPulseDigest } from '../op-control/pulse-digest.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const T0 = Date.parse('2026-12-04T00:00:00Z'); // after the policy's legacy cut (2026-12-03 KST)
const MIN = 60_000; // 출처: 내부 문서 `DECISION-TIERS` §10 (test clock unit · one minute in ms)

function world(contract: HygienePolicy | null = null) {
  const root = mkdtempSync(join(tmpdir(), 'commitment-hygiene-'));
  roots.push(root);
  let now = T0; let seq = 0;
  const ledger = new CommitmentLedger({ root, now: () => new Date(now), newId: () => `c-${++seq}`, emit: () => {}, contract });
  return { ledger, at: (min: number) => { now = T0 + min * MIN; }, nowMs: () => now };
}
const policy = loadHygienePolicy()!;
// the base rules (nudge · second due · ownerless · legacy) measured without the S8 protection — its own test is at the end
const noProtect: HygienePolicy = { ...policy, protect: null };
const row = (text: string, assignee: string | undefined, dueMin: number) =>
  ({ seat: 'OP', sessionId: `s-${text}`, text, evidence: 'MsgPost #1', ...(assignee ? { assignee } : {}), checkAt: new Date(T0 + dueMin * MIN).toISOString(), closeWhen: `mail-reply:${text}` });

test('the shipped policy: contract owner · deadline · close · JUD → JUDGE-BUTLER · 6 mails a sweep · legacy cut 24 h', () => {
  expect([policy.require.join(','), policy.ownerAliases.JUD, policy.perSweepMaxMails, policy.digestOwner, policy.incidentSeverity, policy.legacy?.closeAfterMs]).toEqual(['owner,deadline,close_when', 'JUDGE-BUTLER', 6, 'OP', 'P2', 86_400_000]);
  expect(policy.protect).toEqual({ recentMs: 86_400_000, crownOrigin: true, openPr: true });
  expect(() => parseHygienePolicy('version: 2')).toThrow('version 1');
});

test('creation contract: a commitment without owner · deadline · close condition is refused (nothing written)', () => {
  expect(contractErrors({}, policy)).toEqual(['owner', 'deadline', 'close_when']);
  expect(contractErrors({ assignee: 'TC', checkAt: '2026-12-04T00:30:00Z', doneWhen: 'pr-merged:1' }, policy)).toEqual([]);
  const w = world(policy);
  let err: unknown = null;
  try { w.ledger.add({ seat: 'OP', sessionId: 's', text: 'follow up', evidence: 'x' }); } catch (e) { err = e; }
  expect(err instanceof CommitmentContractError ? (err as CommitmentContractError).missing : err).toEqual(['owner', 'deadline', 'close_when']);
  expect(w.ledger.list('OP').length).toBe(0);
  expect(w.ledger.add(row('a', 'TC', 30)).created).toBe(true);
  // the extractor's shadow rows are not the contract's (they are never written by the live door)
  expect(w.ledger.add({ seat: 'OP', sessionId: 's2', text: 'shadow', evidence: 'x', source: 'extractor' }).created).toBe(true);
});

test('plan: JUD → JUDGE-BUTLER · nudge at the first due · close ⊕ one incident per owner at the second · ownerless closes · OP-owned left to OP', () => {
  const w = world();
  w.ledger.add(row('a', 'TC', 30)); w.ledger.add(row('b', 'TC', 30)); w.ledger.add(row('c', 'JUD', 30)); w.ledger.add(row('d', undefined, 30));
  w.ledger.add(row('e', 'OP', 30)); w.ledger.add(row('f', 'DSP', 90));
  w.ledger.markBlocked('OP', 'c-2', 'waiting on TC');
  const kinds = (min: number) => hygienePlan('OP', w.ledger.list('OP'), noProtect, T0 + min * MIN).map(a => a.kind === 'nudge' ? `nudge:${a.owner}:${a.ids.join('+')}` : a.kind === 'reowner' ? `reowner:${a.id}:${a.to}` : a.kind === 'close' ? `close:${a.id}:${a.owner || '-'}` : `incident:${a.key}`);
  expect(kinds(10)).toEqual(['reowner:c-3:JUDGE-BUTLER']);
  expect(kinds(31)).toEqual(['reowner:c-3:JUDGE-BUTLER', 'close:c-4:-', 'nudge:TC:c-1+c-2', 'nudge:JUDGE-BUTLER:c-3']);
  for (const id of ['c-1', 'c-2', 'c-3']) w.ledger.markNudged('OP', id, new Date(T0 + 31 * MIN).toISOString());
  expect(kinds(45)).toEqual(['reowner:c-3:JUDGE-BUTLER', 'close:c-4:-']);
  // second due: max(due + span, nudged + span) = 31 + 30 = 61 min
  expect(kinds(61)).toEqual(['reowner:c-3:JUDGE-BUTLER', 'close:c-4:-', 'close:c-1:TC', 'close:c-2:TC', 'incident:commitment-overdue:OP:TC', 'close:c-3:JUDGE-BUTLER', 'incident:commitment-overdue:OP:JUDGE-BUTLER']);
});

test('legacy backlog: a pre-contract row older than 24 h closes without a nudge · the mail cap keeps the biggest owners', () => {
  const p: HygienePolicy = { ...noProtect, perSweepMaxMails: 2 };
  const old = { createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' };
  const mk = (id: string, assignee: string, createdAt = '2026-12-04T00:00:00Z') => ({ id, layer: 'commitment' as const, seat: 'OP', sessionId: id, text: id, evidence: 'x', status: 'blocked' as const, source: 'explicit' as const, wakers: [], assignee, createdAt, updatedAt: createdAt, checkAt: new Date(Date.parse(createdAt) + 30 * MIN).toISOString() });
  const plan = hygienePlan('OP', [{ ...mk('L', 'TC'), ...old }, mk('a1', 'GUARDIAN'), mk('a2', 'GUARDIAN'), mk('b1', 'DSP'), mk('b2', 'DSP'), mk('b3', 'DSP'), mk('c1', 'MK')], p, T0 + 40 * MIN);
  expect(plan.map(a => a.kind === 'nudge' ? `nudge:${a.owner}:${a.ids.length}` : a.kind === 'close' ? `close:${a.id}` : a.kind)).toEqual(['close:L', 'nudge:DSP:3', 'nudge:GUARDIAN:2']);
});

test('sweep: nudge mails (one per owner) · rows marked · second sweep closes ⊕ incident · a failed mail leaves the row un-nudged', () => {
  const w = world();
  w.ledger.add(row('a', 'TC', 30)); w.ledger.add(row('b', 'UX', 30));
  const mails: string[] = []; const incidents: string[] = []; const audits: unknown[] = [];
  const ports = { post: (m: { to: string; refs: string[] }) => (m.to === 'UX' ? null : (mails.push(`${m.to}:${m.refs.join(',')}`), mails.length)),
    raise: (i: { key: string; owner: string }) => (incidents.push(`${i.key}@${i.owner}`), `${i.key} opened`) };
  const r1 = sweepHygiene('OP', { ledger: w.ledger, policy: noProtect, nowMs: T0 + 31 * MIN, ...ports, audit: (a) => audits.push(a) });
  expect([r1.nudged, mails]).toEqual([1, ['TC:commitment-hygiene:nudge,commitment:c-1']]);
  expect(w.ledger.get('OP', 'c-2')?.nudgedAt).toBe(undefined);
  const r2 = sweepHygiene('OP', { ledger: w.ledger, policy: noProtect, nowMs: T0 + 62 * MIN, ...ports });
  expect([r2.closed, incidents, w.ledger.get('OP', 'c-1')?.status]).toEqual([1, ['commitment-overdue:OP:TC@TC'], 'dropped']);
  expect(audits.length).toBe(1);
});

test('pulse digest: OP-owned and due → needs action · another owner → delegated N · OP-owned before due → not shown', () => {
  const w = world();
  w.ledger.add(row('mine', 'OP', 30)); w.ledger.add(row('theirs', 'TC', 30)); w.ledger.add(row('later', 'OP', 120));
  for (const id of ['c-1', 'c-2', 'c-3']) w.ledger.markBlocked('OP', id, 'waiting');
  const es = w.ledger.list('OP'); const now = T0 + 40 * MIN;
  expect(es.map(e => digestOwnerOf(e, policy, now))).toEqual(['mine', 'delegated', 'not-due']);
  const rows = classifyDigest(es, [], now, now - 60 * MIN, policy);
  expect(rows.map(r => `${r.bucket}:${r.commitmentId}`)).toEqual(['action:c-1', 'delegated:c-2']);
  expect(formatPulseDigest(rows, 0)!.split('\n')[0]).toContain('needs action 1 · scheduled wakes 0 · delegated 1');
  // without the policy (an injected test world) the old rule stands
  expect(classifyDigest(es, [], now, now - 60 * MIN).map(r => r.bucket)).toEqual(['action', 'action', 'action']);
});

test('S8 protection: recent activity · crown origin · open PR (or an unknown open list) are never auto-closed · nudges still go', () => {
  const now = T0 + 40 * 60 * MIN; // 40 h after T0
  const mk = (id: string, assignee: string, extra: Record<string, unknown> = {}) => ({ id, layer: 'commitment' as const, seat: 'OP', sessionId: `msg:${id.length}${id.charCodeAt(0)}`, text: `follow ${id}`, evidence: 'x', status: 'blocked' as const, source: 'explicit' as const, wakers: [], assignee,
    createdAt: new Date(T0).toISOString(), updatedAt: new Date(T0).toISOString(), checkAt: new Date(T0 + 30 * MIN).toISOString(), nudgedAt: new Date(T0 + 31 * MIN).toISOString(), ...extra });
  const rows = [mk('crown', 'TC'), mk('recent', 'TC', { updatedAt: new Date(now - 2 * 60 * MIN).toISOString() }), mk('openpr', 'TC', { text: 'Watch pr-merged:41001' }),
    mk('closedpr', 'TC', { text: 'Watch pr-merged:41002' }), mk('plain', 'TC'), mk('lonely', '')];
  const facts = protectFactsFrom((e) => (e.text === 'follow crown' ? { body: 'relay \u{1F451} words' } : null), new Set([41001]));
  expect(rows.map(e => protectReason(e, policy, now, facts) ?? '-')).toEqual(['crown-origin', 'recent-activity', 'open-pr:41001', '-', '-', '-']);
  const plan = hygienePlan('OP', rows, policy, now, facts);
  expect(plan.filter(a => a.kind === 'close').map(a => (a as { id: string }).id)).toEqual(['lonely', 'closedpr', 'plain']);
  // the open list unknown → a PR-referencing row is kept · no facts at all → only recent activity protects
  const unknown = protectFactsFrom(() => null, null);
  expect([protectReason(rows[3]!, policy, now, unknown), protectReason(rows[4]!, policy, now, unknown)]).toEqual(['pr-unknown', null]);
  expect(hygienePlan('OP', rows, policy, now, null).filter(a => a.kind === 'close').length).toBe(5);
  // a nudge (hygiene bookkeeping) is not activity: updatedAt stays
  const w = world(); w.ledger.add(row('n', 'TC', 30)); const before = w.ledger.get('OP', 'c-1')!.updatedAt;
  w.ledger.markNudged('OP', 'c-1', new Date(T0 + 31 * MIN).toISOString());
  expect(w.ledger.get('OP', 'c-1')!.updatedAt).toBe(before);
});
