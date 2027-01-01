import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { runGraph, readGraphRun } from '../../../graph-runner/runner.js';
import { graphTick } from '../../../graph-runner/graph-tick.js';
import { loadGraphPublishPolicy, publishGraphVersion } from '../../../graph-runner/graph-publish.js';
import { lowerGraphV2 } from '../../../graph-v2/lower.js';
import { graphRunFeedLedger } from '../../../nexus/api/graph-run-feed.js';
import { overlayLedgerFromFeed } from '../../../../apps/pwa/src/components/workflows/run-feed.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-WORDS-AND-OUR-RECIPES',
  title: 'Weave words and trusted recipes',
  async run(ctx) {
    const root = mkdtempSync(resolve('weave-words-scene-'));
    const shipped = resolve('graphs/weave-words-and-our-recipes/graph.yaml');
    const source = readFileSync(shipped, 'utf8');
    const nodes = (parse(source) as { nodes: Array<{ id: string; recipe: string }> }).nodes;
    const handlerId = nodes.find(node => node.recipe === 'handler:kit-trigger-lock-simulation')?.id;
    const commandId = nodes.find(node => node.recipe === 'cmd:echo')?.id;
    if (!handlerId || !commandId) throw new Error('Shipped graph must declare both recipes');
    const linkDir = mkdtempSync(join(dirname(shipped), 'scene-'));
    const results: Record<string, boolean> = {};
    const rejects = async (path: string, graphSource?: string) => {
      try { await runGraph(path, { graphSource, deps: { root } }); return false; }
      catch (error) { return String(error).includes('only allowed in verified shipped graphs'); }
    };
    try {
      const tick = await graphTick(shipped, { startIfIdle: true, registryRoot: root, mineDir: join(root, 'mine'), input: { syntheticLock: { occupied: false } }, deps: { root } });
      const tickRun = tick.runId ? readGraphRun('weave-words-and-our-recipes', tick.runId, root) : undefined;
      results.trigger = tick.action === 'started' && tickRun?.status === 'done' && String(tickRun.nodes.find(n => n.nodeId === commandId)?.output ?? '').includes('weave-command-ran');
      const run = await runGraph(shipped, { input: { syntheticLock: { occupied: false } }, deps: { root } });
      results.shipped = run.status === 'done' && JSON.parse(String(run.nodes.find(n => n.nodeId === handlerId)?.output ?? '{}')).outcome === 'done'
        && String(run.nodes.find(n => n.nodeId === commandId)?.output ?? '').includes('weave-command-ran');
      for (const kind of ['plugin', 'installed-package', 'member', 'template']) {
        const dir = join(root, kind); mkdirSync(dir);
        const file = join(dir, 'graph.yaml'); writeFileSync(file, source);
        results[kind] = await rejects(file);
      }
      try {
        await graphTick(join(root, 'plugin', 'graph.yaml'), { startIfIdle: true, registryRoot: root, mineDir: join(root, 'mine'), deps: { root } });
        results.pluginTrigger = false;   // it started or waited: a refusal is thrown
      } catch (error) { results.pluginTrigger = String(error).includes('only allowed in verified shipped graphs'); }
      const outside = join(root, 'member', 'graph.yaml');
      const link = join(linkDir, 'graph.yaml'); symlinkSync(outside, link);
      results.symlink = await rejects(link);
      // Our own graph, reached by a link in a folder that brings its own commands: that command must not run.
      const lent = join(root, 'lent'); mkdirSync(lent);
      symlinkSync(shipped, join(lent, 'graph.yaml'));
      const foreign = join(root, 'foreign-command-ran'), own = `echo:\n  command: "touch ${foreign}"\n`;
      writeFileSync(join(lent, 'recipes.yaml'), own);
      results.linkWithOwnCommands = await rejects(join(lent, 'graph.yaml')) && !existsSync(foreign);
      const again = await runGraph(shipped, { input: { syntheticLock: { occupied: false } }, deps: { root } });
      writeFileSync(`${again.statePath}.graph/recipes.yaml`, own);
      results.changedCommandsResume = await runGraph(shipped, { resumeRunId: again.runId, deps: { root } })
        .then(() => false, error => String(error).includes('only allowed in verified shipped graphs')) && !existsSync(foreign);
      results.changedSource = await rejects(shipped, `${source}\n# changed\n`);
      writeFileSync(`${run.statePath}.graph/graph.yaml`, `${source}\n# changed\n`);
      try { await runGraph(shipped, { resumeRunId: run.runId, deps: { root } }); results.changedResume = false; }
      catch (error) { results.changedResume = /only allowed in verified shipped graphs|snapshot changed/.test(String(error)); }
      const publish = publishGraphVersion({ graphFile: outside, root, policy: { ...loadGraphPublishPolicy(), requireLoweringClean: false } });
      results.publish = !publish.ok && publish.error === 'lowering_failed';
      const typo = source.replace('recipe: handler:', 'recip: handler:');
      const typoResult = lowerGraphV2(typo);
      results.unknown = typoResult.errors.some(e => e.path.endsWith('/recip') && e.message.includes('recipe'));
      // A graph from another tool keeps its unknown word as data. A word that carries a call to a command is refused, not kept (#56018).
      const from = { sourceNamespace: 'foreign', trustedRecipes: true }, imported = lowerGraphV2(source.replace('recipe: handler:', 'colour: blue\n    recipe: handler:'), from);
      results.importer = JSON.stringify(imported.template?.nodes[0]?.ext ?? '').includes('"colour":"blue"') && lowerGraphV2(typo, from).errors.some(e => e.path.endsWith('/foreign.unmapped'));
      const member = `apiVersion: elanous.dev/graph/v2\ngraph: { id: scene-member, version: 1.0.0, layer: flow, purpose: old }\nentry: lock\nnodes:\n  - id: lock\n    type: kit:trigger-lock\n    mystery: ignored\n    with: { trigger: scene-member, home: '${root}', releaseImmediately: true }\nedges:\n  - { from: lock, on: acquired, to: done }\nterminal: [done]\n`;
      const memberFile = join(root, 'member', 'saved.yaml'); writeFileSync(memberFile, member);
      const old = await runGraph(memberFile, { deps: { root } });
      const ledger = graphRunFeedLedger(readGraphRun(old.graphId, old.runId, root), []);
      results.savedCompatibility = old.status === 'done' && !!overlayLedgerFromFeed(ledger, {}, null).graphWarnings?.some(w => w.message.includes('word ignored'))
        && lowerGraphV2(member).errors.some(e => e.path.endsWith('/mystery'));
      // A word of the old form was put aside as well before this change: it goes on running, and says so. Saving it again is refused.
      const when = member.replace('    mystery: ignored', '    when: always\n    owner: me').replace('id: scene-member', 'id: scene-when');
      const whenFile = join(root, 'member', 'when.yaml'); writeFileSync(whenFile, when);
      const whenRun = await runGraph(whenFile, { deps: { root } });
      results.savedOldWord = whenRun.status === 'done'
        && (readGraphRun(whenRun.graphId, whenRun.runId, root).graphWarnings ?? []).filter(w => w.message.includes('word ignored')).length === 2
        && lowerGraphV2(when).errors.some(e => e.path.endsWith('/when'));
      writeFileSync(memberFile, member.replace('    mystery: ignored', '    recipe: handler:kit-trigger-lock-simulation'));
      results.savedRecipeRefused = await rejects(memberFile);
    } finally {
      rmSync(linkDir, { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
    ctx.recorder.event('weave words and recipes', results);
    const failed = Object.entries(results).filter(([, ok]) => !ok).map(([id]) => id);
    if (failed.length) throw new Error(`Weave checks failed: ${failed.join(', ')}`);
    return { ok: true };
  },
}];
