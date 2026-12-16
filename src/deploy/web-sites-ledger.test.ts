// WEB-DEPLOY-ONE-PLACE (0.4.18):
// Verifies the single public web deployment ledger (`graphs/policies/web-sites.yaml`),
// `docs.elanous.ai` alignment with Vercel homepage structure (`website/vercel.json`),
// retirement of legacy paths, and fail-closed validation against scattered/duplicate entries.

import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  checkRetiredWebTarget,
  loadWebSitesLedger,
  resolveSiteDeployPlan,
  validateWebSitesLedger,
} from './web-sites-ledger.js';

const REPO_ROOT = join(import.meta.dir, '..', '..');

describe('WEB-DEPLOY-ONE-PLACE (0.4.18): canonical web-sites ledger & Vercel docs unification', () => {
  test('loads canonical graphs/policies/web-sites.yaml with homepage and docs unified on Vercel', () => {
    const ledger = loadWebSitesLedger(REPO_ROOT);
    const homepage = resolveSiteDeployPlan(ledger, 'homepage');
    const docs = resolveSiteDeployPlan(ledger, 'docs');

    expect(homepage.hosting).toBe('vercel');
    expect(homepage.domain).toBe('elanous.ai');
    expect(docs.hosting).toBe('vercel');
    expect(docs.domain).toBe('docs.elanous.ai');
    expect(docs.sourceDir).toBe('website');
    expect(docs.vercelConfig).toBe('website/vercel.json');

    // Verify website/vercel.json exists and builds Docusaurus into build/
    const vercelPath = join(REPO_ROOT, docs.vercelConfig!);
    expect(existsSync(vercelPath)).toBe(true);
    const vercelCfg = JSON.parse(readFileSync(vercelPath, 'utf8')) as {
      outputDirectory?: string;
      buildCommand?: string;
    };
    expect(vercelCfg.outputDirectory).toBe('build');
    expect(vercelCfg.buildCommand).toBe('bun run build');
  });

  test('detects retired legacy docs paths and redirects callers to docs.elanous.ai', () => {
    const ledger = loadWebSitesLedger(REPO_ROOT);

    const legacyDist = checkRetiredWebTarget(ledger, 'docs/site/dist');
    expect(legacyDist.retired).toBe(true);
    if (legacyDist.retired) {
      expect(legacyDist.entry.replacedBySite).toBe('docs');
      expect(legacyDist.entry.redirectUrl).toBe('https://docs.elanous.ai');
    }

    const legacyVercel = checkRetiredWebTarget(ledger, 'https://elanous-docs-three.vercel.app/');
    expect(legacyVercel.retired).toBe(true);

    const legacyGhPages = checkRetiredWebTarget(ledger, 'https://elanvitalai.github.io/elanous/getting-started');
    expect(legacyGhPages.retired).toBe(true);

    const canonical = checkRetiredWebTarget(ledger, 'https://docs.elanous.ai');
    expect(canonical.retired).toBe(false);
  });

  test('rejects duplicate domains or active sites still pointing to retired targets fail-closed', () => {
    expect(() =>
      validateWebSitesLedger({
        version: 1,
        sites: [
          {
            id: 'site-a',
            sourceDir: 'website',
            hosting: 'vercel',
            domain: 'docs.elanous.ai',
            deployCommand: 'vercel deploy --prod',
            owner: 'OP',
            status: 'active',
          },
          {
            id: 'site-b',
            sourceDir: 'other',
            hosting: 'vercel',
            domain: 'docs.elanous.ai',
            deployCommand: 'vercel deploy --prod',
            owner: 'MK',
            status: 'active',
          },
        ],
        retiredPaths: [],
      }),
    ).toThrow('duplicate active domain');

    expect(() =>
      validateWebSitesLedger({
        version: 1,
        sites: [
          {
            id: 'docs',
            sourceDir: 'docs/site/dist',
            hosting: 'vercel',
            domain: 'docs.elanous.ai',
            deployCommand: 'vercel deploy --prod',
            owner: 'OP',
            status: 'active',
          },
        ],
        retiredPaths: [
          {
            target: 'docs/site/dist',
            replacedBySite: 'docs',
            redirectUrl: 'https://docs.elanous.ai',
            reason: 'retired',
          },
        ],
      }),
    ).toThrow('still references a retired legacy target');
  });
});

describe('public deployment inventory lint', () => {
  test('warns about discovered deployments not in the ledger', async () => {
    const { lintPublicDeployments } = await import('./web-sites-ledger.js');
    expect(lintPublicDeployments(REPO_ROOT, ['docs.elanous.ai', 'unregistered.example.org', 'pub.elanous.ai']))
      .toEqual(['unregistered public deployment: unregistered.example.org', 'unregistered public deployment: pub.elanous.ai']);
  });

  test('fails on unreadable and empty ledger rather than silently passing', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { lintPublicDeployments } = await import('./web-sites-ledger.js');
    const root = mkdtempSync(join(tmpdir(), 'web-sites-'));
    try {
      expect(() => lintPublicDeployments(root, [])).toThrow();
      mkdirSync(join(root, 'graphs', 'policies'), { recursive: true });
      writeFileSync(join(root, 'graphs', 'policies', 'web-sites.yaml'), 'version: 1\nsites: []\n');
      expect(() => lintPublicDeployments(root, [])).toThrow('at least one site');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
