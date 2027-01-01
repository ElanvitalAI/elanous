// CAUSE-ELSEWHERE-68333F980D: exercise the actual cell command with a fake SimKit boundary.
import { Command } from 'commander';
import { registerCellCommands } from '../../../kit/cell-door/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-68333F980D',
  title: 'Cell door preserves unmeasured SimKit verdicts',
  async run(ctx) {
    const calls: string[] = [];
    const logs: string[] = [];
    const log = console.log; const previous = process.exitCode;
    console.log = (...args: unknown[]) => { logs.push(args.join(' ')); };
    process.exitCode = 0;
    try {
      const cli = new Command().exitOverride();
      registerCellCommands(cli, { runSimKit: async ({ ref }) => {
        calls.push(ref);
        const verdict = ref.endsWith('/MISSING') ? 'not-measured' : ref.endsWith('/PASS') ? 'green' : 'expected-red';
        return { receipt: { verdict, totals: { runs: 1 }, events: [] } };
      } });
      await cli.parseAsync(['node', 'eln', 'cell', 'contract-scenes', '--run', 'A·supervisors/MISSING,B·supervisors/MISSING', '--json']);
      const missing = JSON.parse(logs.at(-1)!);
      const missingCode = process.exitCode;
      process.exitCode = 0;
      await cli.parseAsync(['node', 'eln', 'cell', 'contract-scenes', '--run', 'A·supervisors/PASS,B·supervisors/RED', '--json']);
      const normal = JSON.parse(logs.at(-1)!);
      const normalCode = process.exitCode;
      ctx.recorder.event('cell-door.verdict', { missing, missingCode, normal, normalCode, calls });
      if (missingCode !== 2 || JSON.stringify(missing) !== JSON.stringify({ code: 2, green: [], red: [], unmeasured: ['A·supervisors/MISSING', 'B·supervisors/MISSING'], lines: ['contract-scene-unmeasured: A·supervisors/MISSING simkit: not-measured', 'contract-scene-unmeasured: B·supervisors/MISSING simkit: not-measured'] })) return { ok: false, reason: 'not-measured verdict not preserved', diff: JSON.stringify(missing) };
      if (normalCode !== 1 || JSON.stringify(normal) !== JSON.stringify({ code: 1, green: ['A·supervisors/PASS'], red: ['B·supervisors/RED'], unmeasured: [], lines: ['contract-scene-green: A·supervisors/PASS', 'contract-scene-red: B·supervisors/RED (expected-red)'] })) return { ok: false, reason: 'existing verdicts changed', diff: JSON.stringify(normal) };
      if (JSON.stringify(calls) !== JSON.stringify(['supervisors/MISSING', 'supervisors/PASS', 'supervisors/RED'])) return { ok: false, reason: 'shared scene ran more than once', diff: JSON.stringify(calls) };
      return { ok: true };
    } finally { console.log = log; process.exitCode = previous ?? 0; }
  },
}];
