import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { weaveFromOldForm } from '../../../graph-v2/from-old-form.js';
import { oldFormText } from '../../../graph-v2/graph-document.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const loops = ['default-loop.yaml', 'document-loop.yaml', 'implement-loop.yaml', 'operate-loop.yaml', 'plan-loop.yaml', 'research-loop.yaml'] as const;

export function orchestratorShardEnv(shardHome: string, parent: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return {
    ...parent, HOME: shardHome, ELANOUS_HOME: join(shardHome, 'install'),
    ELANOUS_STATE_DIR: join(shardHome, '.elanous'), ELANOUS_STATE_DIR_SOURCE: 'test',
    ELANOUS_CONFIG_DIR: join(shardHome, '.elanous'), TMPDIR: join(shardHome, 'tmp'),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-ORCHESTRATOR-TEST-BOTH-FORMS',
  title: 'orchestrator.test.ts passes on both old-form and Weave graphs',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const originals = new Map<string, string>();
    for (const file of loops) {
      const path = join(root, 'graphs', file);
      originals.set(file, oldFormText(readFileSync(path, 'utf8'), path));
    }
    const runForm = async (form: 'old' | 'weave'): Promise<{ cases?: string[]; error?: string }> => {
      const copy = join(ctx.universeRoot, `checkout-${form}`);
      mkdirSync(copy, { recursive: true });
      for (const entry of readdirSync(root)) {
        if (['.git', 'src', 'graphs', 'test'].includes(entry)) continue;
        symlinkSync(join(root, entry), join(copy, entry));
      }
      for (const dir of ['src', 'graphs', 'test']) {
        const result = spawnSync('cp', ['-a', '--reflink=auto', join(root, dir), copy], { encoding: 'utf8', timeout: 120_000 });
        if (result.status !== 0) return { error: `copy ${dir} failed: ${result.error?.message ?? result.stderr}` };
      }
      for (const args of [['init', '-q'], ['-c', 'user.name=Simulation', '-c', 'user.email=sim@example.invalid', 'commit', '--allow-empty', '-qm', 'simulation baseline']]) {
        const git = spawnSync('git', args, { cwd: copy, encoding: 'utf8', timeout: 30_000 });
        if (git.status !== 0) return { error: `isolated git ${args[0]} failed: ${git.error?.message ?? git.stderr}` };
      }
      for (const file of loops) {
        const old = originals.get(file)!;
        const converted = form === 'weave' ? weaveFromOldForm(old, { trusted: true }) : undefined;
        if (converted?.notCarried.length) return { error: `${file}: conversion lost fields: ${JSON.stringify(converted.notCarried)}` };
        const path = join(copy, 'graphs', file);
        writeFileSync(`${path}.pending`, converted?.text ?? old);
        renameSync(`${path}.pending`, path);
      }
      const home = join(ctx.universeRoot, `home-${form}`);
      mkdirSync(home, { recursive: true });
      const shards = ['^[a-fA-F]', '^[g-mG-M]', '^(?!runSelfImplement — )[n-sN-S]', '^[^a-sA-S]',
        '^runSelfImplement — [a-cA-C]', '^runSelfImplement — [deDE]', '^runSelfImplement — [fF]',
        '^runSelfImplement — [g-mG-M]', '^runSelfImplement — [n-pN-P]', '^runSelfImplement — [qQ]',
        '^runSelfImplement — [rR](?!ework budget judgment)', '^runSelfImplement — [rR]ework budget judgment',
        '^runSelfImplement — [sS]', '^runSelfImplement — [^a-sA-S]'];
      const results = await Promise.all(shards.map(async (pattern, index) => {
        const report = join(ctx.universeRoot, `${form}-${index}.xml`);
        const shardHome = join(home, String(index));
        const shardTemp = join(shardHome, 'tmp');
        mkdirSync(shardTemp, { recursive: true });
        const result = await new Promise<{ status: number | null; output: string; error?: string }>((done) => {
          const child = spawn(process.execPath, ['test', '--test-name-pattern', pattern, '--reporter=junit', '--reporter-outfile', report, 'src/self-implement/orchestrator.test.ts'], {
            cwd: copy,
            env: orchestratorShardEnv(shardHome),
            timeout: 125_000,
          });
          let output = '', error: string | undefined;
          child.stdout.on('data', (data: Buffer) => { output += data.toString(); });
          child.stderr.on('data', (data: Buffer) => { output += data.toString(); });
          child.on('error', (cause) => { error = cause.message; done({ status: null, output, error }); });
          child.on('exit', (status, signal) => done({ status, output, error: error ?? (signal ? `terminated by ${signal}` : undefined) }));
        });
        ctx.recorder.event('orchestrator-tests', { form, pattern, ...result });
        if (result.status !== 0 || !/\b0 fail\b/.test(result.output)) return { error: `${form} ${pattern}: ${result.error ?? result.output.slice(-2000)}` };
        const xml = readFileSync(report, 'utf8');
        const cases = [...xml.matchAll(/<testcase name="([^"]*)" classname="([^"]*)"[^>]* assertions="(\d+)"\s*\/>/gu)]
          .map(m => JSON.stringify([m[2], m[1], Number(m[3])]));
        const assertions = Number(result.output.match(/\b(\d+) expect\(\) calls\b/)?.[1] ?? -1);
        return { cases, assertions };
      }));
      const errors = results.flatMap(result => result.error ? [result.error] : []);
      if (errors.length) return { error: errors.join('\n') };
      const cases = results.flatMap(result => result.cases ?? []).sort();
      const assertions = results.reduce((sum, result) => sum + (result.assertions ?? -1), 0);
      if (cases.length !== 776 || assertions !== 3289) return { error: `${form}: expected 776 tests and 3289 assertions; got ${cases.length} and ${assertions}` };
      return { cases };
    };
    const old = await runForm('old');
    const weave = await runForm('weave');
    if (old.error || weave.error) return simWorldFailure([old.error, weave.error].filter(Boolean).join('\n'));
    if (JSON.stringify(old.cases) !== JSON.stringify(weave.cases)) return simWorldFailure('old and Weave test identities or assertion counts differ');
    return { ok: true };
  },
}];
