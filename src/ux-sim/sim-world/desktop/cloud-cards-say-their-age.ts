import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { listCloudCardsOlderThanAgeLimit } from '../../../knowledge/cloud-card-age.js';
import { cloudStageCards } from '../../../app-rules/cloud-cards.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLOUD-CARDS-SAY-THEIR-AGE',
  title: 'Old cloud cards are found before they mislead',
  async run(ctx) {
    const contentDir = join(ctx.universeRoot, 'packs/cloud-expansion/content');
    const policyPath = join(ctx.universeRoot, 'packs/cloud-expansion/cloud-card-age-policy.json');
    mkdirSync(contentDir, { recursive: true });
    writeFileSync(policyPath, '{"maxAgeDays":30}');
    writeFileSync(join(contentDir, 'old-service.json'), JSON.stringify({
      id: 'old-service', title: 'Old service', body: 'Synthetic service', source: 'https://vendor.test/old-service',
      sources: [{ url: 'https://vendor.test/old-service', read: '2026-12-01T00:00:00Z' }],
    }));
    writeFileSync(join(contentDir, 'fresh-service.json'), JSON.stringify({
      id: 'fresh-service', title: 'Fresh service', source: 'https://vendor.test/fresh-service',
      sources: [{ url: 'https://vendor.test/fresh-service', read: '2027-03-01T00:00:00Z' }],
    }));
    writeFileSync(join(contentDir, 'unread-service.json'), JSON.stringify({
      id: 'unread-service', title: 'Unread service', source: 'https://vendor.test/unread-service',
      sources: [{ url: 'https://vendor.test/unread-service' }],
    }));

    const packRoot = join(ctx.universeRoot, 'packs/cloud-expansion');
    mkdirSync(join(packRoot, 'references'), { recursive: true });
    writeFileSync(join(packRoot, 'references/building-blocks.json'), JSON.stringify({ blocks: [{ id: 'service', clouds: { test: { card: 'cloud-expansion/old-service' } } }] }));
    writeFileSync(join(contentDir, 'when-cloud.json'), JSON.stringify({ id: 'when-cloud', body: 'Synthetic guidance', source: 'https://vendor.test/guide', sources: [{ read: '2027-03-01T00:00:00Z' }] }));
    const shown = cloudStageCards(['service'], packRoot);
    const cards = listCloudCardsOlderThanAgeLimit({ contentDir, policyPath, now: Date.parse('2027-03-10T00:00:00Z') });
    let unreadFailure = '';
    try {
      listCloudCardsOlderThanAgeLimit({ contentDir, policyPath: join(ctx.universeRoot, 'missing-policy.json'), now: Date.parse('2027-03-10T00:00:00Z') });
    } catch (error) {
      unreadFailure = error instanceof Error ? error.message : String(error);
    }
    const old = cards.find(card => card.id === 'old-service');
    const C1 = old?.link === 'https://vendor.test/old-service'
      && old?.text === 'Old service\nhttps://vendor.test/old-service\nread on 2026-12-01\nsource age: 99 days'
      && !cards.some(card => card.id === 'fresh-service');
    const E1 = cards.some(card => card.id === 'unread-service');
    const U1 = cards.map(card => card.id).join(',') === 'unread-service,old-service';
    const checks = {
      C1, E1, U1,
      shown_card_has_date: shown.block.includes('Source: https://vendor.test/old-service\nread on 2026-12-01'),
      unread_failure_is_loud: unreadFailure.startsWith('could not read cloud card age policy:'),
    };
    ctx.recorder.event('cloud-card-age.checks', checks);
    return Object.values(checks).every(Boolean)
      ? { ok: true }
      : simWorldFailure(JSON.stringify(checks), 'cloud card age checks failed');
  },
}];
