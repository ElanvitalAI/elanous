import { expect, test } from 'bun:test';
import type { PilotReceipt } from '../../../release/windows-pilot-contract.js';
import { evaluateWindowsPilot } from '../../../release/windows-pilot.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './windows-zero-onboard-pilot.js';

test('records the three Windows receipts, required faults, and the 15-minute fallback', async () => {
  const receipts = new Map<string, PilotReceipt>();
  const scenario = simWorldScenarios[0]!;
  const recorder = {
    event(name: string, data: { receipt: PilotReceipt }) { receipts.set(name, data.receipt); },
  } as SimWorldScenarioContext['recorder'];
  expect(await scenario.run({
    world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1,
    universeRoot: '', readProduct: () => { throw new Error('Unexpected product read'); }, random: () => 0, device: () => { throw new Error('Unexpected device access'); }, recorder,
  })).toEqual({ ok: true });

  const receipt = receipts.get('windows.pilot.synthetic.receipt')!;
  expect(receipt).toMatchObject({ verdict: 'PASS', proceedWith: 'Elanous', decisionDate: '2026-12-26' });
  expect(receipt.runs.slice(0, 3).map(({ pcId, complete, elapsedMs, events }) =>
    [pcId, complete, elapsedMs, events.length])).toEqual([
    ['pilot-1', true, 900_000, 8], ['pilot-2', true, 900_000, 8], ['pilot-3', true, 900_000, 8],
  ]);
  expect(receipt.runs[3]?.events.at(-1)).toMatchObject({ step: 'install', outcome: 'read-failed' });
  expect(receipt.runs[4]?.events.at(-1)).toMatchObject({ step: 'booth-image-edit', outcome: 'write-failed' });
  const restart = receipt.runs[5]!;
  expect(restart.events.slice(1, 3).map(({ step, outcome }) => [step, outcome])).toEqual([
    ['wsl-setup', 'interrupted'], ['wsl-setup', 'resumed'],
  ]);
  expect(restart.complete).toBe(true);
  expect(receipts.get('windows.pilot.synthetic.fallback')).toMatchObject({
    verdict: 'FAIL', proceedWith: 'Codex Desktop', issues: ['pilot-1/onboarding: Onboarding exceeded 15 minutes'],
  });

  const noResume = { ...restart, events: restart.events.filter(event => event.outcome !== 'resumed') };
  expect(evaluateWindowsPilot([...receipt.runs.slice(0, 5), noResume]).verdict).toBe('FAIL');
  expect(evaluateWindowsPilot([receipt.runs[1], ...receipt.runs.slice(1)]).verdict).toBe('FAIL');
  expect(evaluateWindowsPilot(receipt.runs.slice(0, 5)).verdict).toBe('FAIL');
});
