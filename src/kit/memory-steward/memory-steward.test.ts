// kit/memory-steward + graphs/loop-agents/memory-steward lint/parity verification (MEMORY-STEWARD-LOOP · 0.4.2 P0).
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { lintSupervisor } from '../../loop-agent/v3/supervisor.js';
import { hasBody, kindBodyOf } from '../../loop-agent/registry.js';
import { buildAutoCanaryQuestions, parseMemoryStewardPack, planSeatConsolidation, planSeatConsolidationWithSeries, type LoadedCard } from './index.js';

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
    seriesNamePattern: '^(.+)-\\d{8}-\\d{4}$',
  });
  const noGroup = parseMemoryStewardPack('seats: [OP]\ncard_kind: status\narchive_dir: a\nlock_file: l\nstate_file: s.json\nseries_name_pattern: "-\\\\d{8}$"\n');
  expect(noGroup.pack).toBeNull();
  expect(noGroup.errors).toEqual(['series_name_pattern invalid: needs one capture group']);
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

// MEMORY-STEWARD-NEVER-RAN (12-03 live): TC held 180 `mail-digest-TC-<stamp>` cards + 2 lessons → canary 13/180 (0.0722).
const SERIES = { pattern: '^(.+)-\\d{8}-\\d{4}$', keepLatest: 3 };
const card = (name: string, description: string, mtimeMs: number, extra: Partial<LoadedCard['entry']> = {}): LoadedCard => ({
  // each digest lists different mails, so bodies differ (as live) and the dedup floor never merges them
  entry: { name, description, type: 'project', body: `${description}\n- ${name} 고유 우편 목록`, links: [], file: `${name}.md`, ...extra },
  rawText: description,
  mtimeMs,
  bytes: Buffer.byteLength(description, 'utf8'),
});

test('series retention keeps the newest 3 per stamped family, never a pinned card, never an unstamped card', () => {
  const nowMs = Date.parse('2026-12-03T13:40:00.000Z');
  const cards: LoadedCard[] = [
    card('mail-digest-TC-20261202-0858', 'TC acked 2 mails: 0 decisions', nowMs - 9000),
    card('mail-digest-TC-20261202-0902', 'TC acked 4 mails: 1 decisions', nowMs - 8000, { pinned: true }),
    card('mail-digest-TC-20261203-0039', 'TC acked 2 mails: 1 decisions', nowMs - 7000),
    card('mail-digest-TC-20261203-1220', 'TC acked 14 mails: 0 decisions', nowMs - 6000),
    card('mail-digest-TC-20261203-1232', 'TC acked 4 mails: 0 decisions', nowMs - 5000),
    card('mail-digest-TC-20261203-1334', 'TC acked 2 mails: 0 decisions', nowMs - 4000),
    card('tc-batch-followups-avoid-pingpong', 'TC 반복 깨움·우편 왕복을 줄이는 수행선 점검 방식', nowMs - 3000),
    card('crown-relay-20261201-0900', '대표 지시 1', nowMs - 9500),
    card('crown-relay-20261202-0900', '대표 지시 2', nowMs - 9400),
    card('crown-relay-20261203-0900', '대표 지시 3', nowMs - 9300),
    card('crown-relay-20261203-1000', '대표 지시 4', nowMs - 9200),
  ];
  const plan = planSeatConsolidationWithSeries(cards, nowMs, { maxCardBytes: 32768, dedupSimilarityFloor: 0.85, series: SERIES });
  expect([...plan.seriesNames].sort()).toEqual(['mail-digest-TC-20261202-0858', 'mail-digest-TC-20261203-0039']);
  expect(plan.survivors.map(s => s.entry.name).sort()).toEqual([
    'mail-digest-TC-20261202-0902',
    'mail-digest-TC-20261203-1220',
    'mail-digest-TC-20261203-1232',
    'mail-digest-TC-20261203-1334',
    'tc-batch-followups-avoid-pingpong',
    'crown-relay-20261201-0900',
    'crown-relay-20261202-0900',
    'crown-relay-20261203-0900',
    'crown-relay-20261203-1000',
  ].sort());
  const off = planSeatConsolidation(cards, nowMs, 32768, 0.85);
  expect(off.seriesArchives?.length ?? 0).toBe(0);
});

test('canary asks a stamp-only series ONCE and accepts any member; distinct cards keep their own question', () => {
  const entries = [
    card('mail-digest-TC-20261203-1220', 'TC acked 14 mails: 0 decisions', 0).entry,
    card('mail-digest-TC-20261203-1232', 'TC acked 14 mails: 0 decisions', 0).entry,
    card('mail-digest-TC-20261203-1334', 'TC acked 14 mails: 0 decisions', 0).entry,
    card('tc-avoid-duplicate-followups', 'TC 중복 후속 칸을 만들지 않는 점검', 0).entry,
  ];
  const qs = buildAutoCanaryQuestions(entries);
  expect(qs.length).toBe(2);
  expect(qs[0]!.acceptCards).toEqual(['mail-digest-TC-20261203-1220', 'mail-digest-TC-20261203-1232', 'mail-digest-TC-20261203-1334']);
  expect(qs[1]!.expectedCard).toBe('tc-avoid-duplicate-followups');
  expect(qs[1]!.acceptCards).toBeUndefined();
});
