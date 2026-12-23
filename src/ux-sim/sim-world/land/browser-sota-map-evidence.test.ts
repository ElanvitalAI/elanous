import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const docs = resolve(import.meta.dir, '../../../../docs/conductor');
test('browser SOTA map has a documentary contract and live evidence links', () => {
  const map = readFileSync(resolve(docs, 'ELANOUS-BROWSER.md'), 'utf8');
  const evidence = readFileSync(resolve(docs, 'BROWSER-SOTA-UMBRELLA-0424-MAP-evidence.md'), 'utf8');
  const section = map.split('### 8.1 0.4.24 browser SOTA map (BROWSER-SOTA-UMBRELLA-0424-MAP)')[1]?.split('\n## 9.')[0];
  expect(section).toBeDefined();
  expect(section).toContain('**Documentary acceptance contract:**');
  expect(section).toContain('It does not require its own executable scene.');
  expect(section).toContain('a proof link alone is not a GREEN receipt');
  expect(evidence).toContain('d3da763093');
  expect(evidence).toContain('not a product-runtime behavior or a release-status receipt');
  for (const route of ['One browser runtime', 'Credential handles and 2FA', 'Default agent', 'Recipe co-evolution', 'Page trust and extensions'])
    expect(section).toContain(`| ${route}`);
  const links = [...section!.matchAll(/\]\(([^)]+)\)/gu)].map(match => match[1]!);
  expect(links).toHaveLength(13);
  expect(links).toContain('RFC-ELANOUS-BROWSER-SOTA.md');
  expect(links).toContain('BROWSER-SOTA-UMBRELLA-0424-MAP-evidence.md');
  for (const link of links) expect(existsSync(resolve(docs, link.split('#')[0]!))).toBe(true);
});
