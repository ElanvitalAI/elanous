import { expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { validateKnowledgePack } from './write.js';
import { featureTable } from '../members/feature-access-rules.js';

const root = join(import.meta.dir, '../../packs/cloud-expansion');
const json = (path: string) => JSON.parse(readFileSync(join(root, path), 'utf8'));
const cards = readdirSync(join(root, 'content')).map(file => ({ file, ...json(`content/${file}`) }));
const { vendors, blocks } = json('references/building-blocks.json');
const row = (vendor: string) => featureTable.find(item => item.id === (vendor === 'gcp' ? 'cloud-expansion' : `cloud-expansion-${vendor}`));

test('every card is listed, valid, dated, and names no amount of money', () => {
  const { manifest } = validateKnowledgePack(root);
  expect(manifest.content.map(entry => entry.path).sort()).toEqual(cards.map(card => `content/${card.file}`).sort());
  for (const card of cards) {
    expect(`${card.id}.json`).toBe(card.file);
    expect(card.source).toBe(card.sources[0].url);
    for (const source of card.sources) {
      expect(source.url).toStartWith('https://');
      expect(Date.parse(source.read)).toBeGreaterThan(0);
    }
    expect(card.body).not.toMatch(/[$₩€]\s?\d|\d\s?(?:원|달러|USD|KRW)(?![가-힣])/);
    expect(card.body.split('\n').at(-1)).toStartWith('결정과 반증: ');
  }
});

test('each local part keeps its own form and points to a card of the same vendor', () => {
  const reasons = ['person', 'size', 'always-open', 'credential+requirement'];
  for (const block of blocks) {
    expect(Object.keys(block.local).sort()).toEqual(['container', 'joined', 'native']);
    expect(block.propose_when.length).toBeGreaterThan(0);
    expect(block.propose_when.filter((reason: string) => !reasons.includes(reason))).toEqual([]);
    expect(block.clouds.gcp).toBeDefined();
    for (const [vendor, cloud] of Object.entries<{ service: string; card: string }>(block.clouds)) {
      expect(vendors).toContain(vendor);
      expect(cards.find(card => `cloud-expansion/${card.id}` === cloud.card)?.vendor).toBe(vendor);
    }
  }
});

test('the access table opens a vendor only when its cards exist', () => {
  expect(row('gcp')).toMatchObject({ tier: 'everyone', state: 'open' });
  for (const vendor of ['aws', 'azure', 'federation', 'certified', 'oracle', 'alibaba', 'naver']) {
    expect(row(vendor)?.tier).toBe('paid');
    if (!vendors.includes(vendor)) expect(row(vendor)?.state).toBe('hidden');
  }
  for (const card of cards) expect(vendors).toContain(card.vendor);
});
