import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { renderList, simWorldScenarios, withStandInGlobals } from './desktop-revoked-code-stale-green.js';

test('DESKTOP-REVOKED-CODE-STALE-GREEN: a withdrawn code is never green · offline = «could not check»', async () => {
  const root = mkdtempSync(join(tmpdir(), 'revoked-code-'));
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  // the real scene, run once: all four globals' descriptors (document · window · navigator · setInterval) are the same after it
  const before = descriptors();
  try {
    for (const scenario of simWorldScenarios) {
      const res = await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: root, random: () => 0,
        device: () => { throw new Error('no device'); }, recorder });
      expect(res).toEqual({ ok: true });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
  expect(events).toEqual(['codes.checked', 'codes.offline']);
  expect(descriptors()).toEqual(before);
  // a getter/value identical to the original (not just an equal-looking one)
  for (const k of KEYS) {
    const now = Object.getOwnPropertyDescriptor(globalThis, k);
    expect(now?.value).toBe(before[k]?.value);
    expect(now?.get).toBe(before[k]?.get);
  }
  expect(descriptors().setInterval!.value).toBe(before.setInterval!.value);
});

const KEYS = ['document', 'window', 'navigator', 'setInterval'] as const;
/** A renderer load that fails (as a missing or broken bundle would) — no module import in a test body (TEST-INTERFERENCE ratchet). */
const failingLoad = (): Promise<never> => Promise.reject(new Error('Cannot find module renderer.js (simulated load failure)'));
const descriptors = () => Object.fromEntries(KEYS.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));

test('the scene leaves no stand-in globals behind — every descriptor as it was (review #48002 r1 ③ · r1b)', async () => {
  // a fresh process: the same descriptors before and after a whole scene run
  expect((globalThis as Record<string, unknown>).document).toBeUndefined();
  expect((globalThis as Record<string, unknown>).window).toBeUndefined();
  const before = descriptors();
  await withStandInGlobals({ document: {}, window: {}, navigator: {}, setInterval: () => 0 }, async () => 'ok');
  expect(descriptors()).toEqual(before);
});

test('a failed load restores the original descriptors too (a missing key stays missing)', async () => {
  const before = descriptors();
  await expect(withStandInGlobals({ document: {}, window: {}, navigator: {}, setInterval: () => 0 },
    failingLoad)).rejects.toThrow();
  expect(descriptors()).toEqual(before);
  expect('document' in globalThis).toBe(false);
});

test('renderList: a renderer that fails to load rejects and leaves all four globals as they were (review #48002 r1d)', async () => {
  const before = descriptors();
  await expect(renderList(async () => [], failingLoad)).rejects.toThrow();
  expect(descriptors()).toEqual(before);
  for (const k of KEYS) {
    const now = Object.getOwnPropertyDescriptor(globalThis, k);
    expect(now?.value).toBe(before[k]?.value);
    expect(now?.get).toBe(before[k]?.get);
  }
  expect('document' in globalThis).toBe(false);
});
