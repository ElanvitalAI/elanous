import { CASE_NAMES, redOf } from '../land/land-overlap-asks-once.js';
import { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { pickTrain } from '../../../land-graph/train/queue.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The two callbacks represent already-waiting main-check and ledger work, not a simulated elapsed hour.
export async function waitingWork(root: string): Promise<string | null> {
  const w = new GitWorld({ 'src/base.ts': 'export const base = 1;\n' }, root);
  const oldTrace = process.env.GIT_TRACE, oldCache = process.env.ELANOUS_IMPORT_SCAN_CACHE;
  const trace = join(w.root, 'git-trace');
  try {
    const car = (pr: number): Car => {
      const file = `src/unique-${pr}.ts`;
      const head = w.onBranch(`pr-${pr}`, { [file]: `export const n${pr} = ${pr};\n` }, `pr ${pr}`, 'main');
      return { pr, head, repo: w.land, files: [file], receipt: 'GREEN', changedLines: 1, priorRefusals: 0, reviewCleared: true } as Car;
    };
    const candidate = car(1), a = car(2), b = car(3);
    w.l(['fetch', '-q', 'origin']);
    process.env.GIT_TRACE = trace;
    process.env.ELANOUS_IMPORT_SCAN_CACHE = '0';
    const traces = () => { try { return readFileSync(trace, 'utf8').split('\n').filter(Boolean).length; } catch { return 0; } };
    let main = -1, ledger = -1, finished = false, early = false;
    const deps = {
      queue: { read: () => [{ pr: 1, note: 'sim' }], take: () => {}, requeue: () => {} },
      resolve: async () => {
        setImmediate(() => {
          main = traces(); early ||= finished;
          setImmediate(() => { ledger = traces(); early ||= finished; });
        });
        return { cars: [candidate], skipped: [] };
      },
      runTrain: async () => { throw Error('not run'); }, ledger: () => {}, wait: async () => {},
    } as unknown as Parameters<typeof pickTrain>[0];
    const picked = await pickTrain(deps, parseLandTrainPolicy(loadLandTrainPolicyFile()), new Set([...a.files!, ...b.files!]),
      new Set([2, 3]), undefined, undefined, undefined, false, new Map([[2, a], [3, b]]));
    finished = true;
    await new Promise<void>(resolve => setImmediate(resolve));
    if (main <= 0 || ledger <= main || early || picked.map(c => c.pr).join(',') !== '1')
      return `Expected main-check after one git question, ledger after another, both before pick ends, and PR 1 picked; got main=${main}, ledger=${ledger}, late=${early}, picked=${picked.map(c => c.pr)}.`;
    return null;
  } finally {
    if (oldTrace === undefined) delete process.env.GIT_TRACE; else process.env.GIT_TRACE = oldTrace;
    if (oldCache === undefined) delete process.env.ELANOUS_IMPORT_SCAN_CACHE; else process.env.ELANOUS_IMPORT_SCAN_CACHE = oldCache;
    w.dispose();
  }
}
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// The one-hour post-installation observation is live evidence, not part of this synthetic run.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-OVERLAP-ASKS-ONCE',
  title: 'The train asks each pair once and handles unanswered and changed-head questions',
  async run(ctx) {
    for (const name of CASE_NAMES) {
      const red = await redOf(name);
      ctx.recorder.event('overlap-case', { name, red });
      if (red !== null) return simWorldFailure(`${name}: ${red}`);
    }
    const waitingRed = await waitingWork(ctx.universeRoot);
    ctx.recorder.event('waiting-work-between-questions', { red: waitingRed });
    if (waitingRed !== null) return simWorldFailure(waitingRed);
    return { ok: true };
  },
}];
