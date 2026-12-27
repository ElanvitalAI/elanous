// Partial: a real Union weave writes member movements to its own run ledger, consumed by the stage.
import { stringify } from 'yaml';
import { captainWeaveStage } from '../supervisors/union-pattern-teammates.js';
import { renderPwa, type RenderedPage } from '../desktop/overview-render.js';
import { startShippedUnion } from '../../../kit/union-spec/weave.js';
import { parseUnionSpec, loadUnionPolicy } from '../../../kit/union-spec/schema.js';
import { loadBodyPickPolicy, type BodyManifestRow } from '../../../worker/body-picker.js';
import { readGraphRunEvents, graphRunEventLedgerPath } from '../../../graph-runner/graph-run-event-ledger.js';
import { graphRunFeedLedger } from '../../../nexus/api/graph-run-feed.js';
import { overlayLedgerFromFeed } from '../../../../apps/pwa/src/components/workflows/run-feed.js';
import { elanStagePolicy } from '../../../work-canvas/elan-stage-policy.js';
import { workCanvasPolicy } from '../../../work-canvas/work-policy.js';
import { foldStage, reduceStage } from '../../../work-canvas/elan-stage.js';
import type { UnionLaunchPort } from '../../../kit/union-spec/map-reduce.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-STAGE-ON-WEAVE', title: 'Union stage from the weave run ledger',
  async run(ctx) {
    const policy = elanStagePolicy(workCanvasPolicy());
    const old = foldStage([{ seq: 10, organ: 'old', gen: 1, type: 'organ.formed', depts: { captain: { elan: 'old-cap' } } }], policy);
    const next = reduceStage(old, { seq: 1, organ: 'new', gen: 1, type: 'organ.formed', depts: { captain: { elan: 'new-cap' } } }, policy);
    if (next.organ !== 'new' || next.lastSeq !== 1 || next.captain !== 'new-cap') return simWorldFailure('new organ first event discarded', 'expected new organ sequence 1 and new-cap');

    const spec = parseUnionSpec(stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'proof' }, spec: {
      goal: 'Read', bodies: { reader: { needs: { verbs: ['research'], level: 'L1' } } },
      topology: { pattern: 'map-reduce', map: { body: 'reader', over: { items: ['a', 'b'] }, shardSize: 1 }, reduce: { strategy: 'concat' } }, failure: { retry: 0 },
    } }));
    if (Array.isArray(spec)) return simWorldFailure('union invalid', JSON.stringify(spec));
    const manifest: BodyManifestRow[] = [{ body: 'synthetic', rank: 0, memoryMb: null, measured: [], operations: [], capability: {
      verbs: ['research'], levels: Object.values(loadUnionPolicy().levels), maxRuntimeMs: Number.MAX_SAFE_INTEGER, idleTimeoutMs: null,
      checkpoint: true, resume: true, relay: true, brains: ['synthetic'], paths: [],
      hosts: [{ host: 'synthetic', os: process.platform, spot: false, available: true, brains: ['synthetic'], tools: [], expiresAt: Number.MAX_SAFE_INTEGER }],
    } }];
    const root = `${ctx.universeRoot}/union`;
    let settleFirst: ((answer: { ok: boolean; output: string }) => void) | undefined;
    let settleSecond: ((answer: { ok: boolean; output: string }) => void) | undefined;
    let ready: (() => void) | undefined;
    const started = new Promise<void>(resolve => { ready = resolve; });
    const port: UnionLaunchPort = { manifest: () => manifest, policy: loadBodyPickPolicy(), ledger: () => [], now: () => 0,
      picked() {}, launch(_pick, env) {
        return new Promise(resolve => {
          if (env.taskId === 'proof:s1#1') settleFirst = resolve;
          if (env.taskId === 'proof:s2#1') settleSecond = resolve;
          if (settleFirst && settleSecond) ready?.();
        });
      }, async release() {} };
    const running = startShippedUnion(spec, root, port);
    // The fake device's second launch gives us the actual run identity via the ledger path.
    await started;
    const { readdirSync } = await import('node:fs');
    const graphId = 'union-map-reduce';
    const runFile = readdirSync(`${root}/graph-runs/${graphId}`).find(name => name.endsWith('.events.jsonl'));
    if (!runFile) return simWorldFailure('run ledger missing', 'expected a durable live ledger');
    const runId = runFile.slice(0, -'.events.jsonl'.length);
    const { readGraphRun } = await import('../../../graph-runner/runner.js');
    const snapshot = () => {
      const run = readGraphRun(graphId, runId, root);
      const events = readGraphRunEvents(graphRunEventLedgerPath(root, graphId, runId));
      return overlayLedgerFromFeed(graphRunFeedLedger(run, events), {}, policy).organs?.run;
    };
    const early = snapshot();
    settleFirst!({ ok: true, output: 'answer' });
    settleSecond!({ ok: true, output: 'answer' });
    await running;
    const late = snapshot();
    ctx.recorder.event('stage.union', { early: early?.order, late: late?.order, statuses: late?.order.map(id => late.tiles[id]?.status) });
    if (!early || early.order.join(',') !== 'proof:s1#1,proof:s2#1' || early.order.some(id => early.tiles[id]?.status !== 'running'))
      return simWorldFailure('live union not drawn from run ledger', 'expected two running union members');
    if (!late || late.phase !== 'bloomed' || late.captain !== null || late.order.join(',') !== 'proof:s1#1,proof:s2#1' ||
        late.order.some(id => late.tiles[id]?.status !== 'done')) return simWorldFailure('union not drawn from run ledger', 'expected two completed union members');
    const earlyThenTail = foldStage((graphRunFeedLedger(readGraphRun(graphId, runId, root), readGraphRunEvents(graphRunEventLedgerPath(root, graphId, runId))).stageLines.run ?? []).filter(l => typeof l.seq === 'number' && l.seq > early.lastSeq), policy, early);
    if (JSON.stringify(earlyThenTail) !== JSON.stringify(late)) return simWorldFailure('late stage differs', 'expected incremental and replayed stage to match');
    const fleet = await captainWeaveStage(`${ctx.universeRoot}/captain-fleet`);
    ctx.recorder.event('stage.captain-fleet', { ok: fleet.result.ok, captain: fleet.stage?.captain, order: fleet.stage?.order });
    if (!fleet.result.ok || !fleet.stage || fleet.stage.captain !== 'team:captain' || fleet.stage.order.length !== 7 ||
        fleet.stage.tiles['team:captain']?.status !== 'done' || fleet.stage.tiles['team:make-1']?.status !== 'done' ||
        fleet.stage.tiles['team:verify-1']?.status !== 'done')
      return simWorldFailure('captain fleet not drawn from weave ledger', JSON.stringify({ result: fleet.result, order: fleet.stage?.order, captain: fleet.stage?.captain }));
    const fleetLines = fleet.lines;
    const cut = fleetLines.findIndex(line => line.type === 'node.started' && line.elan === 'team:make-1');
    if (cut < 0) return simWorldFailure('captain fleet live cut missing', 'expected make member start');
    const fleetEarly = foldStage(fleetLines.slice(0, cut + 1), policy);
    const fleetContinued = foldStage(fleetLines.slice(cut + 1), policy, fleetEarly);
    if (fleetEarly.tiles['team:make-1']?.status !== 'running' || JSON.stringify(fleetContinued) !== JSON.stringify(fleet.stage))
      return simWorldFailure('captain fleet late stage differs', 'expected the same picture after incremental and full replay');
    const failedFleet = await captainWeaveStage(`${ctx.universeRoot}/failed-captain-fleet`, true);
    if (failedFleet.result.ok || failedFleet.stage?.tiles['team:captain']?.status !== 'failed' ||
        !failedFleet.stage.order.some(id => id !== 'team:captain' && failedFleet.stage!.tiles[id]?.status === 'failed'))
      return simWorldFailure('failed fleet shown as successful', JSON.stringify({ result: failedFleet.result, order: failedFleet.stage?.order }));
    // Render the actual ledger-derived states, rather than treating a folded state as a picture.
    const picture = async (state: typeof late) => {
      const globals = globalThis as Record<string, unknown>;
      const savedAct = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
      let page: RenderedPage | undefined;
      try {
        page = await renderPwa('../../../../apps/pwa/src/components/chat/ElanStage.tsx', 'ElanStage',
          () => ({}), { project: null, replay: { state, policy } });
        return {
          stages: page.doc.querySelectorAll('[data-elanous-elan-stage]').length,
          tiles: [...page.doc.querySelectorAll('[data-elanous-stage-tile]')].map(tile => ({
            id: tile.getAttribute('data-elanous-stage-tile'),
            status: tile.getAttribute('data-status'),
            captain: tile.hasAttribute('data-captain'),
          })),
        };
      } finally {
        try { await page?.close(); } finally {
          if (savedAct) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', savedAct);
          else delete globals.IS_REACT_ACT_ENVIRONMENT;
        }
      }
    };
    const expectedUnion = {
      stages: 1,
      tiles: [
        { id: 'proof:s1#1', status: 'done', captain: false },
        { id: 'proof:s2#1', status: 'done', captain: false },
      ],
    };
    const unionLatePicture = await picture(late);
    if (JSON.stringify(unionLatePicture) !== JSON.stringify(expectedUnion))
      return simWorldFailure(`union picture: expected ${JSON.stringify(expectedUnion)}, observed ${JSON.stringify(unionLatePicture)}`);
    const unionContinuedPicture = await picture(earlyThenTail);
    if (JSON.stringify(unionContinuedPicture) !== JSON.stringify(expectedUnion))
      return simWorldFailure(`continued union picture: expected ${JSON.stringify(expectedUnion)}, observed ${JSON.stringify(unionContinuedPicture)}`);

    const fleetPicture = await picture(fleet.stage);
    const fleetVisible = {
      stages: fleetPicture.stages,
      count: fleetPicture.tiles.length,
      captain: fleetPicture.tiles.find(tile => tile.id === 'team:captain'),
      make: fleetPicture.tiles.find(tile => tile.id === 'team:make-1'),
      verify: fleetPicture.tiles.find(tile => tile.id === 'team:verify-1'),
    };
    const expectedFleet = {
      stages: 1, count: 7,
      captain: { id: 'team:captain', status: 'done', captain: true },
      make: { id: 'team:make-1', status: 'done', captain: false },
      verify: { id: 'team:verify-1', status: 'done', captain: false },
    };
    if (JSON.stringify(fleetVisible) !== JSON.stringify(expectedFleet))
      return simWorldFailure(`captain fleet picture: expected ${JSON.stringify(expectedFleet)}, observed ${JSON.stringify(fleetVisible)}`);
    return { ok: true };
  },
}];
