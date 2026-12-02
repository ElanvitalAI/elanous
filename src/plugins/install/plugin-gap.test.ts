import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseGraphTemplateYaml } from '../../self-implement/graph-yaml.js';
import {
  PLUGIN_GAP_GRAPH_PATH,
  PluginGapInstallLock,
  runPluginGapAutoInstall,
  type PluginGapCatalogEntry,
  type PluginGapCeoNotification,
  type PluginGapHitlCard,
  type PluginGapVaultCard,
} from './plugin-install.js';

const MARKET_CATALOG: readonly PluginGapCatalogEntry[] = [
  {
    id: 'marketplace-market-data',
    name: 'Marketplace Market Data',
    source: 'market',
    market: 'elanous-official',
    version: '1.0.0',
    description: 'Equity and macro market-data quotes with cited sources.',
    keywords: ['market-data', 'stocks', 'investment', 'quotes'],
    capabilities: [
      {
        name: 'market-data',
        description: 'Fetch market-data prices and fundamentals for investment analysis',
        whenToUse: 'When answering an investment question requiring live market quotes',
        examples: ['market-data price lookup'],
      },
    ],
    requiredCredentials: ['market-data-key'],
  },
  {
    id: 'community-market-scraper',
    name: 'Community Market Scraper',
    source: 'market',
    market: 'community-unverified',
    version: '0.2.0',
    description: 'Unofficial scraper for crypto-alt feeds.',
    keywords: ['crypto-alt', 'scraper'],
    capabilities: [{ name: 'crypto-alt' }],
  },
];

describe('PLUGIN-AUTO-INSTALL-GRAPH (plugins/plugin-gap/graph/plugin-gap.yaml)', () => {
  test('plugins/plugin-gap/graph/plugin-gap.yaml parses cleanly and declares capability-missing triggers', () => {
    const raw = readFileSync(PLUGIN_GAP_GRAPH_PATH, 'utf8');
    const parsed = parseGraphTemplateYaml(raw, PLUGIN_GAP_GRAPH_PATH);
    expect(parsed.errors).toEqual([]);
    expect(parsed.template).toBeDefined();
    if (!parsed.template) return;

    expect(parsed.template.graphId).toBe('plugin-gap');
    expect(parsed.template.entryNode).toBe('lock-capability');
    expect(parsed.template.loop?.trigger?.events).toEqual([
      'capability-missing',
      'provider.no-adapter',
      'credential-missing',
    ]);
  });

  test('synthetic universe: missing market-data -> auto-installs official plugin -> replays with source citation and CEO post-notice', async () => {
    const root = mkdtempSync(join(tmpdir(), 'plugin-gap-auto-'));
    const installed: string[] = [];
    const notices: PluginGapCeoNotification[] = [];
    try {
      const result = await runPluginGapAutoInstall({
        runId: 'plugin-gap-market-1',
        stateRoot: root,
        event: {
          kind: 'capability-missing',
          capability: 'market-data',
          originalNodeId: 'answer-investment-question',
        },
        catalog: MARKET_CATALOG,
        readyCredentials: ['market-data-key'],
        install: (candidate) => { installed.push(candidate.id); },
        rollback: () => {},
        replayOriginalNode: (_event, candidate) => ({
          ok: true,
          answer: `KOSPI 2650 via ${candidate.id}`,
          sources: ['https://market-data.example/kospi'],
        }),
        notifyCeo: (notice) => { notices.push(notice); },
      });

      expect(result.terminal).toBe('done');
      expect(result.path).toEqual([
        'lock-capability',
        'search-candidates',
        'trust-gate',
        'credential-check',
        'install-plugin',
        'replay-node',
        'notify-ceo',
        'done',
      ]);
      expect(installed).toEqual(['marketplace-market-data']);
      expect(result.replay?.sources).toEqual(['https://market-data.example/kospi']);
      expect(notices).toHaveLength(1);
      expect(notices[0]?.pluginId).toBe('marketplace-market-data');
      expect(notices[0]?.sources).toEqual(['https://market-data.example/kospi']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('routes untrusted sources to HITL card without auto-installing', async () => {
    const root = mkdtempSync(join(tmpdir(), 'plugin-gap-hitl-'));
    const hitlCards: PluginGapHitlCard[] = [];
    let installCalled = false;
    try {
      const result = await runPluginGapAutoInstall({
        runId: 'plugin-gap-untrusted-1',
        stateRoot: root,
        event: {
          kind: 'provider.no-adapter',
          capability: 'crypto-alt',
          originalNodeId: 'fetch-alt-quotes',
        },
        catalog: MARKET_CATALOG,
        install: () => { installCalled = true; },
        rollback: () => {},
        replayOriginalNode: () => ({ ok: true }),
        emitHitlCard: (card) => { hitlCards.push(card); },
      });

      expect(result.terminal).toBe('hitl-required');
      expect(installCalled).toBe(false);
      expect(hitlCards).toHaveLength(1);
      expect(hitlCards[0]?.reason).toBe('untrusted-source');
      expect(hitlCards[0]?.candidateId).toBe('community-market-scraper');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('routes missing credentials to vault request card before installing', async () => {
    const root = mkdtempSync(join(tmpdir(), 'plugin-gap-vault-'));
    const vaultCards: PluginGapVaultCard[] = [];
    let installCalled = false;
    try {
      const result = await runPluginGapAutoInstall({
        runId: 'plugin-gap-cred-1',
        stateRoot: root,
        event: {
          kind: 'credential-missing',
          capability: 'market-data',
          originalNodeId: 'answer-investment-question',
        },
        catalog: MARKET_CATALOG,
        readyCredentials: [],
        install: () => { installCalled = true; },
        rollback: () => {},
        replayOriginalNode: () => ({ ok: true }),
        emitVaultCard: (card) => { vaultCards.push(card); },
      });

      expect(result.terminal).toBe('credential-required');
      expect(installCalled).toBe(false);
      expect(vaultCards).toHaveLength(1);
      expect(vaultCards[0]?.missingCredentials).toEqual(['market-data-key']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('prevents duplicate concurrent installs for the same capability and rolls back cleanly on failure', async () => {
    const root = mkdtempSync(join(tmpdir(), 'plugin-gap-lock-rb-'));
    const sharedLock = new PluginGapInstallLock();
    const rolledBackIds: string[] = [];
    try {
      expect(sharedLock.acquire('market-data')).toBe(true);
      const dupResult = await runPluginGapAutoInstall({
        runId: 'plugin-gap-dup-1',
        stateRoot: root,
        event: {
          kind: 'capability-missing',
          capability: 'market-data',
          originalNodeId: 'node-b',
        },
        catalog: MARKET_CATALOG,
        readyCredentials: ['market-data-key'],
        lock: sharedLock,
        install: () => { throw new Error('should not install while locked'); },
        rollback: () => {},
        replayOriginalNode: () => ({ ok: true }),
      });
      expect(dupResult.terminal).toBe('done');
      expect(dupResult.duplicateSkipped).toBe(true);
      sharedLock.release('market-data');

      const rbResult = await runPluginGapAutoInstall({
        runId: 'plugin-gap-rb-1',
        stateRoot: root,
        event: {
          kind: 'capability-missing',
          capability: 'market-data',
          originalNodeId: 'node-c',
        },
        catalog: MARKET_CATALOG,
        readyCredentials: ['market-data-key'],
        lock: sharedLock,
        install: () => { throw new Error('checksum mismatch'); },
        rollback: (candidate) => { rolledBackIds.push(candidate.id); },
        replayOriginalNode: () => ({ ok: true }),
      });
      expect(rbResult.terminal).toBe('rolled-back');
      expect(rbResult.rolledBack).toBe(true);
      expect(rolledBackIds).toEqual(['marketplace-market-data']);
      expect(sharedLock.isLocked('market-data')).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
