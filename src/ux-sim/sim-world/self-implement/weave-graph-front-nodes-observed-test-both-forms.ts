import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { weaveFromOldForm } from '../../../graph-v2/from-old-form.js';
import { oldFormText } from '../../../graph-v2/graph-document.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-GRAPH-FRONT-NODES-OBSERVED-TEST-BOTH-FORMS',
  title: 'Front node tests read old-form and Weave graphs',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const copy = join(ctx.universeRoot, 'checkout');
    mkdirSync(copy, { recursive: true });
    for (const entry of readdirSync(root)) {
      if (['.git', 'src', 'graphs', 'test'].includes(entry)) continue;
      symlinkSync(join(root, entry), join(copy, entry));
    }
    for (const dir of ['src', 'graphs', 'test']) {
      const result = spawnSync('cp', ['-a', '--reflink=auto', join(root, dir), copy], { encoding: 'utf8', timeout: 120_000 });
      if (result.status !== 0) return simWorldFailure(`copy ${dir} failed: ${result.error?.message ?? result.stderr}`);
    }
    const graph = join(copy, 'graphs/default-loop.yaml');
    const original = readFileSync(graph, 'utf8');
    // This text came from the shipped graph; the copied path is not trusted by the reader.
    const old = oldFormText(original, join(root, 'graphs/default-loop.yaml'));
    const converted = weaveFromOldForm(old, { trusted: true });
    if (converted.notCarried.length) return simWorldFailure(`conversion lost fields: ${JSON.stringify(converted.notCarried)}`);
    const identities: string[][] = [];
    for (const [form, text] of [['old', old], ['weave', converted.text]] as const) {
      const pending = `${graph}.pending`;
      writeFileSync(pending, text);
      renameSync(pending, graph);
      const result = spawnSync(process.execPath, ['test', 'test/graph-front-nodes-observed.test.ts'], {
        cwd: copy, encoding: 'utf8', timeout: 120_000,
      });
      const output = `${result.stdout}\n${result.stderr}`;
      ctx.recorder.event('graph-front-tests', { form, status: result.status, output });
      if (result.status !== 0 || !/\b6 pass\b/.test(output) || !/\b0 fail\b/.test(output) || !/\b12 expect\(\) calls\b/.test(output)) {
        return simWorldFailure(`${form}: expected 6 pass, 0 fail, 12 expect() calls; got status ${result.status}: ${result.error?.message ?? output}`);
      }
      // JUnit reports both the identity and number of assertions for each actual test.
      const report = join(ctx.universeRoot, `${form}.xml`);
      const detail = spawnSync(process.execPath, ['test', '--reporter=junit', '--reporter-outfile', report, 'test/graph-front-nodes-observed.test.ts'], {
        cwd: copy, encoding: 'utf8', timeout: 120_000,
      });
      if (detail.status !== 0) return simWorldFailure(`${form}: expected detailed test run to pass; observed status ${detail.status}: ${detail.stderr}`);
      const xml = readFileSync(report, 'utf8');
      const cases = [...xml.matchAll(/<testcase name="([^"]*)" classname="([^"]*)"[^>]* assertions="(\d+)"/gu)]
        .map(m => JSON.stringify([m[2], m[1], Number(m[3])]));
      if (cases.length !== 6) return simWorldFailure(`${form}: expected 6 named test cases with assertions; observed ${cases.length}`);
      identities.push(cases.sort());
      ctx.recorder.event('graph-front-test-identities', { form, cases });
    }
    if (JSON.stringify(identities[0]) !== JSON.stringify(identities[1])) {
      return simWorldFailure(`expected identical test names and per-test assertions; observed old=${JSON.stringify(identities[0])} weave=${JSON.stringify(identities[1])}`);
    }
    return { ok: true };
  },
}];
