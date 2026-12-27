// Exercise the same test file against isolated copies of both graph forms.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { weaveFromOldForm } from '../../../graph-v2/from-old-form.js';
import { oldFormText } from '../../../graph-v2/graph-document.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-IMPLEMENT-LOOP-RECIPES-TEST-BOTH-FORMS',
  title: 'implement-loop-recipes.test.ts passes on both old-form and Weave graphs',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const copy = join(ctx.universeRoot, 'checkout');
    const home = join(ctx.universeRoot, 'home');
    mkdirSync(copy, { recursive: true });
    mkdirSync(home, { recursive: true });
    for (const entry of readdirSync(root)) {
      if (['.git', 'src', 'graphs', 'test'].includes(entry)) continue;
      symlinkSync(join(root, entry), join(copy, entry));
    }
    for (const dir of ['src', 'graphs', 'test']) {
      const result = spawnSync('cp', ['-a', '--reflink=auto', join(root, dir), copy], { encoding: 'utf8', timeout: 120_000 });
      if (result.status !== 0) return simWorldFailure(`copy ${dir} failed: ${result.error?.message ?? result.stderr}`);
    }
    const files = ['graphs/implement-loop.yaml', 'graphs/units/si-pipeline/si-pipeline.yaml',
      'graphs/review/cell-review.yaml', 'graphs/review/pre-impl.yaml', 'graphs/review/post-impl.yaml'];
    const forms = files.map(file => {
      const old = oldFormText(readFileSync(join(copy, file), 'utf8'), join(root, file));
      return { file, old, weave: weaveFromOldForm(old, { trusted: true }) };
    });
    for (const item of forms) {
      if (item.weave.notCarried.length) return simWorldFailure(`conversion lost fields in ${item.file}: ${JSON.stringify(item.weave.notCarried)}`);
    }
    const identities: string[][] = [];
    for (const form of ['old', 'weave'] as const) {
      for (const item of forms) {
        const path = join(copy, item.file);
        const pending = `${path}.pending`;
        writeFileSync(pending, form === 'old' ? item.old : item.weave.text);
        renameSync(pending, path);
      }
      const report = join(ctx.universeRoot, `${form}.xml`);
      const result = spawnSync(process.execPath, ['test', '--reporter=junit', '--reporter-outfile', report, 'src/self-implement/implement-loop-recipes.test.ts'], {
        cwd: copy, env: { ...process.env, HOME: home }, encoding: 'utf8', timeout: 120_000,
      });
      const output = `${result.stdout}\n${result.stderr}`;
      ctx.recorder.event('implement-loop-tests', { form, status: result.status, output });
      if (result.status !== 0) return simWorldFailure(`${form}: expected 6 passing tests; got status ${result.status}: ${result.error?.message ?? result.stderr}`);
      const xml = readFileSync(report, 'utf8');
      const cases = [...xml.matchAll(/<testcase name="([^"]*)" classname="([^"]*)"[^>]* assertions="(\d+)"/gu)].map(m => JSON.stringify([m[2], m[1], Number(m[3])]));
      if (cases.length !== 6) return simWorldFailure(`${form}: expected 6 named tests with assertion counts; got ${cases.length}`);
      const assertions = cases.reduce((sum, item) => sum + (JSON.parse(item) as [string, string, number])[2], 0);
      if (assertions !== 51) return simWorldFailure(`${form}: expected 51 assertions, observed ${assertions}`);
      identities.push(cases.sort());
      ctx.recorder.event('implement-loop-test-identities', { form, cases });
    }
    if (JSON.stringify(identities[0]) !== JSON.stringify(identities[1])) return simWorldFailure(`test names or assertion counts differ: ${JSON.stringify(identities)}`);
    return { ok: true };
  },
}];
