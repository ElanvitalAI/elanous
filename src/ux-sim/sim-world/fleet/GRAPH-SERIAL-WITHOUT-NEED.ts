import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { runGraph } from '../../../graph-runner/runner.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { stageMeterCases } from './stage-meter-cases.js';

const source = join(import.meta.dir, '../../../../graphs/triggers/heal-agent.yaml');
const cases = ['ok', 'sanity-fails', 'list-timeout', 'list-fails', 'room-fails', 'restore-fails'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRAPH-SERIAL-WITHOUT-NEED',
  title: 'Heal checks hosts and reads the list together only after room',
  async run(ctx) {
    try {
      const graph = readGraphFile(source);
      const roomRoute = graph.edges.find((e: any) => e.from === 'room');
      const roomEdge = graph.edges.find((e: any) => e.from === roomRoute?.map?.ok);
      if (graph.max_parallel_nodes !== 2 || JSON.stringify(roomEdge?.branches?.ok) !== JSON.stringify(['sanity', 'room-list'])
        || !roomEdge.join || JSON.stringify(roomEdge.warning_branches) !== JSON.stringify(['room-list']))
        return simWorldFailure('Expected room success to fork sanity and room-list with a warning-only list');
      const old = structuredClone(graph);
      delete old.max_parallel_nodes;
      old.nodes = old.nodes.filter((n: any) => ![roomEdge.join, roomEdge.from].includes(n.node_id));
      old.edges = old.edges.filter((e: any) => !['room', roomEdge.from, roomEdge.join].includes(e.from));
      old.edges.push({ from: 'room', on: 'outcome', map: { ok: 'sanity', fail: 'sanity-after-room-failed', error: 'sanity-after-room-failed' } },
        { from: 'sanity', on: 'outcome', map: { ok: 'room-list', fail: 'failed', error: 'failed' } },
        { from: 'room-list', on: 'outcome', map: { ok: 'done', fail: 'done', error: 'done' } });
      const evidence: unknown[] = [];
      for (const scenario of cases) {
        const result: any[] = [];
        for (const [shape, g] of [['old', old], ['new', graph]] as const) {
          const dir = join(ctx.universeRoot, `${scenario}-${shape}`); mkdirSync(dir, { recursive: true });
          const log = join(dir, 'times');
          const recipes: Record<string, unknown> = {};
          for (const name of ['heal-tick', 'host-room', 'guardian-host-sanity', 'host-room-list']) {
            const fail = (scenario === 'restore-fails' && name === 'heal-tick') || (scenario === 'room-fails' && name === 'host-room')
              || (scenario === 'sanity-fails' && name === 'guardian-host-sanity') || (scenario === 'list-fails' && name === 'host-room-list');
            const late = scenario === 'list-timeout' && name === 'host-room-list';
            const duration = name === 'guardian-host-sanity' || name === 'host-room-list' ? (late ? 3 : 0.35) : 0.08;
            recipes[name] = { command: `echo '${name} start '$(bun -e 'console.log(Date.now())') >> '${log}'; sleep ${duration}; echo '${name} end '$(bun -e 'console.log(Date.now())') >> '${log}'; echo '{"outcome":"${fail ? 'fail' : 'ok'}","value":"${name}"}'`, timeout_ms: late ? 600 : 10000 };
          }
          writeFileSync(join(dir, 'graph.yaml'), stringify(g));
          writeFileSync(join(dir, 'recipes.yaml'), JSON.stringify(recipes));
          const run = await runGraph(join(dir, 'graph.yaml'), { deps: { root: join(dir, 'state') }, quiet: true });
          const lines = readFileSync(log, 'utf8').trim().split('\n').map(x => x.split(' '));
          const times: Record<string, Record<string, number>> = {};
          for (const [name, phase, at] of lines) {
            if (!at || !/^\d+$/.test(at)) return simWorldFailure(`non-numeric clock value: ${at}`);
            (times[name!] ??= {})[phase!] = Number(at);
          }
          const branch = run.fanOuts?.[`${roomEdge.from}:ok`]?.branches ?? {};
          result.push({ status: run.status, nodes: run.nodes.map(n => [n.nodeId, n.output]), branch, times });
        }
        const [before, after] = result;
        const status = ['ok', 'list-timeout', 'list-fails'].includes(scenario) ? 'done' : 'failed';
        if (before.status !== status || after.status !== status) return simWorldFailure(`status ${scenario}: ${JSON.stringify(result)}`);
        const outputs = (r: any) => Object.fromEntries([...r.nodes.filter(([id]: string[]) => ['restore', 'room', 'sanity', 'sanity-after-room-failed', 'room-list'].includes(id)).map(([id, value]: [string, unknown]) => [id, value ?? null]),
          ...Object.entries(r.branch).map(([id, b]: [string, any]) => [id, b.output ?? null])]);
        const a = outputs(before), b = outputs(after);
        if (scenario === 'sanity-fails') {
          if ('room-list' in a || !('room-list' in b)) return simWorldFailure('sanity failure did not read only the new list');
          delete b['room-list'];
        }
        if (JSON.stringify(Object.entries(a).sort()) !== JSON.stringify(Object.entries(b).sort()))
          return simWorldFailure(`outputs differ ${scenario}: ${JSON.stringify({ a, b })}`);
        if (['ok', 'list-timeout', 'list-fails', 'sanity-fails'].includes(scenario)) {
          const t = after.times;
          if (!t['guardian-host-sanity']?.start || !t['host-room-list']?.start || t['host-room']?.end > Math.min(t['guardian-host-sanity'].start, t['host-room-list'].start)
            || t['guardian-host-sanity'].start >= (t['host-room-list'].end ?? Infinity) || t['host-room-list'].start >= t['guardian-host-sanity'].end)
            return simWorldFailure(`no overlap or room ran beside a branch: ${JSON.stringify(t)}`);
        } else if (after.times['host-room-list'] || (scenario === 'restore-fails' && after.times['host-room'])) return simWorldFailure(`unexpected node: ${JSON.stringify(after.times)}`);
        if (after.times['host-room'] && (after.times['heal-tick'].end > after.times['host-room'].start
          || ['guardian-host-sanity', 'host-room-list'].some(name => after.times[name] && after.times[name].start < after.times['host-room'].end)))
          return simWorldFailure('another command ran beside room');
        if (scenario === 'ok') {
          const duration = (r: any, name: string) => r.times[name].end - r.times[name].start;
          const prefix = (r: any) => duration(r, 'heal-tick') + duration(r, 'host-room');
          const beforeMs = prefix(before) + duration(before, 'guardian-host-sanity') + duration(before, 'host-room-list');
          const afterMs = prefix(after) + Math.max(duration(after, 'guardian-host-sanity'), duration(after, 'host-room-list'));
          if (afterMs >= beforeMs) return simWorldFailure(`critical path did not shrink: ${beforeMs} -> ${afterMs} ms`);
          console.log(`GSWN-01 longest command path before=${beforeMs}ms after=${afterMs}ms`);
          ctx.recorder.event('heal.longest-path', { beforeMs, afterMs, unit: 'ms', method: 'sum command durations on longest dependency path' });
        }
        evidence.push({ scenario, before, after });
      }
      ctx.recorder.event('heal.parallel', { evidence });
      await stageMeterCases(ctx);
      return { ok: true };
    } catch (e) { return simWorldFailure(e instanceof Error ? e.stack ?? e.message : String(e)); }
  },
}];
