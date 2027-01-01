import { expect, test } from 'bun:test';
import { featureTable } from '../members/feature-access-rules.js';
import { visibleCloudVendors } from './cloud-vendor-access.js';

const table = { vendors: ['gcp', 'aws', 'new-vendor', 'missing'], blocks: [{ id: 'files', local: 'local', clouds: { gcp: { card: 'gcp' }, aws: { card: 'aws' }, 'new-vendor': { card: 'new' }, missing: { card: 'missing' } } }] };
const hidden = { id: 'cloud-expansion-new-vendor', name: { ko: '새 공급자', en: 'New vendor' }, tier: 'paid', state: 'hidden', reason: 'Not offered' };

test('vendor columns follow their access rows, including missing and newly added rows', () => {
  const viewer = { member: true, paidOpen: true, table: [...featureTable, hidden] };
  const result = visibleCloudVendors(table, viewer);
  expect(result.vendors).toEqual(['gcp']);
  expect(Object.keys(result.blocks[0].clouds)).toEqual(['gcp']);
  expect(result.blocks[0].local).toBe('local');
  expect(table.vendors).toHaveLength(4);
  expect(Object.keys(table.blocks[0].clouds)).toHaveLength(4);
  const open = { ...hidden, state: 'open', tier: 'everyone' };
  expect(visibleCloudVendors(table, { table: [...featureTable, open] }).vendors).toContain('new-vendor');
});
