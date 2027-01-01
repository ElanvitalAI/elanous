import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cloudStageCards } from '../../../app-rules/cloud-cards.js';
import { featureTable } from '../../../members/feature-access-rules.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLOUD-VENDOR-SEEN-BY-ACCESS-TABLE', title: 'The design sees only vendors open to this person',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'cloud-pack');
    mkdirSync(join(root, 'references'), { recursive: true });
    mkdirSync(join(root, 'content'), { recursive: true });
    const table = JSON.parse(readFileSync('packs/cloud-expansion/references/building-blocks.json', 'utf8'));
    table.vendors.push('future', 'unlisted');
    table.blocks.find((block: { id: string }) => block.id === 'files').clouds.future = { card: 'cloud-expansion/future' };
    table.blocks.find((block: { id: string }) => block.id === 'files').clouds.unlisted = { card: 'cloud-expansion/unlisted' };
    writeFileSync(join(root, 'references/building-blocks.json'), JSON.stringify(table));
    for (const name of ['when-cloud', 'files']) writeFileSync(join(root, 'content', `${name}.json`), readFileSync(`packs/cloud-expansion/content/${name}.json`));
    const hidden = { id: 'cloud-expansion-future', name: { ko: '미래', en: 'Future' }, tier: 'paid', state: 'hidden', reason: 'Not offered' };
    const result = cloudStageCards(['files'], root, { member: true, paidOpen: true, table: [...featureTable, hidden] });
    ctx.recorder.event('synthetic-member-design', { ids: result.ids });
    if (result.ids.join(',') !== 'cloud-expansion/when-cloud,cloud-expansion/files' || result.block.includes('cloud-expansion/future') || result.block.includes('cloud-expansion/unlisted')) return simWorldFailure('Unexpected vendor reached the design');
    return { ok: true };
  },
}];
