import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerWinDoCommands } from '../../../cli/win-do-cli.js';
import { setShellApprover } from '../../../shell-primitive/runtime.js';
import type { SimWorldScenario } from '../types.js';

const original: SimWorldScenario = {
  id: 'WIN-ACTIONS-MADE-OF-ACTIONS', title: 'Chain approved Windows actions',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'actions');
    mkdirSync(join(root, 'graphs/win-actions'), { recursive: true });
    for (const [name, kind] of [['read', 'read'], ['merge', 'change'], ['publish', 'change']]) {
      writeFileSync(join(root, `graphs/win-actions/${name}.yaml`), `name: ${name}\ndescription: example\nkind: ${kind}\nrun:\n  ps: scripts/win-actions/leaf.ps1\n`);
    }
    const job = join(root, 'graphs/win-actions/job.yaml');
    writeFileSync(job, 'name: job\ndescription: job\nkind: change\nsteps:\n  - id: first\n    do: read\n    input: { source: draft }\n  - id: second\n    do: merge\n    input: { file: "${first.file}", mode: copy }\n  - id: third\n    do: publish\n    input: { file: "${second.file}" }\n');
    const errors: string[] = [], output: string[] = [], calls: string[] = [], questions: string[][] = [];
    const oldError = console.error, oldLog = console.log, oldExit = process.exitCode;
    try {
      console.error = (...args) => errors.push(args.join(' '));
      console.log = (...args) => output.push(args.join(' '));
      setShellApprover(async req => { questions.push(req.command); return 'allow-once'; });
      const program = new Command();
      registerWinDoCommands(program, { root, configRoot: join(root, 'config'), spawn: (_file, _args, env, input) => {
        calls.push(`${env.ELANOUS_WIN_ACTION}:${input}`);
        return { status: 0, stdout: env.ELANOUS_WIN_ACTION === 'read' ? '{"file":"draft.txt"}' : env.ELANOUS_WIN_ACTION === 'merge' ? '{"file":"merged.txt"}' : '{"file":"published.txt"}' };
      } });
      await program.parseAsync(['node', 'eln', 'win', 'do', 'job']);
      const expectedCalls = ['read:{"source":"draft"}', 'merge:{"file":"draft.txt","mode":"copy"}', 'publish:{"file":"merged.txt"}'];
      if (JSON.stringify(calls) !== JSON.stringify(expectedCalls)) return { ok: false, diff: `expected chained inputs ${JSON.stringify(expectedCalls)}; observed ${JSON.stringify(calls)} ${JSON.stringify(errors)}` };
      const plan = [{ id: 'second', action: 'merge', kind: 'change', input: { file: '${first.file}', mode: 'copy' } }, { id: 'third', action: 'publish', kind: 'change', input: { file: '${second.file}' } }];
      if (questions.length !== 1 || JSON.stringify(questions[0]) !== JSON.stringify(['eln', 'win', 'do', 'job', '--input', JSON.stringify(plan)])) return { ok: false, diff: `expected one approval with both changing steps and known inputs; observed ${JSON.stringify(questions)}` };
      const result = JSON.parse(output[0] ?? 'null');
      if (!result?.ok || result.result?.third?.file !== 'published.txt') return { ok: false, diff: `expected published result; observed ${JSON.stringify(result)}` };
      calls.length = 0; output.length = 0; questions.length = 0;
      setShellApprover(async req => { questions.push(req.command); return 'deny-once'; });
      const denied = new Command();
      registerWinDoCommands(denied, { root, configRoot: join(root, 'config'), spawn: (_file, _args, env) => {
        calls.push(env.ELANOUS_WIN_ACTION ?? 'unknown');
        return { status: 0, stdout: '{}' };
      } });
      await denied.parseAsync(['node', 'eln', 'win', 'do', 'job']);
      const denial = JSON.parse(output[0] ?? 'null');
      if (denial?.ok !== false || denial.approvalRequired !== true || calls.length !== 0 || questions.length !== 1) return { ok: false, diff: `expected denial before any step; observed ${JSON.stringify({ denial, calls, questions })}` };
      calls.length = 0; output.length = 0;
      setShellApprover(async () => 'allow-once');
      const missingResult = new Command();
      registerWinDoCommands(missingResult, { root, configRoot: join(root, 'missing-config'), spawn: (_file, _args, env) => {
        calls.push(env.ELANOUS_WIN_ACTION ?? 'unknown');
        return { status: 0, stdout: '{}' };
      } });
      await missingResult.parseAsync(['node', 'eln', 'win', 'do', 'job']);
      const failure = JSON.parse(output[0] ?? 'null');
      if (failure?.ok !== false || failure.failedStep !== 'second' || JSON.stringify(calls) !== JSON.stringify(['read'])) return { ok: false, diff: `expected missing result to stop at second step; observed ${JSON.stringify({ failure, calls })}` };
      errors.length = 0; output.length = 0;
      writeFileSync(job, 'name: job\ndescription: job\nkind: change\nsteps:\n  - id: first\n    do: read\n    input: { file: "${missing.file}" }\n');
      const listing = new Command();
      registerWinDoCommands(listing, { root, configRoot: join(root, 'config') });
      await listing.parseAsync(['node', 'eln', 'win', 'do']);
      if (!errors.some(line => line.includes('invalid step reference ${missing.file}'))) return { ok: false, diff: `expected invalid step reference; observed ${JSON.stringify(errors)}` };
      return { ok: true };
    } catch (error) { return { ok: false, diff: `expected chained actions; observed ${String(error)}` }; }
    finally { console.error = oldError; console.log = oldLog; process.exitCode = oldExit ?? 0; setShellApprover(null); }
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [original, {
  ...original,
  id: 'WIN-ACTIONS-MADE-OF-ACTIONS-C1',
}, {
  ...original,
  id: 'WIN-ACTIONS-MADE-OF-ACTIONS-C3',
}];
