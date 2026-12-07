// Drive the live mission publisher through the daemon's Work handlers and the Work tab's API client.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { artifactFileUrl, workApi, type WorkFetcher } from '../../../../apps/pwa/src/lib/work-canvas.js';
import { missionEmit, stageFeed } from '../../../kit/elan-organ/mission-folder.js';
import { createArtifactsLedger } from '../../../work-canvas/artifacts-ledger.js';
import type { OrganEvent } from '../../../work-canvas/organ-event.js';
import { createOrganEventStore } from '../../../work-canvas/organ-event-store.js';
import { handleWorkCanvas } from '../../../work-canvas/work-canvas-api.js';
import { workCanvasPolicy } from '../../../work-canvas/work-policy.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-WORK-TAB-ORGAN-EMPTY',
  title: 'Work shows the organ’s Kanban and artifact shelf after the run',
  async run(ctx) {
    const organ = 'project-brief';
    const node = 'draft-brief';
    const title = 'Project brief';
    const contents = '# Project brief\n';
    const at = '2026-12-07T00:00:00.000Z';
    const folder = join(ctx.universeRoot, 'project');
    const source = join(ctx.universeRoot, 'brief.md');
    writeFileSync(source, contents);

    const root = join(ctx.universeRoot, 'daemon');
    const policy = workCanvasPolicy();
    const ledger = createArtifactsLedger(join(root, 'artifacts'), policy);
    const store = createOrganEventStore({ dir: join(root, 'organs'), policy, ledger });
    const request = async (path: string, init?: RequestInit): Promise<Response> => {
      const response = await handleWorkCanvas(new Request(new URL(path, 'http://sim.invalid'), init), {
        store, ledger, policy, graphRunsDir: join(root, 'graph-runs'), authorize: () => true,
      });
      if (!response?.ok) throw new Error(`${path}: ${response?.status ?? 'unhandled'}`);
      return response;
    };
    const client: WorkFetcher = {
      async fetchJson<T>(path: string, init?: RequestInit): Promise<T> {
        return (await request(path, init)).json() as Promise<T>;
      },
    };
    const feed = stageFeed(organ, { root: folder, project: organ }, {
      post: async (id, body) => (await request(`/v1/organs/${encodeURIComponent(id)}/events`, {
        method: 'POST',
        body: JSON.stringify(body),
      })).ok,
    });
    const mission = missionEmit<OrganEvent>(() => {}, {
      folder, feed, checks: [],
      runCheck: async () => { throw new Error('This mission has no checks'); },
    });
    let seq = 0;
    const emit = (type: string, fields: Partial<OrganEvent> = {}) =>
      mission.emit({ ...fields, v: 1, seq: ++seq, at, organ, gen: 1, type });

    emit('goal.received', { goal: title });
    emit('organ.formed', { title, nodes: [{ id: node, label: 'Draft the brief' }] });
    emit('node.started', { node });
    const runningFeed = await feed.flush();
    const running = (await workApi.organs(client)).organs[0];
    const during = running ? (await workApi.board(client, running.organ)).board : null;
    const doing = during?.columns.find(column => column.id === 'doing')?.cards.map(card => card.node);
    ctx.recorder.event('work.organ.running', { running, doing, feed: runningFeed });
    if (running?.organ !== organ || running.dissolved || !doing?.includes(node) || runningFeed.backlog) {
      return { ok: false, diff: 'Work did not discover the active run and its Doing card' };
    }

    emit('artifact.produced', { node, artifact: { id: 'brief', kind: 'doc', title, url: source } });
    emit('node.done', { node });
    emit('organ.dissolved');
    await mission.settle();
    // Opening Work without a link after the run selects the latest organ.
    const finished = (await workApi.organs(client)).organs[0];
    if (finished?.organ !== organ || !finished.dissolved) {
      return { ok: false, diff: 'Work did not select the completed run' };
    }
    const [{ board }, { artifacts }] = await Promise.all([
      workApi.board(client, finished.organ),
      workApi.artifacts(client, { organ: finished.organ }),
    ]);
    const done = board.columns.find(column => column.id === 'done')?.cards.find(card => card.node === node);
    const artifact = artifacts.find(item => item.ref === 'brief');
    ctx.recorder.event('work.organ.finished', { organ: finished.organ, progress: board.progress, done, artifact });
    if (board.organ !== organ || !board.dissolved || !done?.artifacts.includes('brief') ||
        artifact?.organ !== organ || artifact.node !== node || artifact.title !== title || !artifact.hasFile) {
      return { ok: false, diff: 'The completed card and its artifact did not appear together in Work' };
    }
    if (await (await request(artifactFileUrl(artifact.id))).text() !== contents) {
      return { ok: false, diff: 'The artifact did not open with the published contents' };
    }
    return { ok: true };
  },
}];
