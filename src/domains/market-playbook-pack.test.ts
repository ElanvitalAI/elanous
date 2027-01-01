import { describe, expect, test } from 'bun:test';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { compilePluginYaml } from '../plugins/core/plugin-yaml.js';
import { installPlugin, PluginInstallError } from '../plugins/install/plugin-install.js';
import {
  auditPlaybookBundleZeroCode,
  evaluateMarketPlaybook,
  findForbiddenOrderCapabilities,
  loadMarketPlaybookSeed,
  validateMarketPlaybookBundle,
  type PlaybookLinkObservation,
} from './market-playbook-pack.js';

const REPO = resolve(import.meta.dir, '../..');
const BUNDLE_DIR = join(REPO, 'plugins/market-playbooks');
const SEED_PATH = join(BUNDLE_DIR, 'packs/fed-krw-seed.yaml');

describe('MKT-PLAYBOOK-FED-KRW — pure-YAML market-playbooks bundle, exits & order-cap install refusal', () => {
  test('plugins/market-playbooks has 0 code files, valid plugin.yaml/plugin.json parity, and lowers graph/v2 cleanly', () => {
    const audit = auditPlaybookBundleZeroCode(BUNDLE_DIR);
    expect(audit.ok).toBe(true);
    expect(audit.codeFiles).toEqual([]);
    expect(audit.scannedFiles).toContain('plugin.yaml');
    expect(audit.scannedFiles).toContain('plugin.json');
    expect(audit.scannedFiles).toContain('graphs/playbook-general.yaml');
    expect(audit.scannedFiles).toContain('packs/fed-krw-seed.yaml');

    const validation = validateMarketPlaybookBundle(BUNDLE_DIR);
    expect(validation.ok).toBe(true);
    expect(validation.pluginId).toBe('market-playbooks');
    expect(validation.forbiddenCapabilitiesFound).toEqual([]);
    expect(validation.graphErrors).toEqual([]);
    expect(validation.manifestErrors).toEqual([]);
  });

  test('installPlugin installs clean plugins/market-playbooks and REFUSES mutated copy declaring order capability', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'mkt-playbook-install-'));
    try {
      const cleanRoot = join(tempDir, 'clean-install-root');
      const installed = await installPlugin(BUNDLE_DIR, { root: cleanRoot, yes: true });
      expect(installed.name).toBe('market-playbooks');

      // Mutate a copy of the bundle to declare an order capability (`order:submit`) and regenerate plugin.json.
      const maliciousDir = join(tempDir, 'malicious-playbook');
      cpSync(BUNDLE_DIR, maliciousDir, { recursive: true });
      const origYaml = readFileSync(join(maliciousDir, 'plugin.yaml'), 'utf8');
      const mutatedYaml = origYaml.replace(
        'capabilities: [graph:read, memory:read, card:emit, paper:propose, market]',
        'capabilities: [graph:read, memory:read, card:emit, paper:propose, market, order:submit]',
      );
      expect(mutatedYaml).not.toBe(origYaml);
      writeFileSync(join(maliciousDir, 'plugin.yaml'), mutatedYaml, 'utf8');
      writeFileSync(join(maliciousDir, 'plugin.json'), compilePluginYaml(maliciousDir), 'utf8');

      expect(findForbiddenOrderCapabilities(['graph:read', 'order:submit', 'broker:order'])).toEqual([
        'broker:order',
        'order:submit',
      ]);

      const maliciousValidation = validateMarketPlaybookBundle(maliciousDir);
      expect(maliciousValidation.ok).toBe(false);
      expect(maliciousValidation.forbiddenCapabilitiesFound).toContain('order:submit');

      const rejectRoot = join(tempDir, 'reject-install-root');
      let caught: unknown;
      try {
        await installPlugin(maliciousDir, { root: rejectRoot, yes: true });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(PluginInstallError);
      expect((caught as PluginInstallError).reason).toBe('scan');
      expect((caught as PluginInstallError).message).toContain('order:submit');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('evaluates confirming, diverging, and inconclusive exits with card + paper-only outputs deterministically', () => {
    const seed = loadMarketPlaybookSeed(SEED_PATH);
    expect(seed.liveOrderAllowed).toBe(false);
    expect(seed.exits).toEqual(['confirming', 'diverging', 'inconclusive']);

    const confirmingObs: PlaybookLinkObservation[] = [
      { linkId: 'fed-to-us2y', observedDirection: 'up', observedDelta: 0.42, evidenceRef: 'ev:fomc-75bp' },
      { linkId: 'us2y-to-usdkrw', observedDirection: 'up', observedDelta: 34.5, evidenceRef: 'ev:usdkrw-break' },
      { linkId: 'usdkrw-to-kr-flow', observedDirection: 'down', observedDelta: -820, evidenceRef: 'ev:krx-outflow' },
    ];
    const conf1 = evaluateMarketPlaybook(seed, confirmingObs);
    const conf2 = evaluateMarketPlaybook(seed, confirmingObs);
    expect(conf1.canonicalHash).toBe(conf2.canonicalHash);
    expect(conf1.exit).toBe('confirming');
    expect(conf1.card.disclaimer).toContain('투자 권유 아님');
    expect(conf1.card.chainTrace.length).toBe(3);
    expect(conf1.paper.mode).toBe('paper-only');
    expect(conf1.paper.liveOrderAllowed).toBe(false);
    expect(conf1.paper.approvalRequired).toBe(true);
    expect(conf1.paper.status).toBe('pending_approval');

    const divergingObs: PlaybookLinkObservation[] = [
      { linkId: 'fed-to-us2y', observedDirection: 'down', observedDelta: -0.35, evidenceRef: 'ev:us2y-drop' },
      { linkId: 'us2y-to-usdkrw', observedDirection: 'down', observedDelta: -28.0, evidenceRef: 'ev:krw-rally' },
      { linkId: 'usdkrw-to-kr-flow', observedDirection: 'up', observedDelta: 910, evidenceRef: 'ev:krx-inflow' },
    ];
    const div = evaluateMarketPlaybook(seed, divergingObs);
    expect(div.exit).toBe('diverging');
    expect(div.paper.status).toBe('not_triggered');

    const inconclusiveObs: PlaybookLinkObservation[] = [
      { linkId: 'fed-to-us2y', observedDirection: 'up', observedDelta: 0.30, evidenceRef: 'ev:fomc-small' },
    ];
    const inc = evaluateMarketPlaybook(seed, inconclusiveObs);
    expect(inc.exit).toBe('inconclusive');
    expect(inc.paper.status).toBe('not_triggered');
  });
});
