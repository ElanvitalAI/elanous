import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { classifyTypecheckErrors, parseTypecheckErrors, readTestTypecheckBaseline } from '../../../typecheck-ratchet.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const shard = new URL('../../worlds/packs/supervisors/GOAL-MAIN-TEST-TSC-DEBT-PROOF.yaml', import.meta.url);

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TEST-TSC-DEBT-PROOF',
  title: 'Replayed diagnostics in repaired tests must still fail changed-tsc',
  async run(ctx) {
    const { fixture } = parse(readFileSync(shard, 'utf8')) as {
      fixture: { baselineEntries: number; changedTests: string[]; diagnostics: string };
    };
    const baseline = readTestTypecheckBaseline(repo);
    const files = fixture.changedTests;
    const result = classifyTypecheckErrors(parseTypecheckErrors(fixture.diagnostics), new Set(files), baseline);
    const rejected = result.failing.map(error => error.file);
    const missingOrListed = files.filter(file => !existsSync(resolve(repo, file)) || baseline.has(file));
    const observed = { baselineEntries: baseline.size, rejected, missingOrListed };
    ctx.recorder.event('changed-tsc-replay', observed);
    if (baseline.size !== fixture.baselineEntries || missingOrListed.length || JSON.stringify(rejected) !== JSON.stringify(files)) {
      return { ok: false, reason: 'changed-tsc-coverage-drift', diff: JSON.stringify(observed) };
    }
    return { ok: true };
  },
}];
