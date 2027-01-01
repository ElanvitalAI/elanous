import { describe, expect, test } from 'bun:test';
import { diagnoseOfficeCim, cimDiagEventCap } from '../../../office/helpdesk-cim-diag.js';
import { simWorldScenarios } from './office-helpdesk-cim-diag.js';

const ctx = {
  world: 'desktop',
  scenarioId: 'OFFICE-HELPDESK-CIM-DIAG',
  seed: 1,
  engine: 'legacy' as const,
  universeRoot: '/tmp',
  random: () => 0,
  device: () => { throw new Error('no device'); },
  readProduct: () => { throw new Error('Unexpected product read'); },
  recorder: { event() {} },
};

describe('OFFICE-HELPDESK-CIM-DIAG', () => {
  test('ranked scene is green at the diagnose entry', async () => {
    const scene = simWorldScenarios.find((s) => s.id === 'OFFICE-HELPDESK-CIM-DIAG');
    expect(scene).toBeDefined();
    const out = await scene!.run({ ...ctx, scenarioId: scene!.id } as never);
    expect(out.ok).toBe(true);
  });

  test('mutation off makes the ranked scene red', async () => {
    const prev = process.env.OFFICE_HELPDESK_CIM_DIAG;
    process.env.OFFICE_HELPDESK_CIM_DIAG = 'off';
    try {
      const scene = simWorldScenarios.find((s) => s.id === 'OFFICE-HELPDESK-CIM-DIAG')!;
      const out = await scene.run({ ...ctx, scenarioId: scene.id } as never);
      expect(out.ok).toBe(false);
      if (!out.ok) expect(out.reason).toBe('cim-diag-unranked');
    } finally {
      if (prev === undefined) delete process.env.OFFICE_HELPDESK_CIM_DIAG;
      else process.env.OFFICE_HELPDESK_CIM_DIAG = prev;
    }
  });

  test('event log denied is a partial diagnosis', async () => {
    const scene = simWorldScenarios.find((s) => s.id === 'OFFICE-HELPDESK-CIM-DIAG-EVENT-DENIED')!;
    const out = await scene.run({ ...ctx, scenarioId: scene.id } as never);
    expect(out.ok).toBe(true);
  });

  test('huge event log stays inside the cap', async () => {
    const scene = simWorldScenarios.find((s) => s.id === 'OFFICE-HELPDESK-CIM-DIAG-EVENT-CAP')!;
    const out = await scene.run({ ...ctx, scenarioId: scene.id } as never);
    expect(out.ok).toBe(true);
    const diag = diagnoseOfficeCim({
      printers: [],
      services: [],
      adapters: [],
      events: Array.from({ length: cimDiagEventCap() + 10 }, (_, i) => ({
        logName: 'System' as const,
        eventId: i,
        level: 4,
        provider: 'OfficeDiag',
        message: 'row',
        evidenceId: `ev-${i}`,
      })),
    });
    expect(diag.eventWindow).toBe(cimDiagEventCap());
  });
});
