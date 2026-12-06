// DESKTOP-STAGE-ON-PANES — focused SimKit scenario test.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'bun:test';
import { simWorldScenarios } from './desktop-stage-on-panes.js';
import type { SimWorldScenarioContext } from '../types.js';

let dir = '';
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = '';
});

test('DESKTOP-STAGE-ON-PANES updates 3 panes (eln, codex, claude) from copilot events and captures PNG screenshots', async () => {
  dir = mkdtempSync(join(tmpdir(), 'sim-stage-panes-'));
  const recorded: Array<{ kind: string; data?: Record<string, unknown> }> = [];
  const ctx: SimWorldScenarioContext = {
    world: 'desktop',
    scenarioId: 'DESKTOP-STAGE-ON-PANES',
    seed: 1,
    engine: 'graph',
    universeRoot: dir,
    random: () => 0.5,
    device() { throw new Error('no devices'); },
    recorder: {
      event(kind, data) { recorded.push({ kind, data }); },
      step() {},
      seam() {},
      onNodeEntry() {},
      onProgress() {},
      nodeLifecycle() {},
      wrapSeams: <T extends object>(s: T) => s,
      wrapClaimStore: (s) => s,
      finalize: () => ({ ok: true, dir }),
    },
  };
  const out = await simWorldScenarios[0]!.run(ctx);
  expect(out).toEqual({ ok: true });
  expect(recorded.length).toBe(19);
  expect(recorded.every((r) => r.data?.ok === true)).toBe(true);
}, 20_000); // 출처: DESKTOP-STAGE-ON-PANES 실측 2.83s (JSDOM + 3-pane copilot run); 부하 호스트 여유 20s
