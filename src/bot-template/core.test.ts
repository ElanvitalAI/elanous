import { describe, expect, test } from 'bun:test';
import { buildTemplate } from './core.js';
const safe = { name: 'Helper', audience: 'Everyone', bot: { persona: 'Be helpful', questions: ['How can I help?'], connections: [{ name: 'calendar', value: 'do not export' }], automations: ['Daily reminder'], notes: 'do not export', conversations: ['do not export'] }, knowledge: ['Public material'], example: 'An invented scenario' };
describe('bot template allowlist and scan', () => {
  test('exports only allowed fields', () => {
    const p = buildTemplate(safe);
    expect(p.ok).toBe(true);
    if (p.ok) { expect(p.bytes).not.toContain('do not export'); expect(p.bytes).toContain('calendar'); }
  });
  for (const line of ['password = hunter22', 'http://192.168.1.42/private', '+1 (202) 555-0102', 'Contact Dr. Smith', '/home/example/project', 'docs/marketing/private']) {
    test(`blocks ${line}`, () => {
      const result = buildTemplate({ ...safe, knowledge: [`safe\n${line}`] });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.hits.some(hit => hit.file === 'knowledge/1' && hit.line === 2 && hit.text === line)).toBe(true);
    });
  }
});
