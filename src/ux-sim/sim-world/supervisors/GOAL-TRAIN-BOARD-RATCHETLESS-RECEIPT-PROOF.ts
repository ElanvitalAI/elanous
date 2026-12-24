import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { defaultLandDeps } from '../../../cli/land-graph-cli.js';
import { localGitLatestPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { parseJobKinds } from '../../../kit/gate-desk/index.js';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import { rehomeDesk } from '../../../land-graph/land-desk.js';
import type { LandDeps, PrInfo } from '../../../land-graph/land-graph.js';
import { resolveCars, type LivePaths } from '../../../land-graph/train/live.js';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-TRAIN-BOARD-RATCHETLESS-RECEIPT-PROOF',
  title: 'Legacy light GREEN waits for one same-head ratchet pregate',
  async run(ctx) {
    const root = ctx.universeRoot;
    const repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q'); git('commit', '-qm', 'base', '--allow-empty');
    const mainSha = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', mainSha);
    writeFileSync(join(repo, 'synthetic.txt'), 'change'); git('add', '.'); git('commit', '-qm', 'change');
    const head = git('rev-parse', 'HEAD'); const now = Date.now(); const number = 101;
    const snapshot = localGitLatestPath(root, { slug: null, cwd: repo }); mkdirSync(dirname(snapshot), { recursive: true });
    writeFileSync(snapshot, JSON.stringify({ v: 1, slug: null, repo, mainRef: 'refs/remotes/origin/main', mainSha, prRefPrefix: 'refs/remotes/origin/pr', prHeads: { [number]: head, 102: head, 103: head, 104: head, 105: head, 106: head }, lastOkAt: now, lastTryAt: now, lastError: null, lastFailure: null, lastRecovery: null, refreshes: 1, failures: 0 }));
    const dir = join(root, 'green'); mkdirSync(dir, { recursive: true });
    const receipt = (ratchet: string | null) => writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ pr: number, head, host: 'sim', mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE', steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 0 }, ...(ratchet ? [{ name: ratchet, exit: 0 }] : [])] }));
    receipt(null);
    const other = join(root, 'green-102'); mkdirSync(other); writeFileSync(join(other, 'receipt.json'), JSON.stringify({ pr: 102, head, host: 'sim', mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE', steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 0 }, { name: 'ratchet', exit: 0 }] }));
    const paths: LivePaths = { stateRoot: root, seatState: root, repo, tools: repo, ledgerFile: join(root, 'train.jsonl'), landLock: join(root, 'land.lock'), predictorFile: join(root, 'predictor.json'), knowhowFile: join(root, 'knowhow.md') };
    const pr: PrInfo = { number, head, base: 'main', state: 'OPEN', draft: false, title: 'Synthetic', author: 'sim', files: ['synthetic.txt'] };
    const d: LandDeps = { ...defaultLandDeps(), stateRoot: root, now: () => new Date(now), prNow: async () => pr, receipt: () => ({ dir, head, host: 'sim', focused: [], rawDir: root }), reviewHold: () => ({ admit: true as const, via: 'clear' as const, why: 'no review is open' }) };
    const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const store = liveDeskStore(root);
    const rehome = rehomeDesk(store, kinds, 4, () => ({ stranded: false, why: 'available' }), () => now);
    const resolve = () => resolveCars([number], paths, d, undefined, () => 'OPEN', { ledger: () => {}, rehome });
    const first = await resolve(); const second = await resolve(); const jobs = store.list();
    const job = jobs[0];
    const held = first.cars.length === 0 && second.cars.length === 0 && first.skipped[0]?.wait === 'receipt-regate' && second.skipped[0]?.wait === 'receipt-regate';
    const once = jobs.length === 1 && job?.kind === 'pregate-light' && job.status === 'queued' && job.params.pr === String(number) && job.params.head === head && job.params.regate === 'ratchet-missing';
    const legacyFailures: string[] = [];
    if (!job || !held || !once) legacyFailures.push(`legacy receipt: expected no boarding and one same-head job, observed ${JSON.stringify({ first, second, jobs })}`);
    if (job) store.write({ ...job, status: 'done', endedAt: new Date(now).toISOString(), result: { rc: 0 } });
    const stillHeld = await resolve();
    // Measured again and still without the step: this head goes to repair alone, and the cars behind it still leave.
    const alone = stillHeld.skipped[0]?.wait === 'repair-handoff' && stillHeld.skipped[0].repair?.cls === 'regate-failed';
    const behind = await resolveCars([number, 102], paths, { ...d, prNow: async n => ({ ...pr, number: n }), receipt: n => ({ dir: n === 102 ? other : dir, head, host: 'sim', focused: [], rawDir: root }) }, undefined, () => 'OPEN', { ledger: () => {}, rehome });
    // The full gate runs the same ratchets under another name (12-24: 94 of the 207 cars in line).
    receipt('rules-and-ratchets');
    const full = await resolve();
    receipt('ratchet');
    const admitted = await resolve();
    const ok = alone && behind.cars.map(c => c.pr).join() === '102' && full.cars.length === 1 && stillHeld.cars.length === 0 && store.list().length === 1 && admitted.cars.length === 1 && admitted.cars[0]?.pr === number;
    if (!ok) legacyFailures.push(`legacy replacement: expected repair, queue progress and admission after replacement, observed ${JSON.stringify({ stillHeld, behind, full, admitted })}`);
    // Exercise each event independently through the same exported intake used by the train.
    const exercise = async (n: number, docs: boolean, red: boolean) => {
      const input = join(root, `green-${n}`); mkdirSync(input);
      writeFileSync(join(input, 'receipt.json'), JSON.stringify({ pr: n, head, host: 'sim', mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE', steps: [{ name: 'diff-check', exit: 0 }, ...(docs ? [] : [{ name: 'focused', exit: 0 }])] }));
      const deps: LandDeps = { ...d, prNow: async id => ({ ...pr, number: id, files: id === n && docs ? ['docs/example.md'] : pr.files }), receipt: id => ({ dir: id === 102 ? other : input, head, host: 'sim', focused: [], rawDir: root }) };
      const intake = () => resolveCars([n, 102], paths, deps, undefined, () => 'OPEN', { ledger: () => {}, rehome });
      // E1 starts with an already completed product desk job; do not depend on the intake guard under test to create its input.
      if (red) {
        const submitted = rehome.submit(n, head, 'light GREEN missing ratchet step', { ratchet: true, train: true });
        const job = store.read(submitted.key);
        if (job) store.write({ ...job, status: 'done', endedAt: new Date(now).toISOString(), result: { rc: 1, outTail: 'numeric-bound: value exceeds limit' } });
      }
      const before = await intake(); const after = await intake();
      const own = store.list().filter(j => j.params.pr === String(n));
      const events: Record<string, unknown>[] = [];
      if (red && after.cars.length) {
        const ports: TrainPorts = { now: () => now, main: async () => mainSha,
          build: async (_base, cars) => ({ commit: head, merged: [...cars], conflicts: [] }),
          check: async () => ({ verdict: 'green', detail: 'green' }),
          shards: { pool: async () => [{ host: 'sim', spot: false }], run: async (kind, _host, _commit, _main, cars) => kind === 'ratchet' && cars.some(c => c.pr === n) ? { verdict: 'red', detail: 'numeric-bound' } : { verdict: 'green', detail: 'green' } },
          verifyReceipt: async car => ({ reviewRequired: false, head: car.head }),
          land: async () => ({ landed: true, detail: 'landed' }), ledger: event => events.push(event), predictor: () => ({ cars: {}, paths: {} }) };
        await runLandTrain(after.cars, ports, parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8')), { root: join(root, `train-${n}`) });
      }
      const shardRed = events.filter(e => e.event === 'train.shard' && e.shard === 'ratchet' && e.verdict === 'red' && typeof e.carsKey === 'string' && JSON.parse(e.carsKey).some((c: unknown[]) => c[0] === n)).length;
      return { before, after, own, shardRed, events, redSubmitted: red && !!own[0] && store.read(own[0].key)?.result?.rc === 1 };
    };
    const core = await exercise(103, false, false);
    const edge = await exercise(104, false, true);
    const docs = await exercise(105, true, false);
    const user = await exercise(106, false, false);
    const jobMatches = (x: typeof core, n: number) => x.own.length === 1 && x.own[0]?.kind === 'pregate-light' && x.own[0]?.status === 'queued' && x.own[0]?.params.pr === String(n) && x.own[0]?.params.head === head;
    const cars = (x: typeof core) => x.before.cars.map(c => c.pr);
    const cases = [
      { part: 'C1.1', event: 'light GREEN without ratchet', expect: 'car 103 excluded', observed: cars(core), pass: !cars(core).includes(103) },
      { part: 'C1.2', event: 'light GREEN without ratchet', expect: 'one same-head re-pregate for 103', observed: core.own, pass: jobMatches(core, 103) },
      { part: 'E1.1', event: 'numeric-bound re-pregate RED', expect: 'RED submitted and car 104 excluded on both intakes', observed: { redSubmitted: edge.redSubmitted, before: edge.before.cars.map(c => c.pr), after: edge.after.cars.map(c => c.pr) }, pass: edge.redSubmitted && !edge.before.cars.some(c => c.pr === 104) && !edge.after.cars.some(c => c.pr === 104) },
      { part: 'E1.2', event: 'numeric-bound re-pregate RED', expect: 'RED submitted, control ratchet measured and zero ratchet-shard REDs for 104', observed: { redSubmitted: edge.redSubmitted, shardRed: edge.shardRed, control: edge.events.some(e => e.event === 'train.shard' && e.shard === 'ratchet' && e.verdict === 'green') }, pass: edge.redSubmitted && edge.shardRed === 0 && edge.events.some(e => e.event === 'train.shard' && e.shard === 'ratchet' && e.verdict === 'green') },
      { part: 'E2.1', event: 'L0 diff-check-only receipt', expect: 'one same-head re-pregate for 105', observed: docs.own, pass: jobMatches(docs, 105) },
      { part: 'E2.2', event: 'L0 car before complete car', expect: '105 waits for re-pregate and 102 boards', observed: { cars: cars(docs), skipped: docs.before.skipped, jobs: docs.own.length }, pass: jobMatches(docs, 105) && docs.before.skipped.some(s => s.pr === 105 && s.wait === 'receipt-regate') && cars(docs).join() === '102' },
      { part: 'U1.1', event: 'ratchetless GREEN at intake', expect: 'car 106 excluded', observed: cars(user), pass: !cars(user).includes(106) },
      { part: 'U1.2', event: 'ratchetless GREEN at intake', expect: 'one same-head re-pregate for 106', observed: user.own, pass: jobMatches(user, 106) },
    ];
    const failures = cases.filter(c => !c.pass).map(c => `${c.part} ${c.event}: expected ${c.expect}, observed ${JSON.stringify(c.observed)}`);
    failures.push(...legacyFailures);
    ctx.recorder.event('ratchetless-receipt', { held, once, stillHeld: stillHeld.cars.length, admitted: admitted.cars.length });
    return failures.length ? simWorldFailure(failures.join('\u2028'), failures.join('\u2028')) : { ok: true };
  },
}];
