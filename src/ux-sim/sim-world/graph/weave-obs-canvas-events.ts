import { basename, join } from 'node:path';
import { runLogsCli } from '../../../cli/logs-cli.js';
import type { LogsCliOpts } from '../../../cli/logs-contract.js';
import { debug } from '../../../debug/log.js';
import { authorGraph } from '../../../graph-v2/author/author.js';
import { LogStore, StoreSink, logsDbPath } from '../../../mss/logging/log-store.js';
import { handleGraphsV2 } from '../../../nexus/api/graphs-v2-api.js';
import type { SimWorldScenario } from '../types.js';
import { canvasGraph } from './canvas-chat-author.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-OBS-CANVAS-EVENTS',
  title: 'Canvas outcomes are queryable through logs, including weekly refusal counts',
  async run(ctx) {
    const graph = `canvas-observation-${ctx.seed}`;
    const baseYaml = canvasGraph.replace('id: canvas-chat', `id: ${graph}`);
    const nextYaml = baseYaml.replace('purpose: Telegram links to Slack', `purpose: Synthetic edit ${ctx.seed}`);
    const refusedYaml = nextYaml.replace('entry: fetch', 'entry: missing');
    const dbPath = join(ctx.universeRoot, basename(logsDbPath()));
    const store = new LogStore(dbPath);
    const sink = new StoreSink(store, 'test', { installExitHandlers: false });
    const off = debug.registerSink(sink);
    const path = `/v1/graphs/${graph}/v2`;
    const read = () => handleGraphsV2('GET', path, new Request(`file://${path}`), { root: ctx.universeRoot });
    const apply = (base: string, next: string) => {
      const url = `${path}/apply`;
      return handleGraphsV2('POST', url, new Request(`file://${url}`, {
        method: 'POST', body: JSON.stringify({ baseYaml: base, nextYaml: next }),
      }), { root: ctx.universeRoot });
    };
    const logs = async (opts: LogsCliOpts) => {
      const output: string[] = [];
      const log = console.log;
      const write = process.stdout.write;
      console.log = (line: string) => { output.push(line); };
      process.stdout.write = ((chunk: unknown, encoding?: unknown, callback?: () => void) => {
        output.push(String(chunk));
        if (typeof encoding === 'function') encoding();
        else callback?.();
        return true;
      }) as typeof process.stdout.write;
      try {
        const rc = await runLogsCli({ ...opts, json: true, jsonData: true }, {
          resolveTargets: () => ({ targets: [{ name: 'test', dbPath }] }),
        });
        if (rc !== 0) throw new Error(`logs exited ${rc}`);
        return output.join('\n').split('\n').filter(Boolean).map(line => JSON.parse(line));
      } finally {
        console.log = log;
        process.stdout.write = write;
      }
    };
    try {
      const draft = await authorGraph({ request: 'Edit synthetic graph', currentYaml: baseYaml }, {
        callLLM: async () => nextYaml, existingIds: () => new Set(), maxAttempts: 1,
      });
      if (!draft.applicable) return { ok: false, diff: draft.reasons.join(' | ') };
      const applied = await apply(baseYaml, draft.draftYaml);
      const replay = await apply(baseYaml, draft.draftYaml);
      const refused = await apply(draft.draftYaml, refusedYaml);
      sink.flush();
      const rows = (await logs({ category: 'canvas.' })).filter(row => typeof row.category === 'string');
      const [{ groups }] = await logs({ exactCategory: 'canvas.apply', since: '7d', topFailures: true, threshold: '1' });
      const counts = rows.map(row => `${row.category}:${row.event}`).sort();
      const expected = ['canvas.apply:applied', 'canvas.apply:failed', 'canvas.author:result'];
      const result = { applied: applied.status, replay: replay.status, refused: refused.status, counts, groups };
      ctx.recorder.event('canvas.observation', result);
      if (!applied.ok || replay.ok || refused.ok || JSON.stringify(counts) !== JSON.stringify(expected)
        || groups.length !== 1 || groups[0].count !== 1 || !groups[0].reason.startsWith('checks_failed:')) {
        return { ok: false, diff: JSON.stringify(result) };
      }
      const opened = await read();
      sink.flush();
      const roundTrips = (await logs({ exactCategory: 'canvas.roundtrip' })).filter(row => row.category === 'canvas.roundtrip');
      const openedGraph = await opened.json();
      if (!opened.ok || openedGraph.yaml !== draft.draftYaml || roundTrips.length !== 1
        || roundTrips[0].data.graph !== graph || roundTrips[0].data.lossless !== true) {
        return { ok: false, diff: JSON.stringify({ status: opened.status, roundTrips }) };
      }
      ctx.recorder.event('canvas.roundtrip.observation', roundTrips[0].data);
      return { ok: true };
    } finally {
      off();
      sink.close();
      store.close();
    }
  },
}];
