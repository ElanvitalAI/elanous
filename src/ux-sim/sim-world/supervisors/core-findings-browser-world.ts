// CORE-FINDINGS-BROWSER-WORLD — shipped browser-world entry does not expose an unsupported benchmark command.
import { strict as assert } from 'node:assert';
import { Command } from 'commander';
import { registerBrowserWorkerCommands } from '../../../cli/browser-worker-cli.js';
import { registerBrowserCompletionKpi } from '../../../browser-world/completion-kpi.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CORE-FINDINGS-BROWSER-WORLD',
    title: 'Browser world benchmark is not exposed without a real runner',
    async run(ctx) {
      // Enter through the shipped work/browser registrar; no benchmarkPorts.runTask is injected.
      const program = new Command('elanous').exitOverride();
      const work = program.command('work');
      registerBrowserWorkerCommands(work);
      const browser = work?.commands.find(command => command.name() === 'browser');
      const world = browser?.commands.find(command => command.name() === 'world');
      assert.ok(world, 'shipped work browser world entry must be registered');

      // C1: the default shipped entry must not expose a benchmark without a real runner.
      const benchmarkExposed = world.commands.some(command => command.name() === 'benchmark');
      assert.equal(benchmarkExposed, false);

      // E1: the existing supported path remains available when a real runner is supplied.
      const supportedWorld = new Command('world');
      registerBrowserCompletionKpi(supportedWorld, undefined, {
        runTask: async () => ({ completed: true, ms: 1, tokens: 1 }),
      });
      const supportedBenchmarkExposed = supportedWorld.commands.some(command => command.name() === 'benchmark');
      assert.equal(supportedBenchmarkExposed, true);

      // E1: the unsupported default command must be refused, not silently treated as success.
      let refusalCode: string | undefined;
      try {
        await program.parseAsync(['work', 'browser', 'world', 'benchmark'], { from: 'user' });
      } catch (error) {
        refusalCode = (error as { code?: string }).code;
      }
      assert.equal(refusalCode, 'commander.unknownCommand');

      // U1: the real shipped path reaches the browser-world entry before refusing the missing runner path.
      assert.deepEqual([work.name(), browser?.name(), world.name()], ['work', 'browser', 'world']);

      ctx.recorder.event('browser.world.benchmark.default', {
        entry: 'work browser world',
        benchmarkExposed,
        supportedBenchmarkExposed,
        refusalCode,
        runTaskInjected: false,
      });
      ctx.recorder.event('simkit.metric', { benchmarkExposed: 0, refusedUnsupportedCommand: 1 });
      return { ok: true };
    },
  },
];
