import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readReceiptRows } from '../../../kit/receipt/index.js';
import { receiptLedgerPath } from '../../../kit/receipt/ledger-policy.js';
import { cheapChecks, cheapPending } from '../../../kit/gate-desk/cheap-check.js';
import { carryReceipt } from '../../../kit/receipt-carry/index.js';
import { fileDeskStore, finish } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { individualLane } from '../../../land-graph/train/individual.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { serveQueue, type QueueLine } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-TRAIN-CHEAP-CHECK-CARRY-ACROSS-MAIN-V2-PROOF';
const policy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));

export async function carryProof(root: string) {
  const repo = join(root, 'repo');
  mkdirSync(join(repo, 'src'), { recursive: true });
  function git(...args: string[]) {
    const r = Bun.spawnSync(['git', ...args], { cwd: repo });
    if (r.exitCode) throw Error(r.stderr.toString());
    return r.stdout.toString().trim();
  }
  git('init', '-qb', 'main');
  git('config', 'user.name', 'SimKit');
  git('config', 'user.email', 'sim@example.invalid');
  function commit(path: string, content: string) {
    mkdirSync(join(repo, 'src'), { recursive: true });
    writeFileSync(join(repo, path), content);
    git('add', '.');
    git('commit', '-qm', path);
    return git('rev-parse', 'HEAD');
  }
  commit('src/check-input.ts', 'export const value = 1');
  commit('src/check-input.test.ts', "export { value } from './check-input';");
  const base = commit('notes', 'initial');
  function branch(pr: number, value: string): Car {
    git('checkout', '-q', '--detach', base);
    const path = 'src/part' + pr + '.ts';
    const head = commit(path, 'export const value = ' + value);
    const receipt = join(root, pr + '-' + head.slice(0, 12) + '-sim');
    mkdirSync(receipt, { recursive: true });
    writeFileSync(join(receipt, 'receipt.json'), JSON.stringify({ pr, head, status: 'GATES_PASS_REVIEW_REQUIRED' }));
    return { pr, head, receipt, files: [path], changedLines: 1, priorRefusals: 0 };
  }
  const one = branch(1, '1'), two = branch(2, '2'), moved = branch(1, '3');
  git('checkout', '-q', 'main');
  const mains = [base];
  for (let i = 1; i <= 12; i++) mains.push(commit('notes', String(i)));
  // One commit past the limit, in one spawn. The tree never changes.
  const chain = Array.from({ length: policy.freshness.maxBehind + 1 }, (_, i) =>
    `commit refs/heads/far\ncommitter S <sim@example.invalid> ${1_800_000_000 + i} +0000\ndata 3\nfar\n${i ? '' : `from ${mains[4]}\n`}`).join('');
  if (Bun.spawnSync(['git', 'fast-import', '--quiet'], { cwd: repo, stdin: Buffer.from(chain) }).exitCode) throw Error('far main unavailable');
  const far = git('rev-parse', 'far');
  git('checkout', '-q', '--detach', mains[4]!);
  const overlap = commit('src/part1.ts', 'export const value = 4');
  git('checkout', '-q', '--detach', mains[4]!);
  const sibling = commit('src/part1.test.ts', 'export {}');
  git('checkout', '-q', '--detach', mains[4]!);
  const readInput = commit('src/check-input.ts', 'export const value = 2');
  git('checkout', '-q', '--detach', mains[4]!);
  mkdirSync(join(repo, 'graphs/policies'), { recursive: true });
  writeFileSync(join(repo, 'graphs/policies/always-ratchets.yaml'), 'schema: 1\ntests: [src/new-ratchet.test.ts]\n');
  const ratchet = commit('src/new-ratchet.test.ts', 'export {}');
  const kinds = loadJobKinds();
  async function run(mode: string) {
    const dir = join(root, mode), store = fileDeskStore(dir);
    const cards = mode === 'bundle' || mode === 'moving-bundle' ? [one, two] : [one];
    let lines: QueueLine[] = cards.map(c => ({ pr: c.pr, note: '' }));
    let tick = 0, lands = 0, repairs = 0, checks = 0;
    const now = () => Date.UTC(2026, 11, 21) + tick * 90_000;
    let reads = 0; // 'moving': main advances on every read, as it did all night on 12-22
    const tip = () => tick === 4 && mode.startsWith('moving') ? mains[Math.min(4 + reads++, 12)]! : tick === 4 && mode === 'ratchet' ? ratchet : tick === 4 && mode === 'read' ? readInput : tick === 4 && mode === 'far' ? far : tick === 4 && mode === 'overlap' ? overlap : tick === 4 && mode === 'sibling' ? sibling : mains[tick]!;
    const rows: Record<string, unknown>[] = [];
    const ports: TrainPorts = {
      now, ledger: e => rows.push({ ...e, tick }), history: () => [{ event: 'individual.open', at: new Date(now()).toISOString() }],
      main: async () => tip(),
      covers: (c, from, to) => from === to || carryReceipt({ repo, stateRoot: dir, pr: c.pr, kind: 'cheap-check', oldHead: c.head, newHead: c.head, mainRange: { from, to } }).verdict === 'carry',
      build: async (main, cars) => ({ merged: [...cars], conflicts: [], commit: main + '+cars' }),
      check: async () => { throw Error('Expected fast lane'); },
      fast: {
        cut: () => false, post: async () => undefined,
        async check(_commit, main, cars) {
          checks++;
          return cheapChecks(store, kinds, main, cars, now(), mode === 'pinned' ? undefined : {
            repo, stateRoot: dir, maxAgeMs: policy.freshness.maxGreenAgeMs,
          });
        },
      },
      verifyReceipt: async c => ({ reviewRequired: false, head: c.head, receipt: c.receipt }),
      async land(c, receipt) {
        if (mode.startsWith('moving') ? !ports.covers!(c, receipt.main, tip()) : receipt.main !== tip() || receipt.commit !== tip() + '+cars' || receipt.prs[c.pr] !== c.head) throw Error('Wrong tip');
        lands++;
        return { landed: true, detail: 'merged' };
      },
    };
    await serveQueue({
      now, ledger: ports.ledger, workers: () => 1, sameIdentity: () => true,
      individual: mode === 'bundle' || mode === 'moving-bundle' ? undefined : individualLane(ports, dir),
      runTrain: (cars, hooks) => runLandTrain(cars, ports, policy, { ...hooks, root: dir }),
      queue: { read: () => lines, take: prs => { lines = lines.filter(l => !prs.includes(l.pr)); },
        requeue: back => { lines.push(...back); } },
      resolve: async prs => ({ cars: prs.map(pr => cards.find(c => c.pr === pr)!), skipped: [] }),
      dropForRepair: async () => { repairs++; return true; },
      cheapPending: key => cheapPending(store, key),
      wait: () => new Promise<void>(resolve => setImmediate(resolve)),
      stop() {
        if (tick >= (mode === 'pinned' || mode === 'green' ? 12 : 4) || lands) return true;
        tick++;
        if (mode === 'head' && tick === 2) cards[0] = moved;
        for (const job of store.list()) {
          if (job.status === 'queued') store.write({ ...job, status: 'running', host: 'sim-host' });
          if (now() - Date.parse(job.queuedAt) !== 360_000) continue;
          const rc = Number(mode === 'red');
          const path = join(dir, job.key + '.json');
          writeFileSync(path, JSON.stringify({ ...job.params, key: job.key, attempt: job.attempt, rc,
            verdict: rc ? 'RED' : 'GREEN', failures: rc ? ['focused'] : [] }));
          finish(store, job.key, job.attempt, mode === 'infra' ? { failed: true, rc: null } : { rc, receiptPath: path }, now());
          if (mode === 'old') store.write({ ...store.read(job.key)!, endedAt: new Date(now() - policy.freshness.maxGreenAgeMs - 1).toISOString() });
        }
        return false;
      },
    }, policy);
    const jobs = store.list();
    const parks = rows.filter(e => e.event === 'train.parked' && jobs.some(j => j.key === e.jobKey && j.params.pr === String(e.pr)) && typeof e.until === 'string');
    const wakes = rows.filter(e => e.event === 'train.unpark' && e.tick === 4 && e.why === 'cheap-check ended');
    const carried = rows.filter(e => e.event === (mode === 'bundle' ? 'train.landed' : 'individual.landed') && e.carriedFrom === base && e.tick === 4);
    const audited = readReceiptRows(receiptLedgerPath(dir)).filter(r => r.kind === 'carry' && r.writer === 'receipt-carry' && r.status === 'carry' && r.ref === base).length;
    return { audited, lands, jobs: jobs.length, checks, repairs, parks: parks.length, wakes: wakes.length, carried: carried.length,
      fresh: jobs.some(j => j.params.main === tip() && j.status === 'queued'),
      newHead: jobs.some(j => j.params.head === moved.head && j.params.main === mains[2]),
      backoff: rows.some(e => e.event === 'train.parked' && !!e.until && !e.jobKey),
      held: rows.some(e => e.event === 'train.car-left' && e.outcome === 'held') };
  }
  const green = await run('green'), bundle = await run('bundle'), pinned = await run('pinned');
  const refused = await Promise.all(['overlap', 'far', 'sibling', 'ratchet', 'old'].map(run));
  // `read`: main changed an input of a test this PR never touched. `moving`: main advances between check and merge.
  const carried = await Promise.all(['read', 'moving', 'moving-bundle'].map(run));
  const red = await run('red'), infra = await run('infra'), head = await run('head');
  const ok = [green, bundle].every((r, i) => r.audited === i + 1 && r.checks === 2 && !r.held && !r.backoff &&
    [r.lands, r.jobs, r.parks, r.wakes, r.carried].every(n => n === i + 1)) &&
    carried.every((r, i) => r.lands === (i === 2 ? 2 : 1) && r.jobs === r.lands && r.checks === 2) && pinned.lands === 0 && pinned.jobs >= 3 && refused.every(r => !r.lands && r.jobs === 2 && r.fresh) &&
    [red, infra].every(r => !r.lands && r.wakes === 1 && r.jobs === 1) && red.repairs === 1 && infra.backoff &&
    head.newHead && !head.lands && head.jobs === 2;
  return { ok, green, bundle, pinned, refused, carriedAcross: carried, red, infra, head };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Train waits on one cheap check across advancing main tips',
  async run(ctx) {
    const result = await carryProof(join(ctx.universeRoot, id + ctx.seed));
    ctx.recorder.event('train.carry', result);
    return result.ok ? { ok: true } : { ok: false, reason: 'Cheap check carry failed', diff: JSON.stringify(result) };
  },
}];
