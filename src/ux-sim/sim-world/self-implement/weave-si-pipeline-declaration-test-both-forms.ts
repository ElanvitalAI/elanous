// Exercise the same declaration test against isolated copies of both graph forms.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse, stringify } from 'yaml';
import { weaveFromOldForm } from '../../../graph-v2/from-old-form.js';
import { oldFormText } from '../../../graph-v2/graph-document.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const GRAPH_FILES = [
  'graphs/implement-loop.yaml',
  'graphs/units/si-pipeline/si-pipeline.yaml',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-SI-PIPELINE-DECLARATION-TEST-BOTH-FORMS',
  title: 'si-pipeline-declaration.test.ts passes on both old-form and Weave graphs',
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

    const forms = GRAPH_FILES.map(file => {
      const old = oldFormText(readFileSync(join(copy, file), 'utf8'), join(root, file));
      return { file, old, weave: weaveFromOldForm(old, { trusted: true }) };
    });
    for (const item of forms) {
      if (item.weave.notCarried.length) return simWorldFailure(`conversion lost fields in ${item.file}: ${JSON.stringify(item.weave.notCarried)}`);
      if (item.old === item.weave.text) return simWorldFailure(`conversion did not change ${item.file}`);
    }

    const identities: string[][] = [];
    for (const form of ['old', 'weave'] as const) {
      for (const item of forms) writeFileSync(join(copy, item.file), form === 'old' ? item.old : item.weave.text);
      const report = join(ctx.universeRoot, `${form}.xml`);
      const result = spawnSync(process.execPath, ['test', '--reporter=junit', '--reporter-outfile', report, 'src/self-implement/si-pipeline-declaration.test.ts'], {
        cwd: copy, env: { ...process.env, HOME: home }, encoding: 'utf8', timeout: 120_000,
      });
      const output = `${result.stdout}\n${result.stderr}`;
      ctx.recorder.event('si-pipeline-declaration-tests', { form, status: result.status, output });
      if (result.status !== 0) return simWorldFailure(`${form}: expected test success, got ${result.status}: ${result.error?.message ?? output}`);
      const xml = readFileSync(report, 'utf8');
      const cases = [...xml.matchAll(/<testcase name="([^"]*)" classname="([^"]*)"[^>]* assertions="(\d+)"/gu)]
        .map(m => JSON.stringify([m[2], m[1], Number(m[3])]));
      if (cases.length !== 3) return simWorldFailure(`${form}: expected 3 named tests, observed ${cases.length}`);
      const assertions = cases.reduce((sum, item) => sum + (JSON.parse(item) as [string, string, number])[2], 0);
      if (assertions !== 57) return simWorldFailure(`${form}: expected 57 assertions, observed ${assertions}`);
      identities.push(cases.sort());
      ctx.recorder.event('si-pipeline-declaration-test-identities', { form, cases });

      const pipeline = forms[1]!;
      const mutated = parse(pipeline.old) as { edges: { from: string; map: Record<string, string> }[] };
      mutated.edges.find(edge => edge.from === 'implement')!.map['unexpected-transition'] = 'autopsy';
      const mutatedOld = stringify(mutated, { lineWidth: 0 });
      writeFileSync(join(copy, pipeline.file), form === 'old' ? mutatedOld : weaveFromOldForm(mutatedOld, { trusted: true }).text);
      const red = spawnSync(process.execPath, ['test', 'src/self-implement/si-pipeline-declaration.test.ts'], {
        cwd: copy, env: { ...process.env, HOME: home }, encoding: 'utf8', timeout: 120_000,
      });
      const redOutput = `${red.stdout}\n${red.stderr}`;
      ctx.recorder.event('si-pipeline-declaration-extra-transition', { form, status: red.status, output: redOutput });
      if (red.status !== 1 || !redOutput.includes('outcomes and control flow match the source declarations exactly') || !redOutput.includes('autopsy')) {
        return simWorldFailure(`${form}: extra transition was not caught by the control-flow assertion: ${red.error?.message ?? redOutput}`);
      }
    }
    if (JSON.stringify(identities[0]) !== JSON.stringify(identities[1])) {
      return simWorldFailure(`expected identical test names and assertions; old=${JSON.stringify(identities[0])} weave=${JSON.stringify(identities[1])}`);
    }
    return { ok: true };
  },
}];
