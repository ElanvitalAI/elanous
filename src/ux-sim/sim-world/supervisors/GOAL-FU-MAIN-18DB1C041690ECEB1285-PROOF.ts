import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const file = 'src/version/cli-reads-its-own-version.test.ts';
const named = 'CLI-READS-ITS-OWN-VERSION > a root outside the installed versions stays';

// Only the test is copied; all other inputs remain the current checkout, without modifying it.
function fixture(root: string, text: string): void {
  let source = repo, dest = root;
  for (const part of ['src', 'version']) {
    mkdirSync(dest, { recursive: true });
    for (const entry of readdirSync(source)) {
      if (entry !== part) symlinkSync(join(source, entry), join(dest, entry));
    }
    source = join(source, part);
    dest = join(dest, part);
  }
  mkdirSync(dest, { recursive: true });
  for (const entry of readdirSync(source)) {
    if (entry !== 'cli-reads-its-own-version.test.ts') symlinkSync(join(source, entry), join(dest, entry));
  }
  writeFileSync(join(dest, 'cli-reads-its-own-version.test.ts'), text);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-18DB1C041690ECEB1285-PROOF',
  title: 'The version-root regression passes and the stale fixture fails',
  async run(ctx) {
    const text = readFileSync(join(repo, file), 'utf8');
    const fixedFile = "const ADDED = 'graphs/policies/ops-values.yaml';";
    const oldFile = "const ADDED = 'graphs/policies/office-recipe.yaml';";
    const fixedResult = `  if (r.exitCode !== 0 && /registry: ENOENT:.*ops-values\\.yaml/.test(r.stdout)) return 'file missing';\n  if (r.exitCode === 0) return r.stdout.includes('rail-on-landing.yaml#spacing_min') ? 'reads' : \`no values: ${'${r.stdout.slice(0, 200)}'}\`;\n  return \`exit ${'${r.exitCode}'}: stdout=${'${r.stdout.slice(-600)}'} stderr=${'${r.stderr.slice(-600)}'}\`;`;
    const oldResult = `  if (r.exitCode === 0) return r.stdout.includes('rail-on-landing.yaml#spacing_min') ? 'reads' : \`no values: ${'${r.stdout.slice(0, 200)}'}\`;\n  return r.stderr.includes('ENOENT') && r.stderr.includes('office-recipe.yaml') ? 'file missing' : r.stderr.slice(-600);`;
    if (text.split(fixedFile).length !== 2 || text.split(fixedResult).length !== 2)
      return simWorldFailure('Expected exactly one copy of the repaired fixture and result handling');
    const mutant = text.replace(fixedFile, oldFile).replace(fixedResult, oldResult);
    const results = [];
    for (const [name, contents] of [['fixed', text], ['mutant', mutant]] as const) {
      const root = join(ctx.universeRoot, name);
      fixture(root, contents);
      const run = spawnSync('bun', ['test', file], { cwd: root, encoding: 'utf8', timeout: 90_000 });
      const output = (run.stdout ?? '') + (run.stderr ?? '');
      ctx.recorder.event('version-test', { name, status: run.status, output });
      results.push({ status: run.status, output });
    }
    const [good, bad] = results;
    if (good!.status !== 0 || !/\b3 pass\b/.test(good!.output) || !/\b0 fail\b/.test(good!.output))
      return simWorldFailure(`Fixed test did not pass: ${good!.output}`);
    if (bad!.status !== 1 || !/\b1 pass\b/.test(bad!.output) || !/\b2 fail\b/.test(bad!.output) || !bad!.output.includes(`(fail) ${named}`))
      return simWorldFailure(`Removing the repair did not reproduce the named failure: ${bad!.output}`);
    return { ok: true };
  },
}];
