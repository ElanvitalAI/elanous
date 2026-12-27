import type { Command } from 'commander';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { writeStdoutJson } from '../../cli/stdout-json.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';

/** Register `graph play <file>` on its own light module so CLI spawns skip the full registry. */
export function registerGraphPlayCommand(graph: Command, defaultRoot?: string): void {
  graph.command('play <file>')
    .description('Play a graph with simulated effects and print the result and receipt output hash as JSON')
    .option('--set <name>', 'Select an assumption set')
    .option('--from <node>', 'Start at this node')
    .option('--stop-before <node>', 'Pause before this node')
    .option('--edges <count>', 'Also run this many generated edge scenarios')
    .option('--seed <seed>', 'Seed for edge generation')
    .option('--universe <name>', 'Requested Play universe (sim only)')
    .action(async (file: string, opts: {
      set?: string; from?: string; stopBefore?: string; edges?: string; seed?: string; universe?: string;
    }) => {
      try {
        const { handleWeavePlay, weavePlayGraphId } = await import('../../nexus/api/weave-play-api.js');
        const { WEAVE_PLAY_ROUTES } = await import('../../nexus/api/weave-play-wire.js');
        const { loadWeavePlayPolicy } = await import('./policy.js');
        const { parseAssumptions } = await import('../../ux-sim/simkit/assumptions.js');
        const { playDir } = await import('./play.js');
        const root = defaultRoot ?? effectiveInstanceRoot();
        const policy = loadWeavePlayPolicy();
        const yaml = readFileSync(file, 'utf8');
        const graphId = weavePlayGraphId(yaml);
        if (!graphId) throw new Error('graph-invalid: expected graph.id or graph_id');
        const sidecar = join(dirname(file), `${basename(file, extname(file))}.play.yaml`);
        const assumptions = existsSync(sidecar) ? parseAssumptions(readFileSync(sidecar, 'utf8')) : undefined;
        if (assumptions && assumptions.graph !== graphId) throw new Error(`assumptions-invalid: expected graph ${graphId}`);
        if (opts.seed !== undefined && opts.edges === undefined) throw new Error('--seed requires --edges');
        const edges = opts.edges === undefined ? undefined : {
          count: Number(opts.edges),
          seed: opts.seed === undefined ? policy.sim.defaultSeed : opts.seed.trim() ? Number(opts.seed) : NaN,
        };
        const path = WEAVE_PLAY_ROUTES.play(graphId);
        const request = new Request('data:,', { method: 'POST', body: JSON.stringify({
          yaml, assumptions, edges, set: opts.set, from: opts.from, stopBefore: opts.stopBefore, universe: opts.universe,
        }) });
        const result = await handleWeavePlay('POST', path, request, { root, policy });
        const response = await result.json() as import('../../nexus/api/weave-play-wire.js').PlayResponse;
        if (!response.ok) throw new Error([response.error, ...(response.lines ?? [])].join(' · '));
        const receipt = JSON.parse(readFileSync(join(playDir(root, response.play.playId), 'receipt.json'), 'utf8')) as { outputsHash: string };
        await writeStdoutJson(JSON.stringify({ ...response, outputsHash: receipt.outputsHash }) + '\n');
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        console.error(`graph play: ${reason.replace(/\s*\r?\n\s*/g, ' ')}`);
        process.exitCode = 1;
      }
    });
}
