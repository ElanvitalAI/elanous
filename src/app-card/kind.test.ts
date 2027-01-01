import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadNexusAppHost } from '../nexus/apps/app-host.js';
import { parseAppManifest } from '../nexus/apps/app-contract.js';
import { listAppCards, type AppCardSources } from './list.js';

const yaml = (slug: string, kind: string) => `apiVersion: elanous.app/v0\nslug: ${slug}\ntitle: ${slug}\nkind: ${kind}\nfrontend: { kind: static-export, out: out }\n`;

test('four declared kinds load and appear on their cards with kind-specific actions', () => {
  const root = mkdtempSync(join(tmpdir(), 'app-kinds-'));
  const kinds = ['page', 'service', 'worker', 'job'] as const;
  try {
    for (const kind of kinds) {
      const app = join(root, kind);
      mkdirSync(join(app, 'out'), { recursive: true });
      writeFileSync(join(app, 'app.yaml'), yaml(kind, kind));
      writeFileSync(join(app, 'out', 'index.html'), '<html>app</html>');
      const parsed = parseAppManifest(yaml(kind, kind));
      expect(parsed.ok).toBe(true);
      if (parsed.ok) expect(parsed.warnings).toEqual([]);
    }
    const invalid = join(root, 'unknown');
    mkdirSync(join(invalid, 'out'), { recursive: true });
    writeFileSync(join(invalid, 'app.yaml'), yaml('unknown', 'bogus'));
    writeFileSync(join(invalid, 'out', 'index.html'), '<html>app</html>');
    const { appHost, issues } = loadNexusAppHost(root);
    try {
      expect(appHost.slugs.slice().sort()).toEqual([...kinds].sort());
      expect(issues).toHaveLength(1);
      expect(issues[0]?.reason).toContain('/kind');
      expect(issues[0]?.reason).toContain('page, service, worker, job');
      const source = { root, host: appHost, lifecycles: () => [], versions: () => ({ list: () => [], close: () => {} }) } as unknown as AppCardSources;
      const cards = listAppCards(source, 'http://localhost');
      expect(cards).toHaveLength(4);
      for (const kind of kinds) {
        const card = cards.find(item => item.id === `hosted:${kind}`)!;
        expect(card.kind).toBe(kind);
        expect(card.availableActions.includes('run-now')).toBe(kind === 'job');
        expect(card.availableActions.includes('start')).toBe(kind === 'service' || kind === 'worker');
      }
    } finally { appHost.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('kind is optional for legacy manifests, but invalid values are rejected', () => {
  const legacy = parseAppManifest(yaml('legacy', 'page').replace('kind: page\n', ''));
  expect(legacy.ok).toBe(true);
  for (const value of ['null', '42', 'site', '[]']) {
    const result = parseAppManifest(yaml('legacy', value));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.find(issue => issue.path === '/kind')?.reason).toContain('page, service, worker, job');
  }
});
