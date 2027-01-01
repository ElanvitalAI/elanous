// SCENE GUARDIAN-SCALE-CANDIDATES-LEDGER-1209 (P0 · owner GUARDIAN · co GATE-DESK/TC) — the 12-09 22:58 KST shape, LLM 0 · no ssh:
//   S1 judge lane fair share: pregate 20 queued ⊕ pr-facts 140 queued on one 10-slot shared pool → pr-facts launches ≥ 4 a pass
//      (was 1: pregate priority 2 took every slot past pr-facts' min_share 1 · queue 135–140 · running 0–1).
//   S2 repeated refusal: «빈 후보 호스트 없음» 2× inside 30 min → one incident key per lane per KST day (owner GUARDIAN) · 1× → none ·
//      refusals older than the window → none (21:39–23:0x nobody escalated).
//   S3 the fact collector the spot fleet's budget pace reads (vm-roster) runs in the reflex lane — never behind hq_max again
//      (21:12–23:03 every window «hq_max − supervisor reserve reached» → snapshot stale → «budget pace unknown» on every spot launch).
// Numbers = the shipped graphs/policies/job-kinds.yaml · graphs/triggers/vm-roster.yaml. Host names are scene names (vm*).
import { readGraphFile } from '../../graph-v2/graph-document.js';
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit } from './index.js';
import { parseRefusalIncidentPolicy, refusalStreaks } from './live.js';
import type { CapRow } from './capacity.js';

const repo = resolve(import.meta.dir, '../../..');
const packText = readFileSync(join(repo, 'graphs/policies/job-kinds.yaml'), 'utf8');
const kinds = parseJobKinds(packText);
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test('S1 judge lane fair share: 140 pr-facts behind 20 pregates on one shared 10-slot pool → pr-facts ≥ 4 a pass', () => {
  const dir = mkdtempSync(join(tmpdir(), 'scale-fairshare-')); dirs.push(dir);
  const store = fileDeskStore(dir, () => 0);
  for (let pr = 1; pr <= 20; pr++) submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: String(pr), head: 'a'.repeat(40) } }, 0);
  for (let pr = 101; pr <= 240; pr++) submit(store, kinds, { kind: 'pr-facts', by: 'JUDGE-BUTLER', params: { pr: String(pr), head: 'b'.repeat(40), old: 'none', policy: 'p' } }, 0);
  // the 12-09 shape: both lanes list the same physical hosts (one pool spent once per pass · GATE-DESK-DISPATCH-ZERO)
  const pool = [{ host: 'vm1', free: 4 }, { host: 'vm2', free: 2 }, { host: 'vm3', free: 2 }, { host: 'vm4', free: 2 }];
  const r = dispatchOnce(store, kinds, { nowMs: 1, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => 7, room: () => pool, prHeads: () => ({ fetchedAtMs: 1, heads: new Map(Array.from({ length: 20 }, (_, i) => [i + 1, 'a'.repeat(40)])), files: new Map(Array.from({ length: 20 }, (_, i) => [i + 1, [{ path: 'readme.md' }]])) }), registryHosts: () => new Set(pool.map((h) => h.host)) });
  const by = (k: string) => r.launched.filter((l) => l.kind === k).length;
  expect(r.launched).toHaveLength(10);
  // literal split (OPS-RULES 11): pregate min_share 1 → pr-facts min_share 4 → the rest by priority (pregate 2 before pr-facts 2.5)
  expect({ prFacts: by('pr-facts'), pregate: by('pregate-light') }).toEqual({ prFacts: 4, pregate: 6 }); // was 1 : 9 — pregate keeps its share
  expect(kinds.kinds.get('pr-facts')!.minShare).toBe(4);
});

const resp = (min: number, lane: string, decision: 'refused' | 'approved', why = '빈 후보 호스트 없음 · 목적별 유료 호스트 4 · 카탈로그·보류 검사 통과 0'): CapRow => ({
  v: 1, id: `response-${min}-${lane}`, type: 'response', at: new Date(Date.UTC(2026, 11, 9, 13, 0) + min * 60_000).toISOString(), by: 'GUARDIAN', why,
  requestId: `request-${min}`, requestKind: 'scale-up', lane, decision, grantedSlots: 0, hosts: [], leaseIds: [], costEstKrw: 0,
});
const at = (min: number) => Date.UTC(2026, 11, 9, 13, 0) + min * 60_000;

test('S2 repeated refusal → one incident key to GUARDIAN · below the count or outside the window → none', () => {
  const p = parseRefusalIncidentPolicy(packText);
  expect(p).toEqual({ count: 2, windowMin: 30 });
  const three = [resp(0, 'test-run', 'refused'), resp(10, 'test-run', 'refused'), resp(20, 'test-run', 'refused'), resp(20, 'pregate', 'refused')];
  expect(refusalStreaks(three, at(21), p!).map((s) => `${s.key} ${s.refused}`)).toEqual(['gate-desk-scale-refused:lane:test-run:2026-12-09 3']);
  expect(refusalStreaks(three.slice(1), at(21), p!).map(s => s.refused)).toEqual([2]); // #46944: two refusals trigger.
  expect(refusalStreaks(three.slice(2), at(21), p!)).toEqual([]);                       // One refusal per lane is below the policy threshold.
  expect(refusalStreaks(three, at(45), p!)).toEqual([]);                                // the window moved past the first two
  expect(refusalStreaks([...three, resp(25, 'test-run', 'approved')], at(26), p!)).toEqual([]); // #46944: approval ends a consecutive refusal streak
  expect(refusalStreaks(three, at(21), p!)[0]!.whys).toEqual(['빈 후보 호스트 없음 · 목적별 유료 호스트 4 · 카탈로그·보류 검사 통과 0']);
});

test('S3 vm-roster (the spot fleet budget-pace source) is a reflex trigger — outside hq_max', () => {
  const doc = readGraphFile(join(repo, 'graphs/triggers/vm-roster.yaml')) as { loop?: { lane?: string }; nodes?: Array<{ kind: string; recipe?: string }> };
  expect(doc.loop?.lane).toBe('reflex');
  // reflex = deterministic: every node is a command recipe or a gate (LLM 0)
  expect((doc.nodes ?? []).every((n) => n.kind === 'gate' || (n.kind === 'agent' && /^cmd:/u.test(n.recipe ?? '')))).toBe(true);
});
