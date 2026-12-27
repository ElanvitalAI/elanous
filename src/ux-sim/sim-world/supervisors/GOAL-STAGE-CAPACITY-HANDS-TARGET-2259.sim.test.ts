import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { buildPregateLightScript } from '../../../kit/gate-desk/live.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-STAGE-CAPACITY-HANDS-TARGET-2259.js';

for (const scenario of simWorldScenarios) {
  test(scenario.title, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'hands-target-scene-'));
    try {
      const context = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
      expect(await scenario.run(context)).toEqual({ ok: true });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  }, 30_000);
}

test('hands target scene is repeatable across isolated concurrent runs', async () => {
  const roots = [mkdtempSync(join(tmpdir(), 'hands-target-repeat-a-')), mkdtempSync(join(tmpdir(), 'hands-target-repeat-b-'))];
  const context = (universeRoot: string) => ({ universeRoot, recorder: { event() {} } }) as unknown as SimWorldScenarioContext;
  try {
    const scenario = simWorldScenarios[0]!;
    const [first, second] = await Promise.all(roots.map(root => scenario.run(context(root))));
    expect(first).toEqual({ ok: true });
    expect(second).toEqual({ ok: true });
    expect(await scenario.run(context(roots[0]!))).toEqual({ ok: true });
  } finally {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  }
});

type PregatePayload = { failure: string | null; focused: string[]; steps: { name: string; exit: number }[] };

function runPregateSelector(withSiblingTest: boolean): PregatePayload {
  const root = mkdtempSync(join(tmpdir(), 'pregate-focus-2259-'));
  try {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe', encoding: 'utf8' }).trim();
    const put = (file: string, text: string) => {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    };
    git('init', '-qb', 'main');
    git('config', 'user.name', 'Sim');
    git('config', 'user.email', 'sim@example.invalid');
    put('package.json', '{"private":true}');
    git('add', '-A');
    git('commit', '-qm', 'base');
    git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
    put('src/ux-sim/sim-world/supervisors/GOAL-STAGE-CAPACITY-HANDS-TARGET-2259.ts', 'export const value = 1;\n');
    if (withSiblingTest) {
      put(
        'src/ux-sim/sim-world/supervisors/GOAL-STAGE-CAPACITY-HANDS-TARGET-2259.sim.test.ts',
        "import { expect, test } from 'bun:test'; test('focused', () => expect(1).toBe(1));\n",
      );
    }
    git('add', '-A');
    git('commit', '-qm', 'pr');
    let out = '';
    try {
      out = execFileSync(process.execPath, ['-e', buildPregateLightScript(null)], { cwd: root, encoding: 'utf8', stdio: 'pipe' });
    } catch (e) {
      out = String((e as { stdout?: string }).stdout ?? '');
    }
    const match = /__GATE_DESK_PREGATE_BEGIN__\r?\n(.+)\r?\n__GATE_DESK_PREGATE_END__/u.exec(out);
    if (!match) throw new Error(`missing pregate receipt: ${out}`);
    return JSON.parse(match[1]!) as PregatePayload;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('pregate selector picks GOAL-STAGE-CAPACITY-HANDS-TARGET-2259.sim.test.ts and fails closed without it', () => {
  const withoutTest = runPregateSelector(false);
  expect(withoutTest.failure).toBe('no-focused-stage');
  expect(withoutTest.focused).toEqual([]);

  const withTest = runPregateSelector(true);
  expect(withTest.focused).toEqual(['src/ux-sim/sim-world/supervisors/GOAL-STAGE-CAPACITY-HANDS-TARGET-2259.sim.test.ts']);
  expect(withTest.steps.some((s) => s.name === 'focused' && s.exit === 0)).toBe(true);
});
