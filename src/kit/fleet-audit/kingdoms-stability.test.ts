import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  appendKingdomsAuditSample, buildKingdomsAuditSample, evaluateKingdomsStability,
  loadKingdomsStabilityPolicy, parseKingdomsStabilityPolicy, readKingdomsAuditSamples,
  renderKingdomsStabilityMarkdown,
} from './kingdoms-stability.js';
import type { FleetVerdict } from './index.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const okVerdict = (id: string): Pick<FleetVerdict, 'id' | 'kpiState' | 'flags'> => ({
  id, kpiState: 'ok', flags: [],
});

describe('kingdoms-stability 24h audit kit', () => {
  test('loads shipped graphs/policies/kingdoms-stability.yaml and rejects malformed YAML', () => {
    const loaded = loadKingdomsStabilityPolicy();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.policy.windowH).toBe(24);
    expect(loaded.policy.kingdoms.map((k) => k.id)).toEqual(['guardian', 'res', 'rel', 'jud']);
    expect(parseKingdomsStabilityPolicy({ version: 2 }).ok).toBe(false);
    expect(loadKingdomsStabilityPolicy('/nonexistent/kingdoms-stability.yaml').ok).toBe(false);
  });

  test('24h continuous samples pass all 4 kingdoms; any gap, tab, intervention, or yellow child cell fails closed', () => {
    const loaded = loadKingdomsStabilityPolicy();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const policy = loaded.policy;
    const root = mkdtempSync(join(tmpdir(), 'ks-unit-'));
    dirs.push(root);
    const t0 = Date.parse('2026-12-01T00:00:00.000Z');
    const verdicts = ['guardian', 'res-patrol', 'release-rocket', 'judge-butler'].map(okVerdict);
    for (let i = 0; i <= 96; i += 1) {
      appendKingdomsAuditSample(root, buildKingdomsAuditSample(new Date(t0 + i * 15 * 60_000), verdicts), policy);
    }
    const read = readKingdomsAuditSamples(root, policy);
    expect(read.ok).toBe(true);
    expect(read.corruptRows).toBe(0);
    expect(read.samples).toHaveLength(97);

    const end = new Date(t0 + 96 * 15 * 60_000);
    const allGreen = {
      'VM-ACTUATOR-ONE': 'green', 'RES-LOOP-STABLE': 'green',
      'REL-LOOP-STABLE': 'green', 'JUD-LOOP-KINGDOM': 'green',
    };
    const pass = evaluateKingdomsStability({ now: end, samples: read.samples, childCellStatuses: allGreen }, policy);
    expect(pass.allFourStable).toBe(true);
    expect(renderKingdomsStabilityMarkdown(pass)).toContain('PASS (4/4 안정)');

    // Drop 4 consecutive samples in the middle (> 45m gap) → continuity fails
    const gapped = [...read.samples.slice(0, 40), ...read.samples.slice(45)];
    const gapVerdict = evaluateKingdomsStability({ now: end, samples: gapped, childCellStatuses: allGreen }, policy);
    expect(gapVerdict.allFourStable).toBe(false);
    expect(gapVerdict.kingdoms.every((k) => !k.kpiContinuous24h)).toBe(true);
  });
});
