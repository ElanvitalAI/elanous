// COPILOT-ABSORB ② (대표 12-06 18:1x «코파일럿을 흡수하는 형태로») — sim scene: a REAL conductor run (src/copilot/graph.ts on the
// scripted bodies of copilot-world.ts · goal G3 with one flawed first try) goes through the REAL bridge (src/copilot/organ-bridge.ts
// · copilotOrganSink) into the REAL organ store, and is read back by the REAL Work API (events page · board) and folded by the REAL
// stage reducer (src/work-canvas/elan-stage.ts) — the chat's Elan stage of the run's project, no Copilot screen.
// Done-when: the organ is listed for the run's project (the chat of that project blooms) with the run's folder as its root.
// Done-when: the stage shows the conductor as captain and the bodies it drove as member tiles (Elanous here), the parts as nodes.
// Done-when: the stage's «review» = the done-when checks: one checks sweep per verify round with the checks' own labels — the
//            first round red (the flawed try), the last all green.
// Done-when: every landed file is on the Work shelf · the run's end dissolves the organ · every organ line names its copilot seq.
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadCopilotPolicy } from '../../../copilot/goal.js';
import { newCopilotState, runCopilotGoal } from '../../../copilot/graph.js';
import { COPILOT_CAPTAIN } from '../../../copilot/organ-bridge.js';
import { copilotOrganSink } from '../../../nexus/api/copilot-route.js';
import { createArtifactsLedger } from '../../../work-canvas/artifacts-ledger.js';
import { foldStage, initialStage, type StageLine, type StagePolicy } from '../../../work-canvas/elan-stage.js';
import { createOrganEventStore } from '../../../work-canvas/organ-event-store.js';
import { handleWorkCanvas } from '../../../work-canvas/work-canvas-api.js';
import type { WorkBoard } from '../../../work-canvas/work-board.js';
import { workCanvasPolicy } from '../../../work-canvas/work-policy.js';
import { SIM_GOALS, createSimWorld } from '../copilot/copilot-world.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COPILOT-RUN-AS-ORGAN',
  title: 'A Copilot run is one Elan organ: the project\'s chat stage blooms (conductor = captain · bodies = tiles) · review = the done-when checks',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const root = join(ctx.universeRoot, 'daemon');
    mkdirSync(root, { recursive: true });
    const wpolicy = workCanvasPolicy();
    const ledger = createArtifactsLedger(join(root, 'artifacts'), wpolicy);
    const store = createOrganEventStore({ dir: join(root, 'organs'), policy: wpolicy, ledger });
    const deps = { authorize: () => true, store, ledger, policy: wpolicy, graphRunsDir: join(root, 'graph-runs') };
    const get = async <T>(path: string): Promise<T> => {
      const res = await handleWorkCanvas(new Request(`http://sim${path}`), deps);
      if (!res || res.status !== 200) throw new Error(`GET ${path} → ${res?.status ?? 'unhandled'}`);
      return (await res.json()) as T;
    };

    const policy = loadCopilotPolicy();
    const goal = SIM_GOALS[2]!;
    const world = createSimWorld(join(ctx.universeRoot, 'copilot'), goal, policy, { flaws: { 'G3:p1:elanous': [1] } });
    const run = 'copilot-sim-organ';
    const onEvent = await copilotOrganSink(root, { runId: run, workdir: world.dir, project: 'p-data' }, store);
    let copilotLines = 0;
    const out = await runCopilotGoal({ goal: goal.goal, workdir: world.dir, mode: 'elanous' }, world.ports,
      { stateRoot: join(root, 'state'), runId: run, onEvent: (e) => { copilotLines += 1; onEvent(e); }, state: newCopilotState() });
    check('the run itself ends done', out.terminal, 'done');

    const listed = store.list().find((o) => o.organ === run);
    check('one organ per run, listed for the run\'s project, rooted in its folder, dissolved at the end',
      listed && { project: listed.project, root: listed.root === resolve(world.dir), dissolved: listed.dissolved },
      { project: 'p-data', root: true, dissolved: true });

    const page = await get<{ events: StageLine[] }>(`/v1/organs/${run}/events?after=0`);
    check('every organ line names the copilot line it came from', page.events.every((l) => typeof l.copilotSeq === 'number'), true);
    const stagePolicy = (await get<{ policy: StagePolicy }>('/v1/work/stage-policy')).policy;
    const sweeps: { label: string; ok: boolean }[][] = [];
    let stage = initialStage();
    let drewChecks = false;
    for (const line of page.events) {
      stage = foldStage([line], stagePolicy, stage);
      if (stage.effects.some((e) => e.kind === 'checks' && (e.items ?? []).length > 0)) drewChecks = true;
      if (line.type === 'consistency-check' && line.pending !== true) sweeps.push((line.checks as { label: string; ok: boolean }[]).map((c) => ({ label: c.label, ok: c.ok })));
    }
    check('captain = the conductor · member tiles = the bodies it drove', { captain: stage.captain, tiles: stage.order.map((id) => `${id}:${stage.tiles[id]!.name}`) },
      { captain: COPILOT_CAPTAIN, tiles: [`${COPILOT_CAPTAIN}:Copilot`, 'elanous:Elanous'] });
    check('the parts are the stage\'s nodes', Object.keys(stage.nodes), ['p1', 'p2']);
    check('only the bodies this run can use (mode ∩ installed) are departments — no Claude Code / Antigravity tile', Object.keys(stage.depts), ['captain', 'elanous']);
    check('review = one checks sweep per verify round · first red, last all green', {
      rounds: sweeps.length, firstRed: sweeps[0]?.some((c) => !c.ok) ?? false, lastGreen: (sweeps.at(-1) ?? []).every((c) => c.ok) && (sweeps.at(-1) ?? []).length > 0,
      labelled: sweeps.flat().every((c) => !/^c\d+$/.test(c.label)),
    }, { rounds: 2, firstRed: true, lastGreen: true, labelled: true });
    check('the stage drew the review as its checks effect', drewChecks, true);
    check('the stage folds back when the run ends', stage.phase, 'dissolved');

    const { board } = await get<{ board: WorkBoard }>(`/v1/organs/${run}/board`);
    check('the Work board has every part done and the checks of the last round', {
      done: board.columns.find((c) => c.id === 'done')?.cards.map((c) => c.node).sort(), checks: board.checks.every((c) => c.ok) && board.checks.length > 0,
    }, { done: ['p1', 'p2'], checks: true });
    const shelf = ledger.list({ organ: run }).map((a) => a.title).sort();
    check('every landed file is on the Work shelf', [...new Set(shelf)], ['README.md', 'convert.py']);
    check('the stream was read whole', copilotLines > 0 && page.events.length >= copilotLines - 10, true);

    if (failures.length) return { ok: false, diff: failures.join('\n'), reason: failures[0] };
    return { ok: true };
  },
}];
