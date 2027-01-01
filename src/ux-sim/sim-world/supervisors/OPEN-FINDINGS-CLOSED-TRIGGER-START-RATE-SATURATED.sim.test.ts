import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './OPEN-FINDINGS-CLOSED-TRIGGER-START-RATE-SATURATED.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const seed of [1, 2]) test(`canary current selection and delivery seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'canary-review-'));
  try {
    const ctx = { universeRoot, seed, recorder: { event() {}, step() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120000);

test('periodic trigger proof runs alongside the canary checks', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'trigger-canary-'));
  const events: string[] = [];
  try {
    const ctx = { universeRoot, seed: 1, recorder: { event(name: string) { events.push(name); }, step() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.filter(name => name === 'periodic.starts')).toHaveLength(2);
    expect(events).toContain('upgrade.moved');
    expect(events).toContain('upgrade.future');
    expect(events).toContain('failed-install-refused');
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120000);

test('periodic trigger evidence names both starts and their visible holders', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'trigger-evidence-'));
  const observations: Array<{ starts: string[]; top: string }> = [];
  try {
    const ctx = { universeRoot, seed: 1, recorder: { event(name: string, data: unknown) {
      if (name === 'periodic.starts') observations.push(data as { starts: string[]; top: string });
    }, step() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(observations).toHaveLength(2);
    for (const observation of observations) {
      expect(observation.starts).toContain('fed-observe');
      expect(observation.starts).toContain('rail');
      expect(observation.top).toContain('fed-observe');
      expect(observation.top).toContain('rail');
    }
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120000);
