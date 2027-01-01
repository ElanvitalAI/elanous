// STEP-STARTS-LIGHT — 12-28, 60 landings: each of the 13 steps of a landing took 2.5 s before its own first command, 32 s of every ride. S: a step is a
// small program of its own. C: to learn one path (the seats' folder) it loaded the whole trigger command, 3,424 files. Q: what does it need? A: that one
// path, which stands in a file of its own now. The scene starts the real step program as the graph runner does and counts what it loads; its answers,
// its ledger row, its refusals and its time limit are the ones of before.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const LOADED_AT_MOST = 400; // 출처: 12-28 count, 3,424 files before and well under 400 after

export function starts(root: string): { errors: string[]; note: string } {
  const errors: string[] = [], must = (ok: boolean, what: string): void => { if (!ok) errors.push(what); };
  const state = join(root, 'state'), home = join(root, 'home'), contexts = join(root, 'run.json.contexts'), graphs = join(root, 'graphs'), count = join(root, 'count.ts');
  for (const dir of [state, home, contexts, graphs]) mkdirSync(dir, { recursive: true });
  writeFileSync(count, "process.on('exit', () => console.error(`LOADED ${Object.keys(require.cache).length}`));\n");
  writeFileSync(join(graphs, 'sim-graph.yaml'), 'graph: { id: sim-graph }\nops:\n  owner: OP\n  purpose: sim\n  inputs: { pr: pr }\n  rights:\n    run: [OP]\n    nodes: { guarded: [CROWN] }\n');
  let n = 0;
  const step = (nodeInput: Record<string, unknown>, o: { node?: string; seat?: string; input?: Record<string, unknown> } = {}) => {
    const file = join(contexts, `${++n}.json`);
    writeFileSync(file, JSON.stringify({ graphId: GRAPH, runId: `sim-${n}`, nodeId: o.node ?? 'plain', input: o.input ?? {}, nodeInput, outputs: {} }));
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_ACTOR: 'OP',
      ELANOUS_GRAPH_CONTEXT: file, ELANOUS_GRAPH_DIR: graphs, ELANOUS_RUNTIME_ROOT: REPO };
    delete env.ELANOUS_SEAT_STATE; if (o.seat) env.ELANOUS_SEAT_STATE = o.seat;
    const r = spawnSync(process.execPath, ['--preload', count, join(REPO, 'src/kit/ops-work/step.ts')], { cwd: root, encoding: 'utf8', env });
    let said: Record<string, unknown> = {};
    try { said = JSON.parse(r.stdout.trim().split('\n').at(-1) ?? ''); } catch (e) { errors.push(`the step says no JSON: ${String(e).slice(0, 80)}: ${r.stdout.slice(0, 200)}${r.stderr.slice(0, 200)}`); }
    return { said, loaded: Number(/LOADED (\d+)/.exec(r.stderr)?.[1] ?? NaN) };
  };
  const plain = step({ run: 'echo "at $OPS_SEAT_STATE"' }), seat = join(root, 'seat'), named = step({ run: 'echo "at $OPS_SEAT_STATE"' }, { seat });
  must(plain.loaded <= LOADED_AT_MOST, `a step loads at most ${LOADED_AT_MOST} files: ${plain.loaded}`);
  must(plain.said.outcome === 'ok' && plain.said.stdoutTail === `at ${join(home, 'elanous-hq', 'seat-state')}\n`, `the seats' folder is the one of the home: ${JSON.stringify(plain.said)}`);
  must(named.said.stdoutTail === `at ${seat}\n`, `a named folder wins: ${JSON.stringify(named.said)}`);
  const red = step({ run: 'echo no >&2; exit 3' }).said, slow = step({ run: 'sleep 20', timeout_ms: 300 }).said; // 출처: any wait far under the sleep
  must(red.outcome === 'fail' && red.rc === 3 && red.why === 'no', `a red step stays red with its reason: ${JSON.stringify(red)}`);
  must(slow.outcome === 'fail' && slow.timedOut === true, `the time limit of a step holds: ${JSON.stringify(slow)}`);
  const denied = step({ run: 'echo ran' }, { node: 'guarded' }).said, odd = step({ run: 'echo ran' }, { input: { pr: '1; rm' } }).said;
  must(denied.outcome === 'denied' && !JSON.stringify(denied).includes('ran\\n'), `rights hold: ${JSON.stringify(denied)}`);
  must(odd.outcome !== 'ok' && !JSON.stringify(odd).includes('ran\\n'), `an input of the wrong form is refused: ${JSON.stringify(odd)}`);
  const ledger = join(state, 'ops-graphs', 'sim-graph.jsonl'), rows = existsSync(ledger) ? readFileSync(ledger, 'utf8').trim().split('\n').length : 0;
  must(rows >= 4, `every run has its row in the ledger: ${rows}`);
  return { errors, note: `${plain.loaded} files loaded` };
}

const GRAPH = 'sim-graph';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STEP-STARTS-LIGHT', title: 'A step of an ops graph loads what it needs and answers as before',
  async run(ctx) {
    const { errors, note } = starts(ctx.universeRoot);
    ctx.recorder.event('ops.step-starts-light', { note, errors });
    return errors.length ? simWorldFailure(errors.join('\n'), note) : { ok: true };
  },
}];
