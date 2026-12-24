import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { readGraphRun, runGraph } from './runner.js';
import { lowerGraphV2 } from '../graph-v2/lower.js';
import { graphRunFeedLedger } from '../nexus/api/graph-run-feed.js';
import { overlayLedgerFromFeed } from '../../apps/pwa/src/components/workflows/run-feed.js';
import { loadGraphPublishPolicy, publishGraphVersion } from './graph-publish.js';

const shipped = resolve('graphs/weave-words-and-our-recipes/graph.yaml');
const source = readFileSync(shipped, 'utf8');
const roots: string[] = [];
const scratch = (parent = process.cwd()) => { const dir = mkdtempSync(join(parent, 'weave-words-')); roots.push(dir); return dir; };
afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }); });

test('shipped graph runs a built-in handler and its declared command', async () => {
  const root = scratch();
  const result = await runGraph(shipped, { input: { syntheticLock: { occupied: false } }, deps: { root } });
  expect(result.status).toBe('done');
  expect(JSON.parse(String(result.nodes.find(n => n.nodeId === 'handler')?.output ?? '{}')).outcome).toBe('done');
  expect(result.nodes.find(n => n.nodeId === 'command')?.output).toContain('weave-command-ran');
});

test('saved member graph reports ignored words through the run ledger and feed', async () => {
  const root = scratch();
  const file = join(root, 'member.yaml');
  const member = `apiVersion: elanous.dev/graph/v2\ngraph: { id: old-member, version: 1.0.0, layer: flow, purpose: old }\nentry: lock\nnodes:\n  - id: lock\n    type: kit:trigger-lock\n    mystery: ignored\n    with: { trigger: member, home: '${root}', releaseImmediately: true }\nedges:\n  - { from: lock, on: acquired, to: done }\nterminal: [done]\n`;
  writeFileSync(file, member);
  expect(lowerGraphV2(member).errors.some(issue => issue.path.endsWith('/mystery'))).toBe(true);
  const run = await runGraph(file, { deps: { root } });
  expect(run.status).toBe('done');
  const persisted = readGraphRun(run.graphId, run.runId, root);
  expect(persisted.graphWarnings?.[0]?.message).toContain('word ignored');
  const feed = graphRunFeedLedger(persisted, []);
  expect(feed).toBeDefined();
  expect(overlayLedgerFromFeed(feed!, {}, null).graphWarnings?.[0]?.path).toEndWith('/mystery');
  writeFileSync(file, member.replace('    mystery: ignored', '    recipe: handler:kit-trigger-lock-simulation'));
  await expect(runGraph(file, { deps: { root } })).rejects.toThrow('only allowed in verified shipped graphs');
});

test('publish refuses recipes and unknown words even without the optional clean-lowering policy', () => {
  const root = scratch();
  const file = join(root, 'graph.yaml');
  const policy = { ...loadGraphPublishPolicy(), requireLoweringClean: false };
  writeFileSync(file, source);
  const recipes = publishGraphVersion({ graphFile: file, root, policy });
  expect(recipes.ok).toBe(false);
  if (!recipes.ok) expect(recipes.detail).toContain('only allowed in verified shipped graphs');
  writeFileSync(file, source.replace(/    recipe:.*\n/g, '').replace('    type: agent', '    type: agent\n    mystery: true'));
  const unknown = publishGraphVersion({ graphFile: file, root, policy });
  expect(unknown.ok).toBe(false);
  if (!unknown.ok) expect(unknown.detail).toContain('unknown word');
});

test('copied graph, escaping symlink and changed source do not execute recipes', async () => {
  const root = scratch();
  const copy = join(root, 'graph.yaml');
  writeFileSync(copy, source);
  const linkDir = scratch(dirname(shipped));
  const link = join(linkDir, 'graph.yaml');
  symlinkSync(copy, link);
  for (const [path, graphSource] of [[copy, undefined], [link, undefined], [shipped, source + '\n# changed\n']] as const) {
    await expect(runGraph(path, { graphSource, deps: { root } })).rejects.toThrow('only allowed in verified shipped graphs');
  }
});
