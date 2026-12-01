// kit/memory-steward + graphs/loop-agents/memory-steward lint/parity verification (MEMORY-STEWARD-LOOP · 0.4.2 P0).
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { lintSupervisor } from '../../loop-agent/v3/supervisor.js';
import { hasBody, kindBodyOf } from '../../loop-agent/registry.js';
import { parseMemoryStewardPack, planSeatConsolidation, type LoadedCard } from './index.js';

const REPO = resolve(import.meta.dir, '../../..');
const CARDS = join(REPO, 'graphs', 'loop-agents');

test('memory-steward agent.yaml + goal.yaml lint clean with parity and bind to shared kind memory-steward.observe', () => {
  const r = lintSupervisor('memory-steward', CARDS, { parity: true });
  expect([r.present, r.ok, r.errors, r.warnings]).toEqual([true, true, [], []]);
  expect(kindBodyOf('memory-steward')).toBe('memory-steward.observe');
  expect(hasBody('memory-steward')).toBe(true);
  const kpis = r.compiled!.kpis.map(k => [k.name, k.dir, k.target]);
  expect(kpis).toEqual([
    ['canary_recall_hit_rate', 'at_least', 0.95],
    ['stale_cards', 'at_most', 0],
  ]);
});

test('graphs/policies/memory-steward.yaml parses cleanly and rejects invalid packs', () => {
  const raw = readFileSync(join(REPO, 'graphs', 'policies', 'memory-steward.yaml'), 'utf8');
  const ok = parseMemoryStewardPack(raw);
  expect(ok.errors).toEqual([]);
  expect(ok.pack).toEqual({
    seats: ['OP', 'BRD', 'TC', 'JUD'],
    cardKind: 'status',
    archiveDir: '_steward_archive',
    lockFile: '.steward.lock',
    stateFile: 'memory-steward.json',
  });
  const bad = parseMemoryStewardPack('seats: []\ncard_kind: ""\narchive_dir: "../bad"\n');
  expect(bad.pack).toBeNull();
  expect(bad.errors).toEqual([
    'seats must contain at least one valid seat id',
    'card_kind is required',
    'archive_dir must be a safe directory name',
    'lock_file must be a safe file name',
    'state_file must be a safe file name',
  ]);
});

test('planSeatConsolidation groups 3 duplicates into 1 lossless survivor, invalidates superseded & expired', () => {
  const nowMs = Date.parse('2026-12-01T12:00:00.000Z');
  const futureIso = new Date(nowMs + 86_400_000).toISOString();
  const pastIso = new Date(nowMs - 86_400_000).toISOString();
  const mk = (name: string, description: string, body: string, mtimeMs: number, extra: Partial<LoadedCard['entry']> = {}): LoadedCard => ({
    entry: { name, description, type: 'feedback', body, links: extra.links ?? [], file: `${name}.md`, ...extra },
    rawText: body,
    mtimeMs,
    bytes: Buffer.byteLength(body, 'utf8'),
  });
  const cards: LoadedCard[] = [
    mk('dup-1', '배포 수칙', '원격 프리게이트 통과 후 착지한다.', nowMs - 3000, { links: ['link-a'] }),
    mk('dup-2', '배포 수칙', '원격 프리게이트 통과 후 착지한다.', nowMs - 2000, { links: ['link-b'] }),
    mk('dup-3', '배포 수칙', '원격 프리게이트 통과 후 착지한다.\n추가 근거 링크 포함', nowMs - 1000),
    mk('crown-old', `만료 ${futureIso}`, '옛 지시', nowMs - 5000),
    mk('crown-new', `만료 ${futureIso}`, '새 지시\nsupersedes: crown-old', nowMs - 500, { pinned: true }),
    mk('crown-exp', `만료 ${pastIso}`, '만료된 지시', nowMs - 9000),
  ];
  const plan = planSeatConsolidation(cards, nowMs, 32768, 0.85);
  expect(plan.duplicateArchives.length).toBe(2);
  expect([...plan.supersededNames]).toEqual(['crown-old']);
  expect([...plan.expiredNames]).toEqual(['crown-exp']);
  expect(plan.survivors.map(s => s.entry.name).sort()).toEqual(['crown-new', 'dup-3']);
  const dupSurvivor = plan.survivors.find(s => s.entry.name === 'dup-3')!.entry;
  expect(dupSurvivor.links.sort()).toEqual(['link-a', 'link-b']);
  expect(dupSurvivor.body).toContain('추가 근거 링크 포함');
});
