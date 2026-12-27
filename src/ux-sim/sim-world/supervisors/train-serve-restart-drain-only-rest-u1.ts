import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

const modulePath = (path: string) => JSON.stringify(fileURLToPath(new URL(path, import.meta.url)));
// The processes are real supervisor and worker code. Only install detection and train execution are fixtures.
const worker = `
import { appendFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { superviseTrainServe, trainWorker } from ${modulePath('../../../land-graph/train/upgrade-handoff.ts')};
import { fileQueueStore, serveQueue } from ${modulePath('../../../land-graph/train/queue.ts')};
import { parseLandTrainPolicy } from ${modulePath('../../../land-graph/train/plan.ts')};
import { emptyTrainResult } from ${modulePath('../../../land-graph/train/body.ts')};
const root = process.argv[2], file = join(root, 'queue'), events = join(root, 'events');
const identity = import.meta.dir.includes('/new/') ? 'new' : 'old';
const ledger = row => { if (row.event !== 'train.leverage-refused') appendFileSync(events, JSON.stringify({ identity, pid: process.pid, ...row }) + '\\n'); };
const installed = () => { const id = readFileSync(join(root, 'current'), 'utf8'); return { id, versionDir: id }; };
if (!process.send) process.exit(await superviseTrainServe({ lock: file + '.serve.lk', versions: join(root, 'versions'),
  runningDir: 'old', runningId: 'old', args: [root], startupTimeoutMs: 8000, handoffTimeoutMs: 4000, ledger }));
const handoff = trainWorker({ identity, installed, retryMs: 10, ledger });
await handoff.ready;
ledger({ event: 'worker-started' });
const policy = parseLandTrainPolicy(readFileSync(${modulePath('../../../../graphs/policies/land-train.yaml')}, 'utf8'));
policy.train = { ...policy.train, maxCars: 1, minCars: 1, minCarsBacklog: 1 };
policy.intake = { ...policy.intake, workers: 3, window: 10, idleSec: 0.01, stallSec: 0 };
await serveQueue({
  handoff: { ...handoff, get wake() { return handoff.wake; }, update: live => { handoff.update(live); ledger({ event: 'draining' }); } },
  ledger, wait: Bun.sleep, queue: fileQueueStore(file), dropForRepair: async () => false,
  upgrade: { pending: () => handoff.pending(installed().id === identity ? null : { from: identity, to: installed().id }),
    restart: () => ledger({ event: 'retired' }) },
  resolve: async prs => ({ cars: prs.map(pr => ({ pr, head: 'a'.repeat(40), files: ['src/' + pr + '.ts'], changedLines: 1, priorRefusals: 0, receipt: 'green' })), skipped: [] }),
  async runTrain(cars) {
    const pr = cars[0].pr; ledger({ event: 'fixture-start', pr });
    if (pr === 201 || pr === 202) {
      ledger({ event: 'fixture-park', pr });
      return { ...emptyTrainResult(), status: 'done', culprits: [{ pr, head: cars[0].head, why: 'fixture red' }] };
    }
    if (identity === 'old') while (!existsSync(join(root, 'finish-old'))) await Bun.sleep(10);
    ledger({ event: 'fixture-finish', pr });
    return { ...emptyTrainResult(), status: 'done', landed: cars.map(car => ({ pr: car.pr, head: car.head, train: 1 })) };
  },
}, policy);
process.exit(0);
`;

type Row = { event: string; identity: string; pid: number; pr?: number };
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-SERVE-RESTART-DRAIN-ONLY-REST-U1',
  title: 'Supervisor restart drains three trains and preserves two parked trains',
  async run(ctx) {
    const root = ctx.universeRoot, file = join(root, 'queue'), events = join(root, 'events');
    const entry = (v: string) => join(root, 'versions', v, 'node_modules/elanous/src/land-graph/train/upgrade-worker.ts');
    for (const v of ['old', 'new']) { mkdirSync(dirname(entry(v)), { recursive: true }); writeFileSync(entry(v), worker); }
    writeFileSync(events, ''); writeFileSync(file, '201|park-first\n202|park-second\n'); writeFileSync(join(root, 'current'), 'old');
    const child = Bun.spawn([process.execPath, entry('old'), root], { stdout: 'ignore', stderr: 'ignore', detached: true });
    const store = fileQueueStore(file);
    const rows = (): Row[] => readFileSync(events, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
    const wait = async (predicate: () => boolean, label: string) => {
      const end = Date.now() + 10000;
      while (Date.now() < end) { if (predicate()) return; if (child.exitCode !== null) break; await Bun.sleep(10); }
      throw new Error(`${label}: ${JSON.stringify(rows())}; queue=${readFileSync(file, 'utf8')}`);
    };
    try {
      await wait(() => { const q = readFileSync(file, 'utf8'); return /^201\|.*parked: repair-lane/m.test(q) && /^202\|.*parked: repair-lane/m.test(q); }, 'two trains parked');
      const parked = readFileSync(file, 'utf8');
      await wait(() => store.transact(before => before + '101|first\n102|second\n103|third\n'), 'enqueue three trains');
      await wait(() => rows().filter(r => r.event === 'fixture-start' && r.identity === 'old' && [101, 102, 103].includes(r.pr!)).length === 3, 'three parallel trains');
      writeFileSync(join(root, 'current.next'), 'new'); renameSync(join(root, 'current.next'), join(root, 'current'));
      await wait(() => rows().some(r => r.identity === 'old' && r.event === 'draining'), 'old worker draining');
      await wait(() => store.transact(before => before + '104|after-restart\n'), 'enqueue during drain');
      await Bun.sleep(150);
      const during = rows();
      if (during.some(r => r.identity === 'old' && r.event === 'fixture-finish' && [101, 102, 103].includes(r.pr!)) ||
          during.some(r => r.identity === 'old' && r.event === 'fixture-start' && r.pr === 104)) throw new Error('old worker did not remain drain-only');
      writeFileSync(join(root, 'finish-old'), '');
      await wait(() => rows().filter(r => r.identity === 'old' && r.event === 'fixture-finish' && [101, 102, 103].includes(r.pr!)).length === 3, 'three trains finish');
      await wait(() => rows().some(r => r.identity === 'new' && r.event === 'fixture-finish' && r.pr === 104), 'successor boards 104');
      const final = rows(), old = final.find(r => r.identity === 'old' && r.event === 'worker-started'), next = final.find(r => r.identity === 'new' && r.event === 'worker-started');
      const queue = readFileSync(file, 'utf8');
      const starts = final.filter(r => r.event === 'fixture-start').map(r => r.pr).sort((a, b) => a! - b!);
      if (JSON.stringify(starts) !== '[101,102,103,104,201,202]' || !old || !next || old.pid === next.pid || queue !== parked)
        throw new Error(`records or restart mismatch: ${JSON.stringify({ starts, old, next, queue, parked })}`);
      const drainAt = final.findIndex(r => r.identity === 'old' && r.event === 'draining');
      if (drainAt < 0 || final.slice(drainAt + 1).some(r => r.identity === 'old' && r.event === 'fixture-start'))
        throw new Error('old worker boarded a train after draining began');
      const finishes = final.filter(r => r.event === 'fixture-finish');
      for (const [pr, identity] of [[101, 'old'], [102, 'old'], [103, 'old'], [104, 'new']] as const) {
        const matches = finishes.filter(r => r.pr === pr);
        if (matches.length !== 1 || matches[0].identity !== identity)
          throw new Error(`unexpected completion for ${pr}: ${JSON.stringify(matches)}`);
      }
      ctx.recorder.event('train.restart-drain', { starts, oldPid: old.pid, newPid: next.pid, queue });
      return { ok: true };
    } catch (error) { return { ok: false, reason: 'supervised-restart-drain', diff: String(error) }; }
    finally {
      try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill(); }
      await Promise.race([child.exited, Bun.sleep(1000)]);
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* exited */ }
      await child.exited;
    }
  },
}];
