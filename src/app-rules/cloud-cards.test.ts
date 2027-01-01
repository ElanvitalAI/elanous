import { expect, test } from 'bun:test';
import { cloudStageCards, selectCloudCardIds } from './cloud-cards.js';

const blocks = [
  { id: 'files', clouds: { one: { card: 'cloud-expansion/files' } } },
  { id: 'database-file', clouds: { one: { card: 'cloud-expansion/database' } } },
  { id: 'sign-in', clouds: { one: { card: 'cloud-expansion/sign-in' } } },
  { id: 'queue', clouds: { one: { card: 'cloud-expansion/queue' } } },
  { id: 'other', clouds: { one: { card: 'cloud-expansion/other' } } },
];
test('selects only present parts, deduplicated and capped at five', () => {
  expect(selectCloudCardIds([], blocks)).toEqual(['cloud-expansion/when-cloud']);
  expect(selectCloudCardIds(['missing', 'files', 'files', 'database-file', 'sign-in', 'queue', 'other'], blocks)).toEqual([
    'cloud-expansion/when-cloud', 'cloud-expansion/files', 'cloud-expansion/database', 'cloud-expansion/sign-in', 'cloud-expansion/queue',
  ]);
});
test('reads real bodies and sources for the selected three parts', () => {
  const result = cloudStageCards(['files', 'database-file', 'sign-in']);
  for (const card of result.cards) {
    expect(card.readOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(result.block).toContain(`Source: ${card.source}\nread on ${card.readOn}`);
  }
  expect(result.ids).toEqual(['cloud-expansion/when-cloud', 'cloud-expansion/files', 'cloud-expansion/database', 'cloud-expansion/sign-in']);
  expect(result.cards.map(card => card.source)).toEqual([
    'https://docs.cloud.google.com/architecture/framework/cost-optimization',
    'https://docs.cloud.google.com/storage/docs/introduction',
    'https://docs.cloud.google.com/sql/docs/postgres/introduction',
    'https://docs.cloud.google.com/identity-platform/docs/product-comparison',
  ]);
  expect(result.cards.every(card => Boolean(card.body.trim()))).toBe(true);
  expect(() => cloudStageCards([], '/nonexistent-cloud-pack')).toThrow();
  expect(() => cloudStageCards(['unknown'])).toThrow('Unknown cloud part');
});
