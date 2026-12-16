import { test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';

test('LAND-GRAPH tsc incident has bounded recovery guidance', () => {
  const policy = Bun.YAML.parse(readFileSync('graphs/policies/coordinator-organs.yaml', 'utf8')) as any;
  const rules = policy.mail_route.goal_guidance as { sender: string; body_pattern: string; text: string }[];
  const body = '[사건 pr-45056-tsc · P1 · 상향 1/2 coordinator] #45056@2bda56f3f17a tsc — TS5097';
  const matched = rules.find(r => r.sender === 'LAND-GRAPH' && new RegExp(r.body_pattern).test(body));
  expect(matched).toBeDefined();
  for (const term of ['TS5097', 'origin/main', 'pregate', 'resolve', '미결']) expect(matched!.text).toContain(term);
  expect(new RegExp(matched!.body_pattern).test(body.replace('#45056@2bda56f3f17a', '#45056@deadbeef'))).toBe(false);
});
