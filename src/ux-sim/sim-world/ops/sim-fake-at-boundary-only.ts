import { EventEmitter } from 'node:events';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldYamlLintResult } from '../world-yaml-schema.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

function runFixture(ctx: SimWorldScenarioContext, injection: string, expectedOk: boolean): SimWorldScenarioOutcome {
  const yaml = `schema: 1\nworld: fixture\nscenarios:\n  - id: FIXTURE\n    injections:\n      - at: +0ms\n        ${injection}\n    expect: { status: green }\n`;
  const fixturePath = join(ctx.universeRoot, 'fixture.yaml');
  writeFileSync(fixturePath, yaml);
  const bus = new EventEmitter();
  let result: SimWorldYamlLintResult | undefined;
  let driverError = '';
  bus.once('sim.fixture.loaded', (event: { path: string }) => {
    const driver = spawnElanousSync(['sim', 'world', 'lint', event.path], {
      stateDir: ctx.universeRoot, cwd: ctx.universeRoot, encoding: 'utf8', timeout: 30_000,
    });
    try {
      result = JSON.parse(String(driver.stdout)) as SimWorldYamlLintResult;
      if (driver.status !== (result.ok ? 0 : 1)) driverError = `unexpected driver exit ${driver.status}: ${driver.stderr}`;
    } catch {
      driverError = `driver output was not JSON: ${driver.stdout} ${driver.stderr}`;
    }
  });
  ctx.recorder.event('sim.fixture.loaded', { path: fixturePath });
  bus.emit('sim.fixture.loaded', { path: fixturePath });
  if (!result || driverError) return { ok: false, reason: 'fixture-lint', diff: driverError || 'fixture event did not run the linter' };
  ctx.recorder.event('sim.fixture.linted', { ok: result.ok, errors: result.errors });
  if (result.ok !== expectedOk) return { ok: false, reason: 'fixture-lint', diff: JSON.stringify(result) };
  if (!expectedOk && !result.errors.some(error => error.includes('direct internal node input injection')))
    return { ok: false, reason: 'fixture-lint', diff: `missing internal input diagnostic: ${JSON.stringify(result.errors)}` };
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SIM-FAKE-AT-BOUNDARY-ONLY-CORE',
    title: 'A fixture may not inject node context',
    async run(ctx) { return runFixture(ctx, 'context: { observations: [{ verdict: pass }] }', false); },
  },
  {
    id: 'SIM-FAKE-AT-BOUNDARY-ONLY-EDGE',
    title: 'A fixture may inject an LLM response',
    async run(ctx) { return runFixture(ctx, 'llm: { response: ok }', true); },
  },
];
