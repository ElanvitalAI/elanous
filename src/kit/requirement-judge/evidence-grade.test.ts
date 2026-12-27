import { expect, test } from 'bun:test';
import { evidenceGrade, signatureGrade } from './evidence-grade.js';

const line = (kind: string) => `실제 증명 ${kind} — file:receipt · 칸 CELL · rc 0`;
const base = { cell: 'CELL', boundaries: ['device', 'server'], essential: 'device', scene: 'judge/example', verified: new Set([line('device'), line('server')]) };
const run = (kind: string, tag = 'provenance: prod/real') => `${line(kind)}\n${tag}`;
test('grades observed real boundaries and never promotes untagged evidence', () => {
  expect(evidenceGrade({ ...base, evidence: '' })).toEqual({ grade: 'sim', mix: 'mix: device=sim(judge/example) · server=sim(judge/example)' });
  expect(evidenceGrade({ ...base, evidence: run('device') }).grade).toBe('hybrid');
  expect(evidenceGrade({ ...base, evidence: `${run('device')}\n${run('server')}` }).grade).toBe('real');
  expect(evidenceGrade({ ...base, evidence: run('device', '') }).grade).toBe('sim');
  expect(evidenceGrade({ ...base, evidence: run('device', 'provenance: sim/real') }).grade).toBe('sim');
  expect(evidenceGrade({ ...base, verified: new Set(), evidence: run('device') }).grade).toBe('sim');
});

test('requires the matching successful run, not a tag or another cell', () => {
  expect(evidenceGrade({ ...base, evidence: `${line('device').replace('rc 0', 'rc 1')}\nprovenance: prod/real` }).grade).toBe('sim');
  expect(evidenceGrade({ ...base, evidence: `${line('device').replace('칸 CELL', '칸 OTHER')}\nprovenance: prod/real` }).grade).toBe('sim');
  expect(evidenceGrade({ ...base, evidence: `${run('server')}` }).grade).toBe('sim');
  expect(evidenceGrade({ ...base, evidence: run('device', 'provenance: test/real') }).grade).toBe('hybrid');
  expect(evidenceGrade({ ...base, evidence: run('device', 'provenance: prod/real · clock=sim') }).grade).toBe('sim');
  expect(evidenceGrade({ ...base, essential: undefined, evidence: run('device') }).grade).toBe('sim');
});

test('only versioned signatures count, using the latest grade update', () => {
  expect(signatureGrade('🟢 판정 집사 서명 old · grade=hybrid · mix: server=real')).toBe('unknown');
  expect(signatureGrade('🟢 판정 집사 서명 now · evidence-grade@1 · grade=sim · mix: server=sim(fake)\n🟢 판정 집사 등급 갱신 later · evidence-grade@1 · grade=hybrid · mix: server=real')).toBe('hybrid');
  expect(signatureGrade('🟢 판정 집사 서명 first · evidence-grade@1 · grade=real · mix: server=real\n🟢 판정 집사 서명 later · grade=hybrid')).toBe('unknown');
});
