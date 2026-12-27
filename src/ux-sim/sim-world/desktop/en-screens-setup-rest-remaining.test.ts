import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { simWorldScenarios } from './en-screens-setup-rest-remaining.js';
import { simWorldScenarios as connectTokenScenarios } from '../../../../apps/pwa/src/test-devices/en-screens-setup-rest-remaining';
import type { SimWorldScenarioContext } from '../types.js';

const scenarioFile = new URL('./en-screens-setup-rest-remaining.ts', import.meta.url);
const expectationFile = new URL('../../worlds/expect/desktop/en-screens-setup-rest-remaining.json', import.meta.url);
const conflictMarkerLine = /^(?:<<<<<<<|=======|>>>>>>>)/m;

test('EN screens remaining scene imports and its expectation is valid JSON', async () => {
  const scenarioSource = readFileSync(scenarioFile, 'utf8');
  const expectationSource = readFileSync(expectationFile, 'utf8');
  expect(scenarioSource).not.toMatch(conflictMarkerLine);
  expect(expectationSource).not.toMatch(conflictMarkerLine);

  const expectation = JSON.parse(expectationSource) as {
    schema: number;
    entries: Record<string, { expect: string }>;
  };
  expect(expectation.schema).toBe(1);
  expect(expectation.entries['desktop/EN-SCREENS-SETUP-REST-REMAINING']?.expect).toBe('green');

  expect(simWorldScenarios).toHaveLength(1);
  expect(simWorldScenarios[0]?.id).toBe('EN-SCREENS-SETUP-REST-REMAINING');
});

test('EN screens remaining preserves a failed connect token scenario', async () => {
  const delegate = connectTokenScenarios[0]!;
  const original = delegate.run;
  const failure = { ok: false as const, reason: 'delegate failed', diff: 'missing connect token evidence' };
  const events: string[] = [];
  delegate.run = async () => failure;
  try {
    const ctx = { recorder: { event: (name: string) => events.push(name) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual(failure);
    expect(events).toEqual([]);
  } finally {
    delegate.run = original;
  }
});

test('EN screens remaining runs the real entry-point checks and records the preserved setup row', async () => {
  const events: Array<{ name: string; payload: unknown }> = [];
  const ctx = { recorder: { event: (name: string, payload: unknown) => events.push({ name, payload }) } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toEqual([
    { name: 'connect-token.english', payload: { result: 'rendered and error checked' } },
    { name: 'done-when.check', payload: { id: 'E1', result: 'previous setup behavior preserved' } },
    { name: 'signup-english', payload: { checked: true } },
  ]);
});
