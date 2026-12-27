// ELAN-ASK-RUN-2C9A6CB5-2296-494B-8BED-6C9C91059466-2 — intake-news and intake-social tests pass on Weave and old graphs
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { weaveFromOldForm } from '../../../graph-v2/from-old-form.js';
import { graphDocument, isWeave, readGraphFile } from '../../../graph-v2/graph-document.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

interface DailyGraphShape {
  loop?: { trigger?: { cron?: string } };
  nodes?: Array<{ node_id: string; recipe?: string }>;
  edges?: Array<{ from: string; map?: Record<string, string> }>;
}

const REPO_ROOT = join(import.meta.dir, '../../../..');

function verifyDailyGraphShape(label: string, graph: DailyGraphShape, failures: string[]): void {
  const check = (name: string, expected: unknown, actual: unknown) => {
    try {
      assert.deepEqual(actual, expected);
    } catch {
      failures.push(`${label} ${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}.`);
    }
  };
  const recipesByNode = new Map((graph.nodes ?? []).map((node) => [node.node_id, node.recipe]));
  const edgesByFrom = new Map((graph.edges ?? []).map((edge) => [edge.from, edge.map]));
  check('cron', '0 8 * * *', graph.loop?.trigger?.cron);
  check('news recipe', 'cmd:intake-news', recipesByNode.get('news'));
  check('social recipe', 'cmd:intake-social', recipesByNode.get('social'));
  check('registered-sources recipe', 'cmd:intake-source-run-due', recipesByNode.get('registered-sources'));
  check('trend edge', { ok: 'news', fail: 'news' }, edgesByFrom.get('trend'));
  check('news edge', { ok: 'social', fail: 'social' }, edgesByFrom.get('news'));
  check('social edge', { ok: 'registered-sources', fail: 'registered-sources' }, edgesByFrom.get('social'));
  check('registered-sources edge', { ok: 'ingest', fail: 'ingest' }, edgesByFrom.get('registered-sources'));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WEAVE-TESTS-INTAKE-PROOF',
    title: 'intake-news and intake-social tests pass on Weave and old graphs',
    async run(ctx) {
      const failures: string[] = [];
      const dailyPath = join(REPO_ROOT, 'graphs/intake/intake-daily.yaml');
      const rawSource = readFileSync(dailyPath, 'utf8');
      const oldOrDiskGraph = readGraphFile(dailyPath) as DailyGraphShape;
      const converted = weaveFromOldForm(rawSource);
      if (converted.notCarried.length !== 0) {
        failures.push(`weaveFromOldForm notCarried: expected 0, observed ${converted.notCarried.length}.`);
      }
      if (!isWeave(parseYaml(converted.text))) {
        failures.push('weaveFromOldForm output is not apiVersion elanous.dev/graph/v2.');
      }
      const weaveGraph = graphDocument(converted.text, dailyPath, { justToShow: true }) as DailyGraphShape;

      verifyDailyGraphShape('E1(disk)', oldOrDiskGraph, failures);
      verifyDailyGraphShape('C1(weave)', weaveGraph, failures);

      const testRun = spawnSync(
        process.execPath,
        ['test', 'scripts/intake-news.test.ts', 'scripts/intake-social.test.ts'],
        {
          cwd: REPO_ROOT,
          env: { ...process.env, TMPDIR: ctx.universeRoot },
          encoding: 'utf8',
          timeout: 60_000,
        },
      );
      const output = `${testRun.stdout ?? ''}\n${testRun.stderr ?? ''}`;
      if (testRun.status !== 0) {
        failures.push(`U1 focused bun test status: expected 0, observed ${testRun.status}: ${output.slice(-400)}`);
      }
      if (!output.includes('19 pass') || !output.includes('0 fail')) {
        failures.push(`U1 focused bun test counts: expected "19 pass" and "0 fail", observed: ${output.slice(-400)}`);
      }

      ctx.recorder.event('weave-tests-intake-proof', {
        status: testRun.status,
        notCarried: converted.notCarried.length,
        failures: failures.length,
      });

      if (failures.length) {
        return simWorldFailure(failures.join('\u2028'), 'intake-news and intake-social graph-reading proof failed');
      }
      return { ok: true };
    },
  },
];
