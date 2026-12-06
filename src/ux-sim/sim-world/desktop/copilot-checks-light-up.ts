// COPILOT-ABSORB ③ (대표 12-06 18:1x «코파일럿을 흡수하는 형태로» · checks = Work board ⊕ Elan tiles, lit per passing check · the
// stage's «review» = the Copilot checks) — sim scene: a REAL conductor run (G3 · one flawed first try) → the REAL bridge → the
// REAL organ store → the REAL stage reducer and the REAL Work board, page by page.
// Done-when: the checklist shows the moment the checks are agreed, every check «not checked yet» (○), and nothing sweeps yet.
// Done-when: each verify round lights the checks it passed; the failed one stays ✗ with its reason; the last round lights all.
// Done-when: at every page the stage's captain checklist and the Work board's Review checklist are the SAME list (one contract ·
//            StageCheckItem) — never two stories.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadCopilotPolicy } from '../../../copilot/goal.js';
import { newCopilotState, runCopilotGoal } from '../../../copilot/graph.js';
import { copilotOrganSink } from '../../../nexus/api/copilot-route.js';
import { createArtifactsLedger } from '../../../work-canvas/artifacts-ledger.js';
import { foldStage, initialStage, type StageLine, type StagePolicy } from '../../../work-canvas/elan-stage.js';
import { createOrganEventStore } from '../../../work-canvas/organ-event-store.js';
import { handleWorkCanvas } from '../../../work-canvas/work-canvas-api.js';
import { workBoard } from '../../../work-canvas/work-board.js';
import { workCanvasPolicy } from '../../../work-canvas/work-policy.js';
import { SIM_GOALS, createSimWorld } from '../copilot/copilot-world.js';
import type { SimWorldScenario } from '../types.js';

const mark = (ok: boolean | null): string => (ok === null ? 'open' : ok ? 'pass' : 'fail');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COPILOT-CHECKS-LIGHT-UP',
  title: 'Copilot checks light up per passing check on the stage\'s captain tile and the Work board — one checklist, one story',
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
    const stagePolicy = (await get<{ policy: StagePolicy }>('/v1/work/stage-policy')).policy;

    const policy = loadCopilotPolicy();
    const goal = SIM_GOALS[2]!;
    const world = createSimWorld(join(ctx.universeRoot, 'copilot'), goal, policy, { flaws: { 'G3:p1:elanous': [1] } });
    const run = 'copilot-sim-checks';
    const sink = await copilotOrganSink(root, { runId: run, workdir: world.dir, project: 'p-data' }, store);

    // Read like the two pages do: after every copilot line, the stage folds the new organ lines and the board is read again.
    let stage = initialStage();
    let after = 0;
    const pages: { type: string; stage: string[]; board: string[]; sweeps: number; failed: { id: string; detail: string | null }[] }[] = [];
    const verifyResults: { check: string; ok: boolean; detail: string }[][] = [];
    let mismatch: string | null = null;
    // Each page is read at the moment its copilot line lands — the same store page (events after N) and the same board fold
    // (workBoard over the organ's lines) the Work API serves, synchronously, so no read can see a later line.
    const read = (type: string): void => {
      const page = store.read(run, after);
      if (!page || !page.events.length) return;
      after = page.lastSeq;
      stage = foldStage(page.events as unknown as StageLine[], stagePolicy, stage);
      const board = workBoard(store.all(run) ?? [], wpolicy, new Date());
      const s = stage.review.map((c) => `${c.id}:${mark(c.ok)}`);
      const b = board.checks.map((c) => `${c.id}:${mark(c.ok)}`);
      // the whole shown item (id · label · state · reason), not only the state
      const full = (list: readonly { id?: string; label: string; ok: boolean | null; detail?: string | null }[]) => JSON.stringify(list.map((c) => [c.id ?? null, c.label, c.ok, c.detail ?? null]));
      if (!mismatch && full(stage.review) !== full(board.checks)) mismatch = `${type}: stage ${full(stage.review)} ≠ board ${full(board.checks)}`;
      pages.push({ type, stage: s, board: b, sweeps: stage.effects.filter((e) => e.kind === 'checks').reduce((n, e) => n + e.count, 0),
        failed: stage.review.filter((c) => c.ok === false).map((c) => ({ id: c.id ?? '', detail: c.detail ?? null })) });
    };
    await runCopilotGoal({ goal: goal.goal, workdir: world.dir, mode: 'elanous' }, world.ports,
      { stateRoot: join(root, 'state'), runId: run, state: newCopilotState(), onEvent: (e) => { if (e.type === 'verify') verifyResults.push([...e.results]); sink(e); read(e.type); } });

    const agreed = pages.find((p) => p.type === 'clarified');
    const ids = (goal.clarify as { doneWhen: { id: string }[] }).doneWhen.map((c) => c.id);
    check('the checklist shows as soon as the checks are agreed — all «not checked yet», no sweep', agreed && { list: agreed.stage, sweeps: agreed.sweeps }, { list: ids.map((id) => `${id}:open`), sweeps: 0 });
    const rounds = pages.filter((p) => p.type === 'verify');
    check('two verify rounds', rounds.length, 2);
    check('round 1 lights what passed and keeps the failed check ✗', (rounds[0]?.stage ?? []).some((x) => x.endsWith(':fail')) && (rounds[0]?.stage ?? []).every((x) => !x.endsWith(':open')), true);
    check('the last round lights every check', rounds.at(-1)?.stage, ids.map((id) => `${id}:pass`));
    // (rounds landing in the same second fold into one sweep effect — its `count` keeps each round)
    check('the stage swept the checks once per round (pending never sweeps)', rounds.at(-1)?.sweeps, 2);
    check('stage checklist = Work board checklist at every page (one contract)', mismatch, null);
    check('the list keeps each check\'s own label (never a bare id)', stage.review.every((c) => c.label !== c.id), true);
    const wantFailed = (verifyResults[0] ?? []).filter((r) => !r.ok).map((r) => ({ id: r.check, detail: r.detail }));
    check('round 1\'s failed check carries the conductor\'s own reason on the list', { got: rounds[0]?.failed, nonEmpty: wantFailed.length > 0 && wantFailed.every((f) => !!f.detail) }, { got: wantFailed, nonEmpty: true });

    if (failures.length) return { ok: false, diff: failures.join('\n'), reason: failures[0] };
    return { ok: true };
  },
}];
