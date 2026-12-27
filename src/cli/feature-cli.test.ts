import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { featureTable } from '../members/feature-access.js';
import { registerFeatureCli } from './feature-cli.js';

test('company all includes hidden rows but keeps HQ-only commands out of customer lists', async () => {
  const row = featureTable.find(item => item.id === 'chat')!;
  const original = row.state;
  const log = console.log;
  const output: string[] = [];
  console.log = (...values) => { output.push(values.join(' ')); };
  try {
    row.state = 'hidden';
    const customer = new Command();
    registerFeatureCli(customer, { viewer: async () => ({ member: true, company: false }) });
    await customer.parseAsync(['feature', 'list', '--json'], { from: 'user' });
    const visible = JSON.parse(output.pop()!) as Array<{ id: string; audience?: string }>;
    expect(visible.some(item => item.id === 'chat')).toBe(false);
    expect(visible.some(item => item.audience === 'hq')).toBe(false);
    // Neither can be started by a customer yet (CHAT-REACHES-THE-TWO-WEB-WEAVES).
    expect(visible.filter(item => ['web-build-template', 'app-publish-preview'].includes(item.id))).toEqual([]);
    const company = new Command();
    registerFeatureCli(company, { viewer: async () => ({ member: true, company: true }) });
    await company.parseAsync(['feature', 'list', '--all', '--json'], { from: 'user' });
    const all = JSON.parse(output.pop()!) as Array<{ id: string; tier: string; state: string }>;
    expect(all.length).toBe(featureTable.filter(item => item.audience !== 'hq').length);
    expect(all.some(item => featureTable.find(row => row.id === item.id)?.audience === 'hq')).toBe(false);
    expect(all.find(item => item.id === 'chat')).toMatchObject({ tier: 'everyone', state: 'hidden' });
  } finally { row.state = original; console.log = log; }
});
