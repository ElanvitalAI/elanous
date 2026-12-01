// MAIL-CAPS-IMPORTANCE (대표 12-01 07:0x) — literal expectations, independent of the product's constants (rule 11):
//   «루프 목소리 P1 15통/시 → 15통 즉시» · «info 20통 → 묶음 1통 본문 20» · «중복 → 거부» · ✋ climbs per cause all reach OP · seeds 1–5.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCard } from '../../loop-agent/card.js';
import { fileAgentMemory } from '../../loop-agent/memory.js';
import { voiceAgent, type AgentBody, type AgentPorts, type VoiceMessage } from '../../loop-agent/runtime.js';
import { flushProxyDigest } from '../../msg/proxy-lane.js';
import { appendDiverted } from '../../msg/diverted-mail.js';
import { MsgStore } from '../../msg/msg-store.js';
import { importanceBatches, importanceVerdict, MAIL_IMPORTANCE_PATH, noteVoiceSeen, parseMailImportance } from './index.js';

const T0 = Date.parse('2026-12-01T07:00:00Z');
const stubBody: AgentBody = { observe: () => ({ kpi: 0, subjects: [], facts: [] }), plan: () => [], actions: {} };
function rig(seed: number) {
  const root = mkdtempSync(join(tmpdir(), `mail-imp-${seed}-`));
  const prompts: string[] = [];
  const ports: AgentPorts = { memory: fileAgentMemory(root, 'dsp', 'OP'), post: () => null, beat: () => undefined, holdOn: () => null,
    llm: { complete: async (_s: string, u: string) => { prompts.push(u); return { model: 'sim', text: '{"reply":"확인","actions":[]}' }; } } };
  const card = loadCard('dsp');
  const deps = (min: number) => ({ card, body: stubBody, ports, now: new Date(T0 + min * 60_000), situation: '' });
  return { root, ports, prompts, deps };
}
const mail = (id: number, from: string, body: string, o: Partial<VoiceMessage> = {}): VoiceMessage =>
  ({ id, from, body, at: new Date(T0).toISOString(), channel: 'mail', thread: `mail:${from}`, ...o });

describe('policy — graphs/policies/mail-importance.yaml', () => {
  test('the shipped file reads: P1 → immediate · 5 immediate kinds · info/status batch · 60 min dedupe', () => {
    const p = parseMailImportance(readFileSync(MAIL_IMPORTANCE_PATH, 'utf8'));
    expect(p.immediatePriorityMin).toBe(1);
    expect([...p.immediateKinds]).toEqual(['request', 'decision', 'alert', 'question', 'consult', 'coord']);
    expect([...p.batchKinds]).toEqual(['info', 'status', 'report', 'progress']);
    expect(p.dedupeWindowMs).toBe(3_600_000);
  });
  test('importance, never a count', () => {
    expect(importanceBatches({ kind: 'info' })).toBe(true);
    expect(importanceBatches({ kind: 'status', priority: 0 })).toBe(true);
    expect(importanceBatches({ kind: 'info', priority: 1 })).toBe(false); // P0
    expect(importanceBatches({ kind: 'info', priority: 2 })).toBe(false); // urgent
    expect(importanceBatches({ kind: 'info', hand: true })).toBe(false); // ✋
    expect(importanceBatches({ kind: 'info', incident: true })).toBe(false);
    expect(importanceBatches({ kind: 'info', answer: true })).toBe(false);
    for (const k of ['request', 'decision', 'alert', 'question', 'consult']) expect(importanceBatches({ kind: k })).toBe(false);
    expect(importanceBatches({ kind: null })).toBe(false); // unknown kind = heard at once
    const hist = Array.from({ length: 50 }, (_, i) => ({ at: T0 - i * 1000, hash: `h${i}` }));
    expect(importanceVerdict(hist, { hash: 'new', batch: false }, T0, 3_600_000)).toEqual({ verdict: 'immediate' }); // 50 before it — still at once
    expect(importanceVerdict(hist, { hash: 'h3', batch: false }, T0, 3_600_000)).toEqual({ verdict: 'duplicate', firstAt: T0 - 3000 });
    expect(importanceVerdict([{ at: T0 - 3_600_000, hash: 'h' }], { hash: 'h', batch: false }, T0, 3_600_000)).toEqual({ verdict: 'immediate' }); // window passed
  });
  test('noteVoiceSeen: same sender ⊕ body → duplicate · another sender or body → not · the caller records only once answered', () => {
    const a = noteVoiceSeen([], 'OP', '왜 V-1?', null, T0);
    expect(a.duplicate).toBeNull();
    const seen = [...a.seen, a.entry];
    expect(noteVoiceSeen(seen, 'op', '왜  V-1? ', null, T0 + 60_000).duplicate).toEqual({ firstAt: T0 });
    expect(noteVoiceSeen(seen, 'TC', '왜 V-1?', null, T0 + 60_000).duplicate).toBeNull();
    expect(noteVoiceSeen(seen, 'OP', 'V-2 는?', null, T0 + 60_000).duplicate).toBeNull();
    expect(noteVoiceSeen(a.seen, 'OP', '왜 V-1?', null, T0 + 60_000).duplicate).toBeNull(); // not recorded = not answered
  });
});

describe('loop voice (v2 card · own-inbox mail) — seeds 1–5', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed}: 루프 목소리 P1 15통/시 → 15통 즉시 · info 20통 → 묶음 1통 본문 20 · 중복 → 거부`, async () => {
      const r = rig(seed);
      // 15 different P1 questions inside one hour → 15 LLM turns, none folded (the old card folded the 7th: «예산 초과(6/h)»)
      const p1: boolean[] = [];
      for (let i = 0; i < 15; i++) p1.push((await voiceAgent(r.deps(i * 3), mail(100 + i, i % 2 ? 'OP' : 'BRD', `P1 #${seed}-${i} 손 ${i + seed}명 대기 — 배정 멈췄나?`, { kind: 'question', priority: 1 }))).folded);
      expect(p1).toEqual(Array(15).fill(false));
      expect(r.prompts.length).toBe(15);
      // 20 low-priority info posts → 20 «묶음» replies, no LLM turn
      const info: string[] = [];
      for (let i = 0; i < 20; i++) info.push((await voiceAgent(r.deps(46), mail(200 + i, 'TC', `info ${seed}-${i}: 칸 C-${i} 진행 중`, { kind: 'info' }))).reply);
      expect(info.every(x => x.includes('· 묶음]'))).toBe(true);
      expect(r.prompts.length).toBe(15);
      // the next immediate turn carries ONE digest block with every body (20)
      await voiceAgent(r.deps(47), mail(300, 'OP', `지금 손 상태? ${seed}`, { kind: 'question' }));
      expect(r.prompts.length).toBe(16);
      const last = r.prompts[15]!;
      expect(last.match(/## 묶음 — /gu)?.length).toBe(1);
      expect(last).toContain('info 20통');
      for (let i = 0; i < 20; i++) expect(last).toContain(`info ${seed}-${i}: 칸 C-${i} 진행 중`);
      // the digest is consumed once: the next immediate turn has no block
      await voiceAgent(r.deps(48), mail(301, 'OP', `다음 질문 ${seed}`, { kind: 'question' }));
      expect(r.prompts[16]!).not.toContain('## 묶음 — ');
      // the same body again inside the hour → refused (no LLM) with the original's time
      const dup = await voiceAgent(r.deps(49), mail(302, 'BRD', `P1 #${seed}-0 손 ${seed}명 대기 — 배정 멈췄나?`, { kind: 'question', priority: 1 }));
      expect(dup.reply).toContain('· 중복]');
      expect(dup.reply).toContain('07:00Z');
      expect(r.prompts.length).toBe(17);
      // the same incident in other words (dedupKey ref) → refused too · a ✋ is never deduped
      await voiceAgent(r.deps(50), mail(303, 'GUARDIAN', `land-stall ${seed}`, { kind: 'alert', refs: [`dedupKey:land-stall-${seed}`] }));
      const dup2 = await voiceAgent(r.deps(51), mail(304, 'GUARDIAN', `착지 멈춤 다시 ${seed}`, { kind: 'alert', refs: [`dedupKey:land-stall-${seed}`] }));
      expect(dup2.reply).toContain('· 중복]');
      // another sender with the same words gets its own answer
      const other = await voiceAgent(r.deps(53), mail(305, 'TC', `P1 #${seed}-0 손 ${seed}명 대기 — 배정 멈췄나?`, { kind: 'question', priority: 1 }));
      expect(other.reply).not.toContain('· 중복]');
      const h1 = await voiceAgent(r.deps(52), { id: 400, from: 'HAND-01', body: '[✋ HUMAN] 막힘', at: new Date(T0).toISOString(), channel: 'hand', thread: 'hand:HAND-01' });
      const h2 = await voiceAgent(r.deps(52), { id: 401, from: 'HAND-01', body: '[✋ HUMAN] 막힘', at: new Date(T0).toISOString(), channel: 'hand', thread: 'hand:HAND-01' });
      expect([h1.folded, h2.folded]).toEqual([false, false]);
    });
  }
});

describe('proxy lane digest (same kit) — info 20통 → 1통 본문 20', () => {
  test('20 batched CLAUDE-OP info posts → one digest mail row with every body', () => {
    const root = mkdtempSync(join(tmpdir(), 'mail-imp-digest-'));
    for (let i = 0; i < 20; i++) appendDiverted('proxy-digest', { seat: 'OP', from: 'CLAUDE-OP', kind: 'info', body: `정보 ${i}: 레일 08:40`, at: new Date(T0 + i * 1000).toISOString(), refs: [] }, root);
    const rows: Array<{ body: string }> = [];
    expect(flushProxyDigest(row => { rows.push(row); }, 'OP', root)).toBe(20);
    expect(rows.length).toBe(1);
    for (let i = 0; i < 20; i++) expect(rows[0]!.body).toContain(`정보 ${i}: 레일 08:40`);
    expect(rows[0]!.body).toContain('20 info posts');
  });
});

describe('✋ climb (msg-store) — no count, only the same ✋ folds', () => {
  test('5 different ✋ escalations to OP in 10 min → 5 rows · the same ✋ again → folded into its row', () => {
    const store = new MsgStore(join(mkdtempSync(join(tmpdir(), 'mail-imp-hand-')), 'm.db'));
    const ids = new Set<number>();
    for (let i = 0; i < 5; i++) ids.add(store.appendWithProvenance({ from: 'TC', to: 'OP', kind: 'request', intent: 'alert', body: `✋ cause ${i} climbs`, refs: [`hand-escalated-from:${900 + i}`, 'hand-escalation:auto'] }, `esc:${900 + i}:a`).id);
    expect(ids.size).toBe(5);
    const again = store.appendWithProvenance({ from: 'TC', to: 'OP', kind: 'request', intent: 'alert', body: '✋ cause 0 climbs (again, other words)', refs: ['hand-escalated-from:900', 'hand-escalation:auto'] }, 'esc:900:b');
    expect(ids.has(again.id)).toBe(true);
  });
});

describe('a folded turn is never «already answered»', () => {
  test('LLM error on the first post → the same post again gets a fresh turn (not «중복»)', async () => {
    const r = rig(9);
    let fail = true;
    const ports: AgentPorts = { ...r.ports, llm: { complete: async () => { if (fail) { fail = false; throw new Error('overloaded'); } return { model: 'sim', text: '{"reply":"확인","actions":[]}' }; } } };
    const d = (min: number) => ({ ...r.deps(min), ports });
    const a = await voiceAgent(d(0), mail(1, 'OP', '배정 멈췄나?', { kind: 'question' }));
    expect(a.folded).toBe(true);
    const b = await voiceAgent(d(1), mail(2, 'OP', '배정 멈췄나?', { kind: 'question' }));
    expect(b.folded).toBe(false);
    const c = await voiceAgent(d(2), mail(3, 'OP', '배정 멈췄나?', { kind: 'question' }));
    expect(c.reply).toContain('· 중복]');
  });
});
