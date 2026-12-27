// Live train fixture: only checking and desk receipts are synthetic; the merge door and git are real.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import { OpsValueStore } from '../../../kit/ops-values/store.js';
import type { LandDeps } from '../../../land-graph/land-graph.js';
import { individualLane } from '../../../land-graph/train/individual.js';
import { withTrainMergeLock } from '../../../land-graph/train/upgrade-handoff.js';
import { livePorts, loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';

export const assert: (ok: unknown, why: string) => asserts ok = (ok, why) => { if (!ok) throw Error(why); };
export function fixture(root: string, width = 3, mode = 'normal', paths: Record<number, string> = {}) {
  mkdirSync(root, { recursive: true });
  const repo = join(root, 'repo'), stateRoot = join(root, 'state'), tools = join(root, 'tools');
  mkdirSync(repo); mkdirSync(tools);
  const git = (...args: string[]) => {
    const r = Bun.spawnSync(['git', '-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd: repo });
    if (r.exitCode) throw Error(r.stderr.toString());
    return r.stdout.toString().trim();
  };
  git('init', '-qb', 'main'); writeFileSync(join(repo, 'base'), 'base'); git('add', '.'); git('commit', '-qm', 'base');
  const main = git('rev-parse', 'HEAD');
  const cars: Car[] = [];
  for (let pr = 1; pr <= 10; pr++) {
    git('checkout', '-qB', `change-${pr}`, main);
    const file = paths[pr] ?? `plain-${pr}.txt`; mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), `change ${pr}\n`); git('add', file); git('commit', '-qm', `change ${pr}`);
    const head = git('rev-parse', 'HEAD'); git('update-ref', `refs/pull/${pr}/head`, head);
    cars.push({ pr, head, files: [file], changedLines: 1, priorRefusals: 0, receipt: `desk-${pr}` });
  }
  git('checkout', '-qB', 'worker', main); git('remote', 'add', 'origin', repo); git('update-ref', 'refs/remotes/origin/main', main);
  const runDir = join(root, 'run'); mkdirSync(runDir); writeFileSync(join(runDir, 'main'), main);
  const q = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
  const go = resolve(import.meta.dir, '../../../land-guard/land-go.ts');
  const script = join(root, 'child.sh');
  writeFileSync(script, `#!/bin/sh
pr="$2"; head="$4"
echo "guard-start $pr" >> ${q(join(root, 'events'))}
sleep 0.25
OPS_IN_PR="$pr" OPS_IN_HEAD="$head" OPS_RUN_DIR=${q(runDir)} ${q(process.execPath)} ${q(go)}
rc=$?
echo "$pr $rc" >> ${q(join(root, 'rc'))}
[ "$rc" = 0 ] || exit "$rc"
echo "merge-start $pr" >> ${q(join(root, 'events'))}
sleep 0.1
cd ${q(repo)} || exit 1
main=$(git rev-parse refs/heads/main) || exit 1
tree=$(git merge-tree --write-tree "$main" "$head") || exit 1
commit=$(echo "change $pr (#$pr)" | git -c user.name=Sim -c user.email=sim@example.invalid commit-tree "$tree" -p "$main") || exit 1
git update-ref refs/heads/main "$commit" "$main" || exit 1
echo "merge-end $pr" >> ${q(join(root, 'events'))}
echo "merged $pr"
`);
  const set = (key: string, value: number | string) => { const store = OpsValueStore.open(stateRoot)!; try { store.set(`land-train.yaml#${key}`, value, 'OP', 'sim', null, new Date().toISOString()); } finally { store.close(); } };
  for (const [key, value] of [['system_share_pct', 100], ['system_lands.named', 'other'], ['system_lands.left', 100], ['merge_bundle', width]] as const) set(key, value);
  const ledgerFile = join(root, 'train.jsonl');
  writeFileSync(ledgerFile, JSON.stringify({ event: 'train.landed', at: new Date(Date.now() - 3_600_000).toISOString() }) + '\n');
  const desk = liveDeskStore(stateRoot), now = new Date().toISOString();
  for (const c of cars) {
    const key = `cheap-check-${c.pr}`, receiptPath = join(root, `${key}.json`);
    writeFileSync(receiptPath, JSON.stringify({ key, attempt: 1, head: c.head, main, rc: 0, verdict: 'GREEN', failures: [] }));
    desk.write({ key, kind: 'cheap-check', status: 'done', params: { pr: String(c.pr), head: c.head, main }, attempt: 1, queuedAt: now, updatedAt: now, endedAt: now, result: { rc: 0, receiptPath } } as never);
  }
  let review = 0, switched = false;
  let unblock!: () => void;
  const allReady = new Promise<void>(resolve => { unblock = resolve; });
  const deps = { stateRoot, reviewHold: (info: { number: number }) => review === info.number ? { admit: false, cls: 'review-fail', why: 'late review' } : { admit: true, via: 'clear' } } as unknown as LandDeps;
  const shipped = parseLandTrainPolicy(loadLandTrainPolicyFile());
  const policy = { ...shipped, intake: { ...shipped.intake, idleSec: 0.01 }, check: { ...shipped.check, ...(mode === 'death' ? { timeoutSec: 6 } : {}) } };
  const live = livePorts(policy, { stateRoot, seatState: root, tools, repo, ledgerFile, landLock: join(root, 'land.lock'), predictorFile: join(root, 'predictor.json'), knowhowFile: join(root, 'knowhow.md'), landDirect: ['sh', script] }, () => {}, deps,
    { spacingMs: 0, now: Date.now, cooldownUntil: () => 0, wait: async ms => { await Bun.sleep(ms); } });
  const checks: number[] = [], prepared: number[] = [], singles: number[] = [];
  let active = 0, peak = 0;
  const ports = { ...live,
    fast: { cut: () => live.fast!.cut(), post: async () => {}, check: async (_commit: string, _main: string, own: readonly Car[]) => { checks.push(own[0]!.pr); return { verdict: 'green' as const, detail: 'synthetic GREEN' }; } },
    build: async (_main: string, own: Car[]) => ({ commit: own[0]!.head, merged: own, conflicts: [] }),
    verifyReceipt: async (c: Car) => ({ head: c.head, receipt: c.receipt, reviewRequired: false }), deskTicket: (pr: number) => `desk-${pr}`,
    prepareLand: async (...args: Parameters<NonNullable<typeof live.prepareLand>>) => {
      const pr = args[0].pr; prepared.push(pr); peak = Math.max(peak, ++active);
      let result; try { result = await live.prepareLand!(...args); } finally { active--; }
      if ('result' in result) return result;
      if (pr === 5 && mode === 'hold') writeFileSync(join(stateRoot, 'land-graph', 'holds.json'), JSON.stringify({ 5: { by: 'OP', reason: 'late hold' } }));
      if (pr === 5 && mode === 'review') review = 5;
      if (pr === 5 && mode === 'head') git('update-ref', 'refs/pull/5/head', cars[4]!.head === cars[3]!.head ? main : cars[3]!.head);
      if (pr === 6 && mode === 'hand') {
        const locked = await withTrainMergeLock(join(root, 'land.lock'), async () => {
          const tip = git('rev-parse', 'refs/heads/main');
          const tree = git('merge-tree', '--write-tree', tip, cars[5]!.head);
          const hand = git('commit-tree', tree, '-p', tip, '-m', 'hand landing (#999)');
          git('update-ref', 'refs/heads/main', hand, tip);
        }, { timeoutMs: 30_000, retryMs: 10 });
        assert(locked.ok, 'hand could not obtain merge lock');
      }
      if (mode === 'zero' && prepared.length >= 3) unblock();
      if (mode !== 'zero') return result;
      return { merge: async () => {
        await allReady;
        if (!switched) {
          switched = true;
          const first = result.merge();
          while (!existsSync(join(root, 'events')) || !readFileSync(join(root, 'events'), 'utf8').includes('merge-start')) await Bun.sleep(10);
          set('merge_bundle', 0);
          return first;
        }
        while (!existsSync(join(root, 'events')) || !readFileSync(join(root, 'events'), 'utf8').includes('merge-start')) await Bun.sleep(10);
        return result.merge();
      } };
    },
    land: async (...args: Parameters<typeof live.land>) => { singles.push(args[0].pr); return live.land(...args); },
  };
  const lane = individualLane(ports, root);
  const run = async (own = cars) => {
    lane.select(own, policy);
    return await lane.runner(undefined)!(own, { pickPolicy: policy } as never);
  };
  const events = () => { try { return readFileSync(join(root, 'events'), 'utf8').trim().split('\n'); } catch { return []; } };
  const merged = () => git('log', 'refs/heads/main', '--format=%s').split('\n').flatMap(s => { const m = /\(#(\d+)\)$/.exec(s); return m ? [Number(m[1])] : []; });
  return { root, repo, stateRoot, ledgerFile, main, cars, git, set, run, events, merged, checks, prepared, singles, peak: () => peak, review: (pr = 5) => { review = pr; }, ports };
}
