import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { runLaunchFocus, simWorldScenarios } from './GOAL-RTCU-APP-LAUNCH-AND-FOCUS-PROOF.js';

const context = () => ({ recorder: { event() {} } }) as unknown as SimWorldScenarioContext;

test('launch/focus scene is registered and GREEN at the real entry points', async () => {
  const scene = simWorldScenarios[0]!;
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios).toContainEqual({
    id: scene.id, module: 'src/ux-sim/sim-world/supervisors/GOAL-RTCU-APP-LAUNCH-AND-FOCUS-PROOF.ts',
  });
  expect(await scene.run(context())).toEqual({ ok: true });
  const main = readFileSync('apps/desktop/src/main.ts', 'utf8');
  expect(main).toContain('focusExistingWindow: focusAppLaunch');
  expect(main).toContain("app.on('activate', () => focusAppLaunch())");
});

test('mutation: original restore + bare focus makes the same scene RED', () => {
  const result = runLaunchFocus(context(), deps => () => {
    const win = deps.window();
    if (!win || win.isDestroyed()) { deps.createWindow(); return; }
    if (win.isMinimized()) win.restore();
    win.focus();
    deps.observe('restored');
  });
  expect(result.ok).toBe(false);
});
