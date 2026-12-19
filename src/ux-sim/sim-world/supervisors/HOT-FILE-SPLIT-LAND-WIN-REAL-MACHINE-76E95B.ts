import { deepStrictEqual, equal, notEqual, throws } from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { parse, stringify } from 'yaml';
import { winPolicy } from '../../../land-graph/win-real-machine.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-LAND-WIN-REAL-MACHINE-76E95B',
  title: 'Windows gate reloads independent runner and scenario policies',
  async run({ universeRoot }) {
    const source = join(import.meta.dir, '../../../../graphs/policies/land-win-real-machine.yaml');
    const read = (file: string) => parse(readFileSync(file, 'utf8'));
    const { runner_file, scenario_file, ...gate } = read(source);
    equal(typeof runner_file, 'string', 'runner must be a separate module');
    equal(typeof scenario_file, 'string', 'scenario must be a separate module');
    notEqual(runner_file, scenario_file);
    const runner = read(join(dirname(source), runner_file));
    const scenario = read(join(dirname(source), scenario_file));
    deepStrictEqual(Object.keys(runner), ['runner']);
    deepStrictEqual(Object.keys(scenario), ['scenario']);
    deepStrictEqual(winPolicy(), { ...gate, ...runner, ...scenario });

    const root = join(universeRoot, basename(source));
    const runFile = join(universeRoot, runner_file);
    const sceneFile = join(universeRoot, scenario_file);
    writeFileSync(root, readFileSync(source));
    writeFileSync(runFile, stringify(runner));
    writeFileSync(sceneFile, stringify(scenario));
    deepStrictEqual(winPolicy(root), winPolicy());
    for (const [file, labels] of [
      [runFile, runner.runner.scene_worlds],
      [sceneFile, scenario.scenario.evidence_labels],
    ] as const) {
      labels.push('synthetic');
      writeFileSync(file, stringify(file === runFile ? runner : scenario));
      deepStrictEqual(winPolicy(root), { ...gate, ...runner, ...scenario });
    }
    writeFileSync(sceneFile, stringify({ ...scenario, ...runner }));
    throws(() => winPolicy(root), /scenario/);
    writeFileSync(sceneFile, readFileSync(root));
    throws(() => winPolicy(root), /scenario/);
    return { ok: true };
  },
}];
