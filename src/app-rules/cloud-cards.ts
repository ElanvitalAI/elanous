import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudCardReadOn } from '../knowledge/cloud-card-age.js';
import { visibleCloudVendors } from './cloud-vendor-access.js';
import type { FeatureViewer } from '../members/feature-access-rules.js';

const root = fileURLToPath(new URL('../../packs/cloud-expansion/', import.meta.url));
type Block = { id: string; clouds: Record<string, { card: string }> };

/** Select only cards belonging to the listed parts, preserving part order. */
export function selectCloudCardIds(parts: readonly string[], blocks: readonly Block[]): string[] {
  const selected = ['cloud-expansion/when-cloud'];
  for (const part of parts) {
    const block = blocks.find(item => item.id === part);
    for (const cloud of Object.values(block?.clouds ?? {})) {
      if (!selected.includes(cloud.card)) selected.push(cloud.card);
      if (selected.length === 5) return selected;
    }
  }
  return selected;
}

export function cloudStageCards(parts: readonly string[], packRoot = root, viewer: FeatureViewer = {}) {
  const raw = JSON.parse(readFileSync(join(packRoot, 'references/building-blocks.json'), 'utf8')) as { vendors: string[]; blocks: Block[] };
  const table = visibleCloudVendors(raw, viewer);
  if (!Array.isArray(table.blocks) || parts.some(part => !table.blocks.some(block => block.id === part))) throw new Error('Unknown cloud part');
  const ids = selectCloudCardIds(parts, table.blocks);
  const cards = ids.map(id => {
    if (!/^cloud-expansion\/[a-z0-9-]+$/.test(id)) throw new Error('Invalid cloud card id');
    const doc = JSON.parse(readFileSync(join(packRoot, 'content', `${id.slice('cloud-expansion/'.length)}.json`), 'utf8')) as { body?: unknown; source?: unknown; sources?: unknown };
    if (typeof doc.body !== 'string' || !doc.body.trim() || typeof doc.source !== 'string' || !/^https:\/\//.test(doc.source)) throw new Error(`Invalid cloud card: ${id}`);
    return { id, body: doc.body, source: doc.source, readOn: cloudCardReadOn(doc) };
  });
  return { ids, cards, block: ['Cloud expansion reference cards:', ...cards.map(card => `[${card.id}] ${card.body}\nSource: ${card.source}\nread on ${card.readOn}`)].join('\n') };
}
