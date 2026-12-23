import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { listLoops } from '../../../loops/registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-ED73E9CB7F4D3799AC1C-14-PROOF',
  title: 'The OP CEO tick remains visible in the loop registry',
  async run({ universeRoot }) {
    const file = resolve(import.meta.dir, '../../../../graphs/triggers/op-ceo-tick.yaml');
    const yaml = readFileSync(file, 'utf8');
    const graphDir = join(universeRoot, 'graphs');
    mkdirSync(graphDir, { recursive: true });
    const fixture = join(graphDir, 'op-ceo-tick.yaml');
    const options = { root: universeRoot, stateRoot: universeRoot, schedules: [] };
    writeFileSync(fixture, yaml);
    const entry = listLoops(options).find(loop => loop.id === 'op-ceo-tick');
    if (!entry || entry.root !== '조율자' || entry.owner !== 'OP') return simWorldFailure(JSON.stringify({ entry }));
    const mutant = yaml.replace(/root: 조율자[^\n]*/, 'root: OP');
    if (mutant === yaml) return simWorldFailure('mutation did not apply');
    writeFileSync(fixture, mutant);
    if (listLoops(options).some(loop => loop.id === 'op-ceo-tick')) return simWorldFailure('invalid-root mutant was accepted');
    return { ok: true };
  },
}];
