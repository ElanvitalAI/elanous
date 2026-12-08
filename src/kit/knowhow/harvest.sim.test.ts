import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readTriggerDecl, openTriggerRegistry, registerTrigger, triggerScope } from '../../loops/trigger-registry.js';
import { seatKnowhowCards } from './index.js';
import { harvestFleet, planHarvest } from './harvest.js';

const now = new Date('2026-12-06T03:00:00Z');
const root = join(import.meta.dir, '../../..');
const card = (number: string, title: string, situation: string, measure = '(없음)') => [
  `## K-TRAIN-MANAGER-${number} ${title} (2026-12-05)`,
  `- 상황: ${situation}`,
  '- 처방(힐링): Refresh the receipt.',
  `- 재는 명령: ${measure}`,
  '- 검증: 2026-12-05 참',
  '- 출처: train-manager · 상태: active',
].join('\n');

test('daily HQ registration starts live', () => {
  const dir = mkdtempSync(join(tmpdir(), 'harvest-trigger-'));
  const db = openTriggerRegistry(dir);
  try {
    const decl = readTriggerDecl('graphs/triggers/knowhow-harvest.yaml', root);
    expect(triggerScope(decl)).toBe('hq');
    expect(decl.cron).toBe('17 2 * * *');
    expect(registerTrigger(db, decl).row.stage).toBe('live');
    expect(readFileSync(join(root, 'graphs/triggers/recipes.yaml'), 'utf8')).toContain('harvest-live.ts');
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('two hosts produce one documentation PR, with one source ledger row per distinct card', () => {
  const seeds = { 'train-manager': card('099', 'Already preserved', 'Known') };
  const learned = {
    alpha: { 'train-manager': card('025', 'Refresh stale receipt', 'Head changed') },
    beta: { 'train-manager': [
      card('001', 'refresh stale receipt', 'head  changed', 'eln land status'),
      card('002', 'Restore check host', 'Worker disconnected'),
      card('003', 'Already preserved', 'Known'),
    ].join('\n\n') },
  };
  const before = JSON.stringify(learned);
  const prs: Array<ReturnType<typeof planHarvest>> = [];
  const read = (host: string) => learned[host as keyof typeof learned]!;
  const result = harvestFleet(seeds, ['beta', 'alpha'], read, plan => {
    prs.push(plan);
    return 'test-pr';
  }, 100, now);
  expect(result).toEqual({ pr: 'test-pr', cards: 2, unavailable: [], readHosts: 2 });
  expect(prs).toHaveLength(1);
  const plan = prs[0]!;
  expect(plan.rows.map(row => [row.card, row.sources])).toEqual([
    ['K-TRAIN-MANAGER-100', [{ host: 'alpha', card: 'K-TRAIN-MANAGER-025' }, { host: 'beta', card: 'K-TRAIN-MANAGER-001' }]],
    ['K-TRAIN-MANAGER-101', [{ host: 'beta', card: 'K-TRAIN-MANAGER-002' }]],
  ]);
  expect(seatKnowhowCards(plan.packs['train-manager']!, 'TRAIN-MANAGER').map(c => c.status))
    .toEqual(['active', 'active', 'unproven']);
  expect(JSON.stringify(learned)).toBe(before);
  expect(harvestFleet(plan.packs, ['alpha', 'beta'], read, () => { throw new Error('Duplicate PR'); }, 100, now).pr).toBeNull();
});

test('a failed host is reported and its cards can be picked up on the next run', () => {
  const result = harvestFleet({ 'train-manager': '' }, ['alpha'], () => { throw new Error('unreachable'); },
    () => { throw new Error('Empty PR'); }, 100, now);
  expect(result).toEqual({ pr: null, cards: 0, unavailable: ['alpha'], readHosts: 0 });
});
