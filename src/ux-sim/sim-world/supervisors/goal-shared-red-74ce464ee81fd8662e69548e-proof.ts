import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { releaseNotesFake } from '../../../../scripts/release-loop/sim-notes-device.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-74CE464EE81FD8662E69548E-PROOF',
  title: 'Release notes self-healing graph',
  async run(ctx) {
    const graph = join(process.cwd(), 'graphs/release/release-loop.yaml');
    for (const first of ['ok', 'fail'] as const) {
      const root = join(ctx.universeRoot, first);
      mkdirSync(root, { recursive: true });
      const state = await runGraph(graph, {
        quiet: true,
        input: { version: '9.9.9', previousVersion: '0.2.3', cutSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', candidatePath: 'fixture:release-graph', graphCutover: 'audit', graphCutoverEvidenceId: 'test-hard-rehearsal-and-shadow' },
        deps: { root, runBash: releaseNotesFake(first) },
      });
      const i = state.path.indexOf('notes-check');
      const expected = first === 'ok' ? ['notes-check', 'auto-approve', 'publish'] : ['notes-check', 'notes-repair', 'notes-recheck', 'auto-approve', 'publish'];
      const actual = state.path.slice(i, i + expected.length);
      ctx.recorder.event('notes-route', { first, status: state.status, actual });
      if (state.status !== 'done' || JSON.stringify(actual) !== JSON.stringify(expected)) return simWorldFailure(`notes route ${first}: ${state.status} ${JSON.stringify(actual)} path=${JSON.stringify(state.path)} nodes=${JSON.stringify(state.nodes.slice(-3))}`, 'notes route');
      const prepare = state.path.indexOf('prepare');
      const feed = state.path.indexOf('desktop-feed-release');
      const mainBeforeNotes = state.path.slice(prepare, prepare + 3);
      const mainAfterPublish = state.path.slice(feed, feed + 3);
      ctx.recorder.event('main-route', { first, mainBeforeNotes, mainAfterPublish });
      if (JSON.stringify(mainBeforeNotes) !== JSON.stringify(['prepare', 'packed-service', 'upgrade']) || JSON.stringify(mainAfterPublish) !== JSON.stringify(['desktop-feed-release', 'release-outside-update-check', 'traffic-verify-complete'])) return simWorldFailure(`main route ${first}: ${JSON.stringify({ mainBeforeNotes, mainAfterPublish })}`, 'main route');
    }
    // The named regression itself is part of the contract, including its independent full-path literal.
    const check = spawnSync(process.execPath, ['test', 'scripts/release-loop/release-loop-graph.test.ts', 'scripts/release-loop/release-loop-graph-publish.test.ts', '-t', '기존 notes-check 성공 경로도 보존한다'], { cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
    if (check.status !== 0) return simWorldFailure(`named regression failed: ${check.stderr.slice(-1000)}`, 'named regression failed');
    return { ok: true };
  },
}];
