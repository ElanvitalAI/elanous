import { expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';

// source: #64292 — four real weave runs need headroom beyond Bun's 5 s default.
setDefaultTimeout(15_000);
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './agent-patterns-used-everywhere.js';

test('fleet/AGENT-PATTERNS-USED-EVERYWHERE at two seeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'patterns-everywhere-'));
  try {
    for (const seed of [1, 7]) {
      {
        const events: { name: string; data: Readonly<Record<string, unknown>> | undefined }[] = [];
        const recorder = createSimWorldRecorder({ dir: root, world: 'fleet', scenario: 'AGENT-PATTERNS-USED-EVERYWHERE', engine: 'legacy', seed });
        const result = await simWorldScenarios[0]!.run({
          seed, universeRoot: root, world: 'fleet', scenarioId: 'AGENT-PATTERNS-USED-EVERYWHERE', engine: 'legacy',
          random: () => 0, readProduct: () => { throw new Error('Unexpected product read'); },
          device: () => { throw new Error('Unexpected device'); },
          recorder: { ...recorder, event: (name, data) => { events.push({ name, data }); } },
        });
        expect(result.ok).toBe(true);
        expect(events.some(event => event.name === 'member-cancellation')).toBe(true);
      }

      {
        const events: Array<{ readonly name: string; readonly data?: Readonly<Record<string, unknown>> }> = [];
        const recorderBase = createSimWorldRecorder({ dir: root, world: 'fleet', scenario: simWorldScenarios[0]!.id, engine: 'legacy', seed });
        const recorder = {
          ...recorderBase,
          event(name: string, data?: Readonly<Record<string, unknown>>) {
            events.push({ name, data });
            recorderBase.event(name, data);
          },
        };
        const context: SimWorldScenarioContext = {
          seed,
          universeRoot: root,
          world: 'fleet',
          scenarioId: simWorldScenarios[0]!.id,
          engine: 'legacy',
          recorder,
          random: () => 0,
          device: <T>(id: string): T => { throw new Error(`No physical device in synthetic fleet test: ${id}`); },
          readProduct: (path: string): string => { throw new Error(`Unexpected product read in synthetic fleet test: ${path}`); },
        };
        const result = await simWorldScenarios[0]!.run(context);
        expect(result.ok).toBe(true);
        expect(events.some((event) => event.name === 'member-cancellation')).toBe(true);
      }
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
// source: #64116 — this two-seed proof traverses the shipped graph door and can exceed Bun's default test timeout.
}, 120_000);
