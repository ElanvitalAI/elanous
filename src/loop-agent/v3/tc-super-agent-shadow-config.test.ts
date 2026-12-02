import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { lintAgentDir } from './agent-yaml.js';
import { kpiReadings } from './listed.js';

describe('TC-SUPER-AGENT shadow agreement config', () => {
  const compiled = lintAgentDir(join(process.cwd(), 'graphs/loop-agents/tc-super-agent'), {
    triggersDir: join(process.cwd(), 'graphs/triggers'),
  }).compiled;
  test('declares the generic shadow observer on entry and all three canonical decision sources', () => {
    expect(compiled).toBeDefined();
    expect(compiled?.body.nodes.find(n => n.node_id === compiled.body.entry)?.kind).toBe('shadow-agreement.observe');
    expect(compiled?.shadowAgreement).toMatchObject({ targetSeat: 'TC', inScopeCategories: ['tech', 'landing', 'repair'] });
    expect(compiled?.shadowAgreement?.sources.map(s => s.kind)).toEqual(['seat-mail', 'land-ledger', 'repair-lane']);
    expect(compiled?.shadowAgreement?.outOfScopeOwners).toEqual({ assign: 'DSP' });
  });
  test('projects agreement and sample count from the agent-home KPI file', () => {
    expect(compiled).toBeDefined();
    const agreementPercent = compiled!.shadowAgreement!.agreementMinPct;
    const sampleCount = compiled!.shadowAgreement!.minSamples;
    const readings = kpiReadings(compiled!, name => name === 'shadow-agreement.json'
      ? { report: { agreementPct: agreementPercent, inScopeTotal: sampleCount } }
      : null);
    expect(readings.filter(k => k.name.startsWith('shadow_agreement')).map(k => [k.name, k.value, k.ok])).toEqual([
      ['shadow_agreement_pct', agreementPercent, true], ['shadow_agreement_samples', sampleCount, true],
    ]);
  });
});
