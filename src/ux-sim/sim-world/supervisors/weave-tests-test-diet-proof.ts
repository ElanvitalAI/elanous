// ELAN-ASK-RUN-2C9A6CB5-2296-494B-8BED-6C9C91059466-3 — test-diet lib and main-failures tests pass on Weave and old graphs
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { runGraph } from '../../../graph-runner/runner.js';
import { weaveFromOldForm } from '../../../graph-v2/from-old-form.js';
import { graphDocument, isWeave, oldFormText, readGraphFile } from '../../../graph-v2/graph-document.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type GraphShape = {
  entry_node: string;
  nodes: Array<{ node_id: string; recipe?: string }>;
  edges: Array<{ from: string; map: Record<string, string> }>;
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WEAVE-TESTS-TEST-DIET-PROOF',
    title: 'test-diet lib and main-failures tests pass on Weave and old graphs',
    async run(ctx) {
      const repo = join(import.meta.dir, '../../../..');
      const nightlyPath = join(repo, 'graphs/test-diet/nightly-audit.yaml');
      const dietPath = join(repo, 'graphs/test-diet/test-diet.yaml');

      const nightlyRaw = readFileSync(nightlyPath, 'utf8');
      const nightlyWeave = isWeave(parseYaml(nightlyRaw)) ? nightlyRaw : weaveFromOldForm(nightlyRaw).text;
      const nightlyOld = oldFormText(nightlyRaw, nightlyPath);

      const dietRaw = readFileSync(dietPath, 'utf8');
      const dietWeave = isWeave(parseYaml(dietRaw)) ? dietRaw : weaveFromOldForm(dietRaw).text;
      const dietOld = oldFormText(dietRaw, dietPath);

      for (const [label, doc] of [
        ['nightly:disk', readGraphFile(nightlyPath)],
        ['nightly:old', graphDocument(nightlyOld, nightlyPath, { justToShow: true })],
        ['nightly:weave', graphDocument(nightlyWeave, nightlyPath, { justToShow: true })],
      ] as Array<[string, GraphShape]>) {
        const nodes = new Map(doc.nodes.map((n) => [n.node_id, n]));
        const edges = new Map(doc.edges.map((e) => [e.from, e.map]));
        if (doc.entry_node !== 'audit') return simWorldFailure(`${label}: entry_node=${doc.entry_node}`, 'unexpected nightly entry_node');
        if (nodes.get('audit')?.recipe !== 'cmd:audit') return simWorldFailure(`${label}: missing cmd:audit`, 'missing cmd:audit');
        if (nodes.get('record')?.recipe !== 'cmd:record') return simWorldFailure(`${label}: missing cmd:record`, 'missing cmd:record');
        const map = edges.get('audit');
        if (map?.ok !== 'record' || map?.fail !== 'record' || map?.error !== 'record') {
          return simWorldFailure(`${label}: audit edges=${JSON.stringify(map)}`, 'unexpected nightly audit edges');
        }
      }

      for (const [label, doc] of [
        ['test-diet:disk', readGraphFile(dietPath)],
        ['test-diet:old', graphDocument(dietOld, dietPath, { justToShow: true })],
        ['test-diet:weave', graphDocument(dietWeave, dietPath, { justToShow: true })],
      ] as Array<[string, GraphShape]>) {
        const nodes = new Map(doc.nodes.map((n) => [n.node_id, n]));
        const edges = new Map(doc.edges.map((e) => [e.from, e.map]));
        if (doc.entry_node !== 'pick') return simWorldFailure(`${label}: entry_node=${doc.entry_node}`, 'unexpected test-diet entry_node');
        if (nodes.get('main-failures')?.recipe !== 'cmd:main-failures') {
          return simWorldFailure(`${label}: missing cmd:main-failures`, 'missing cmd:main-failures');
        }
        if (edges.get('record')?.ok !== 'main-failures') {
          return simWorldFailure(`${label}: record.ok=${edges.get('record')?.ok}`, 'unexpected test-diet record edge');
        }
      }

      const nightlyRun = await runGraph(nightlyPath, {
        deps: { root: ctx.universeRoot, runBash: async (command) => ({ exitCode: 0, stderr: '', stdout: JSON.stringify({ outcome: 'ok', summary: command }) + '\n' }) },
      });
      if (nightlyRun.status !== 'done' || nightlyRun.path.join(',') !== 'audit,record,done') {
        return simWorldFailure(`nightlyRun: status=${nightlyRun.status} path=${nightlyRun.path.join(',')}`, 'unexpected nightly run');
      }

      const dietRun = await runGraph(dietPath, {
        deps: { root: ctx.universeRoot, runBash: async (command) => ({ exitCode: 0, stderr: '', stdout: JSON.stringify({ outcome: 'ok', summary: command }) + '\n' }) },
      });
      if (dietRun.status !== 'done' || dietRun.path.join(',') !== 'pick,measure,record,main-failures,done') {
        return simWorldFailure(`dietRun: status=${dietRun.status} path=${dietRun.path.join(',')}`, 'unexpected test-diet run');
      }

      ctx.recorder.event('verified', {
        nightlyForms: 3,
        dietForms: 3,
        nightlyPath: nightlyRun.path,
        dietPath: dietRun.path,
      });
      return { ok: true };
    },
  },
];
