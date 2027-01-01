import type { Command } from 'commander';
import { writeStdoutJson } from '../cli/stdout-json.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { loopActivity } from './activity.js';

export function registerActivityCommand(loop: Command, root?: string): void {
  loop.command('activity').description('Read loop and seat activity in a time window (default: last 24h)')
    .option('--since <duration-or-date>', 'Start of window: duration (e.g. 24h) or ISO date', '24h')
    .option('--json', 'Print JSON')
    .action((opts: { since: string; json?: boolean }) => Promise.resolve().then(async () => {
      const activity = loopActivity({ since: opts.since, root: root ?? effectiveInstanceRoot() });
      if (opts.json) { await writeStdoutJson(JSON.stringify(activity) + '\n'); return; }
      console.log(`Loop activity ${activity.since} → ${activity.until}`);
      console.log(`${activity.nodes.length} nodes · ${activity.edges.length} edges`);
      console.log('Nodes (id · state · events · last activity)');
      for (const node of activity.nodes) console.log(`${node.id} · ${node.state ?? '—'} · ${node.events} · ${node.lastAt ?? '—'}`);
      console.log('Edges (from → to · kind · count · last activity)');
      for (const edge of activity.edges) console.log(`${edge.from} → ${edge.to} · ${edge.kind} · ${edge.count} · ${edge.lastAt}`);
    }).catch(error => {
      console.error(`loop: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }));
}
